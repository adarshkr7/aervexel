import type { GridSize, MaskMode, MaskStats } from '../types/simulation';
import type { SafeZone } from '../engine/presets';
import { ContourAnalyzer, type ContourResult } from './ContourAnalyzer';
import type { VisionFrameSource } from './VideoSource';

/**
 * 15-20 Hz CPU vision pipeline:
 *   source -> grid-sized frame canvas -> Empty-Desk Diff / Silhouette
 *   -> EMA + hysteresis (0.58/0.42) -> 3x3 close -> safe-zone crop
 *   -> largest-component contour -> MaskStats + bottom-up lattice mask.
 *
 * `?mask=raw` bypasses EMA, hysteresis, morphology and the largest-component
 * filter so Day 3 can capture the before/after jitter comparison described by
 * the spec. The safe-zone crop is enforced by default: a hand touching the
 * inlet can never inject pressure into the Zou-He boundary. The debug-only
 * `?crop=off` switch deliberately removes that invariant for the failure
 * capture; it is not reachable from the normal UI.
 */

const CALIBRATION_FRAMES = 8;
const EMA_ALPHA = 0.35;
const HYSTERESIS_ON = 0.58;
const HYSTERESIS_OFF = 0.42;
/**
 * Confidence-adaptive EMA gain. A pixel far from the segmentation threshold is
 * almost certainly foreground or background, so it should track quickly; a
 * pixel sitting near the threshold is ambiguous (sensor noise) and should be
 * smoothed. `alpha = clamp(EMA_ALPHA + GAIN * confidence, EMA_ALPHA, 1)`.
 *
 * This was added after Day 3 Test 2: the fixed 0.35 EMA lagged the 1.15 s hand
 * sweep, severed the holding forearm from the card for a frame, and produced
 * ~1,450 px area steps when the component filter dropped and re-added it.
 */
const EMA_CONFIDENCE_GAIN = 0.9;
/** Luma distance (0..255) that counts as full confidence in Silhouette mode. */
const SILHOUETTE_CONFIDENCE_SPAN = 24;

/** Intrinsic pixel size of a canvas/video/image source, or null if unknown. */
function intrinsicSize(
  source: CanvasImageSource,
): { readonly width: number; readonly height: number } | null {
  const element = source as {
    videoWidth?: number;
    videoHeight?: number;
    naturalWidth?: number;
    naturalHeight?: number;
    width?: number | SVGAnimatedLength;
    height?: number | SVGAnimatedLength;
  };
  const width =
    element.videoWidth ?? element.naturalWidth ?? (typeof element.width === 'number' ? element.width : 0);
  const height =
    element.videoHeight ??
    element.naturalHeight ??
    (typeof element.height === 'number' ? element.height : 0);
  return width > 0 && height > 0 ? { width, height } : null;
}

const EMPTY_STATS: MaskStats = {  areaPx: 0,
  centroidX: 0,
  centroidY: 0,
  frontalHeight: 0,
  chordLength: 0,
  blockagePct: 0,
  touchesBorder: false,
  maskIoUDelta: 0,
  componentCount: 0,
  updatedAtMs: 0,
};

export interface MaskTuning {
  readonly mode: MaskMode;
  /** 0..100. Higher = more sensitive = lower Empty-Desk Diff threshold. */
  readonly sensitivity: number;
  /** 0..255 luma threshold used by Silhouette mode. */
  readonly lumaThreshold: number;
  readonly invert: boolean;
  /** Keep all foreground components >= 120 px (e.g. wing + flap cutouts). */
  readonly multiElement?: boolean;
  /** Debug switch for `?mask=raw`: no EMA/hysteresis/morph/component filter. */
  readonly raw: boolean;
  /** Safety invariant: clip the mask to the safe zone. False only for `?crop=off`. */
  readonly crop: boolean;
}

export interface MaskPipelineOptions extends MaskTuning {
  readonly grid: GridSize;
  readonly safe: SafeZone;
  readonly source: VisionFrameSource;
}

export interface MaskFrameResult {
  /** Lattice-oriented mask (row 0 = y 0) ready for LbmEngine.setMask. */
  readonly mask: Uint8Array;
  readonly stats: MaskStats;
}

export class MaskPipeline {
  private readonly grid: GridSize;
  private readonly safe: SafeZone;
  private readonly frameCanvas: HTMLCanvasElement;
  private readonly frameCtx: CanvasRenderingContext2D;
  private readonly analyzer: ContourAnalyzer;

  private source: VisionFrameSource;
  private mode: MaskMode;
  private sensitivity: number;
  private lumaThreshold: number;
  private invert: boolean;
  private multiElement: boolean;
  private raw: boolean;
  private crop: boolean;
  private lastOutsideSafePx = 0;
  private lastBorderLeakPx = 0;
  private lastBorderCandidatePx = 0;

  private readonly bgRgb: Float32Array;
  private readonly bgSum: Float32Array;
  private readonly bgY: Float32Array;
  private readonly bgCb: Float32Array;
  private readonly bgCr: Float32Array;
  private bgReady = false;
  private calibrating = false;
  private calibrationFrames = 0;

  private readonly ema: Float32Array;
  /** 0..3 per-cell confidence that the pixel is clearly fg or clearly bg. */
  private readonly confidence: Float32Array;
  private readonly hysteresis: Uint8Array;
  private readonly conditioned: Uint8Array;
  private readonly morphA: Uint8Array;
  private readonly morphB: Uint8Array;
  private readonly morphRefined: Uint8Array;
  private readonly morphDilated: Uint8Array;
  private readonly flipped: Uint8Array;

  private lastImage: ImageData | null = null;
  private lastResult: MaskFrameResult;

  constructor(options: MaskPipelineOptions) {
    this.grid = options.grid;
    this.safe = options.safe;
    this.source = options.source;
    this.mode = options.mode;
    this.sensitivity = options.sensitivity;
    this.lumaThreshold = options.lumaThreshold;
    this.invert = options.invert;
    this.multiElement = options.multiElement ?? false;
    this.raw = options.raw;
    this.crop = options.crop;

    this.frameCanvas = document.createElement('canvas');
    this.frameCanvas.width = options.grid.width;
    this.frameCanvas.height = options.grid.height;
    const ctx = this.frameCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas2D is unavailable for the vision frame buffer');
    this.frameCtx = ctx;
    this.frameCtx.imageSmoothingEnabled = true;
    this.frameCtx.imageSmoothingQuality = 'medium';

    const total = options.grid.width * options.grid.height;
    this.bgRgb = new Float32Array(total * 3);
    this.bgSum = new Float32Array(total * 3);
    this.bgY = new Float32Array(total);
    this.bgCb = new Float32Array(total);
    this.bgCr = new Float32Array(total);
    this.ema = new Float32Array(total);
    this.confidence = new Float32Array(total);
    this.hysteresis = new Uint8Array(total);
    this.conditioned = new Uint8Array(total);
    this.morphA = new Uint8Array(total);
    this.morphB = new Uint8Array(total);
    this.morphRefined = new Uint8Array(total);
    this.morphDilated = new Uint8Array(total);
    this.flipped = new Uint8Array(total);

    this.analyzer = new ContourAnalyzer(options.grid, options.safe);
    this.lastResult = { mask: new Uint8Array(total), stats: { ...EMPTY_STATS } };
    this.calibrate();
  }

  getFrameCanvas(): HTMLCanvasElement {
    return this.frameCanvas;
  }

  getSource(): VisionFrameSource {
    return this.source;
  }

  getTuning(): MaskTuning {
    return {
      mode: this.mode,
      sensitivity: this.sensitivity,
      lumaThreshold: this.lumaThreshold,
      invert: this.invert,
      multiElement: this.multiElement,
      raw: this.raw,
      crop: this.crop,
    };
  }

  /** Solid cells discarded by the safe-zone crop on the most recent frame. */
  getOutsideSafePx(): number {
    return this.lastOutsideSafePx;
  }

  /** Solid cells on the outermost lattice row/column in the uploaded mask. */
  getBorderLeakPx(): number {
    return this.lastBorderLeakPx;
  }

  /** Solid border cells before cropping and largest-component filtering. */
  getBorderCandidatePx(): number {
    return this.lastBorderCandidatePx;
  }

  isCalibrating(): boolean {
    return this.calibrating;
  }

  calibrationProgress(): number {
    if (this.calibrating) return this.calibrationFrames / CALIBRATION_FRAMES;
    return this.bgReady ? 1 : 0;
  }

  setOptions(partial: Partial<MaskTuning>): void {
    const modeChanged = partial.mode !== undefined && partial.mode !== this.mode;
    const invertChanged = partial.invert !== undefined && partial.invert !== this.invert;
    if (partial.mode !== undefined) this.mode = partial.mode;
    if (partial.sensitivity !== undefined) {
      this.sensitivity = Math.min(100, Math.max(0, partial.sensitivity));
    }
    if (partial.lumaThreshold !== undefined) {
      this.lumaThreshold = Math.min(255, Math.max(0, partial.lumaThreshold));
    }
    if (partial.invert !== undefined) this.invert = partial.invert;
    if (partial.multiElement !== undefined) this.multiElement = partial.multiElement;
    if (partial.raw !== undefined) this.raw = partial.raw;
    if (partial.crop !== undefined) this.crop = partial.crop;
    if (modeChanged || invertChanged) {
      this.ema.fill(0);
      this.hysteresis.fill(0);
      this.analyzer.reset();
    }
  }

  setSource(source: VisionFrameSource): void {
    this.source = source;
    this.ema.fill(0);
    this.hysteresis.fill(0);
    this.bgReady = false;
    this.analyzer.reset();
    this.lastResult = {
      mask: new Uint8Array(this.grid.width * this.grid.height),
      stats: { ...EMPTY_STATS },
    };
    this.calibrate();
  }

  /** Average the next 8 frames into the empty-desk reference. */
  calibrate(): void {
    this.calibrating = true;
    this.calibrationFrames = 0;
    this.bgReady = false;
    this.bgSum.fill(0);
    this.ema.fill(0);
    this.hysteresis.fill(0);
    this.analyzer.reset();
    this.lastResult = {
      mask: new Uint8Array(this.grid.width * this.grid.height),
      stats: { ...EMPTY_STATS },
    };
    this.source.beginCalibration?.();
  }

  /** Auto-pick the luma split inside the Safe Zone and switch to Silhouette. */
  applyOtsu(): number {
    const image = this.lastImage;
    if (!image) return this.lumaThreshold;

    const { width, height } = this.grid;
    const hist = new Uint32Array(256);
    let total = 0;

    for (let y = this.safe.minY; y <= this.safe.maxY; y += 1) {
      // image.data is Canvas2D top-down whereas safe.minY..safe.maxY is lattice bottom-up.
      const srcY = height - 1 - y;
      for (let x = this.safe.minX; x <= this.safe.maxX; x += 1) {
        const offset = (srcY * width + x) * 4;
        const luma =
          0.299 * image.data[offset] +
          0.587 * image.data[offset + 1] +
          0.114 * image.data[offset + 2];
        hist[Math.min(255, Math.max(0, Math.round(luma)))] += 1;
        total += 1;
      }
    }

    if (total === 0) return this.lumaThreshold;

    let sumAll = 0;
    for (let value = 0; value < 256; value += 1) sumAll += value * hist[value];

    let weightBackground = 0;
    let sumBackground = 0;
    let bestThreshold = this.lumaThreshold;
    let bestVariance = 0;

    for (let threshold = 0; threshold < 256; threshold += 1) {
      weightBackground += hist[threshold];
      if (weightBackground === 0) continue;
      const weightForeground = total - weightBackground;
      if (weightForeground === 0) break;
      sumBackground += threshold * hist[threshold];
      const meanBackground = sumBackground / weightBackground;
      const meanForeground = (sumAll - sumBackground) / weightForeground;
      const variance =
        weightBackground * weightForeground * (meanBackground - meanForeground) *
        (meanBackground - meanForeground);
      if (variance > bestVariance) {
        bestVariance = variance;
        bestThreshold = threshold;
      }
    }

    if (bestVariance > 0) {
      this.lumaThreshold = bestThreshold;
    }
    this.mode = 'silhouette';
    this.ema.fill(0);
    this.hysteresis.fill(0);
    this.analyzer.reset();
    return this.lumaThreshold;
  }

  process(): MaskFrameResult {
    if (!this.source.ready) return this.lastResult;

    const { width, height } = this.grid;
    const total = width * height;
    const source = this.source.element;

    try {
      // Center-crop to the lattice aspect ratio. Stretching a 16:9 camera into
      // the 2:1 tunnel would shear every silhouette (and the drag measured on
      // it), so keep pixel aspect square and discard the overflow.
      const intrinsic = intrinsicSize(source);
      if (intrinsic === null) {
        this.frameCtx.drawImage(source, 0, 0, width, height);
      } else {
        const targetAspect = width / height;
        const sourceAspect = intrinsic.width / intrinsic.height;
        let sx = 0;
        let sy = 0;
        let sw = intrinsic.width;
        let sh = intrinsic.height;
        if (sourceAspect > targetAspect) {
          sw = intrinsic.height * targetAspect;
          sx = (intrinsic.width - sw) / 2;
        } else if (sourceAspect < targetAspect) {
          sh = intrinsic.width / targetAspect;
          sy = (intrinsic.height - sh) / 2;
        }
        this.frameCtx.drawImage(source, sx, sy, sw, sh, 0, 0, width, height);
      }
    } catch {
      return this.lastResult;
    }

    let image: ImageData;
    try {
      image = this.frameCtx.getImageData(0, 0, width, height);
    } catch {
      return this.lastResult;
    }
    this.lastImage = image;

    if (this.calibrating) {
      this.accumulateBackground(image.data);
      return this.emptyResult(total);
    }

    const threshold = this.diffThreshold();
    const rawBin = this.conditioned;
    const pixels = image.data;

    for (let cell = 0; cell < total; cell += 1) {
      const offset = cell * 4;
      const r = pixels[offset];
      const g = pixels[offset + 1];
      const b = pixels[offset + 2];
      let foreground = 0;

      if (this.mode === 'empty-desk') {
        if (this.bgReady) {
          const y = 0.299 * r + 0.587 * g + 0.114 * b;
          const cb = b - y;
          const cr = r - y;
          const dy = y - this.bgY[cell];
          const dcb = cb - this.bgCb[cell];
          const dcr = cr - this.bgCr[cell];
          const distance = Math.sqrt(
            0.35 * dy * dy + 1.5 * dcb * dcb + 1.5 * dcr * dcr,
          );
          if (distance > threshold) foreground = 1;
          this.confidence[cell] = Math.min(
            3,
            Math.abs(distance - threshold) / Math.max(threshold, 8),
          );
        }
      } else {
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        foreground = this.invert
          ? (luma > this.lumaThreshold ? 1 : 0)
          : (luma < this.lumaThreshold ? 1 : 0);
        this.confidence[cell] = Math.min(
          3,
          Math.abs(luma - this.lumaThreshold) / SILHOUETTE_CONFIDENCE_SPAN,
        );
      }

      rawBin[cell] = foreground;
    }

    // EMA + dual hysteresis (or pass-through in raw debug mode).
    if (this.raw) {
      this.morphB.set(this.conditioned);
      this.hysteresis.set(this.conditioned);
    } else {
      for (let cell = 0; cell < total; cell += 1) {
        const alpha = Math.min(
          1,
          EMA_ALPHA + EMA_CONFIDENCE_GAIN * Math.min(1, this.confidence[cell]),
        );
        const value = alpha * this.conditioned[cell] + (1 - alpha) * this.ema[cell];
        this.ema[cell] = value;
        const wasSolid = this.hysteresis[cell] !== 0;
        const solid = wasSolid ? value > HYSTERESIS_OFF : value > HYSTERESIS_ON;
        this.hysteresis[cell] = solid ? 1 : 0;
        this.morphA[cell] = solid ? 1 : 0;
      }
      this.morphClose(this.morphA, this.morphB);
      this.refineGuidedEdges(pixels, this.morphB, this.morphRefined);
      this.morphB.set(this.morphRefined);
    }

    // Canvas2D is top-down; flip once here so the lattice mask is bottom-up.
    for (let y = 0; y < height; y += 1) {
      const sourceRow = y * width;
      const targetRow = (height - 1 - y) * width;
      this.flipped.set(this.morphB.subarray(sourceRow, sourceRow + width), targetRow);
    }

    // Count any solid cells outside the safe zone before cropping. This is the
    // number of pixels the safety invariant is actively rejecting, and it is
    // the leak signal for the hostile-capture test.
    const { minX, maxX, minY, maxY } = this.safe;
    let outside = 0;
    let borderLeak = 0;
    let borderCandidate = 0;
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      const rowOutside = y < minY || y > maxY;
      const rowBorder = y === 0 || y === height - 1;
      for (let x = 0; x < width; x += 1) {
        const cell = row + x;
        if (this.flipped[cell] === 0) continue;
        // A domain-border cell survives only when the crop is disabled; with
        // the invariant on, every border cell is removed below.
        if (rowBorder || x === 0 || x === width - 1) {
          borderCandidate += 1;
          if (!this.crop) borderLeak += 1;
        }
        if (!rowOutside && x >= minX && x <= maxX) continue;
        outside += 1;
        if (this.crop) this.flipped[cell] = 0;
      }
    }
    this.lastOutsideSafePx = outside;
    this.lastBorderLeakPx = borderLeak;
    this.lastBorderCandidatePx = borderCandidate;

    const contour: ContourResult = this.analyzer.analyze(
      this.flipped,
      !this.raw,
      this.multiElement,
    );
    this.lastResult = { mask: contour.mask, stats: contour.stats };
    return this.lastResult;
  }

  dispose(): void {
    this.lastImage = null;
    this.lastResult = {
      mask: new Uint8Array(this.grid.width * this.grid.height),
      stats: { ...EMPTY_STATS },
    };
  }

  private diffThreshold(): number {
    const normalized = Math.min(1, Math.max(0, this.sensitivity / 100));
    return 4 + 76 * (1 - normalized) * (1 - normalized);
  }

  private accumulateBackground(pixels: Uint8ClampedArray): void {
    const total = this.grid.width * this.grid.height;
    for (let cell = 0; cell < total; cell += 1) {
      const offset = cell * 4;
      const target = cell * 3;
      this.bgSum[target] += pixels[offset];
      this.bgSum[target + 1] += pixels[offset + 1];
      this.bgSum[target + 2] += pixels[offset + 2];
    }

    this.calibrationFrames += 1;
    if (this.calibrationFrames < CALIBRATION_FRAMES) return;

    for (let cell = 0; cell < total; cell += 1) {
      const target = cell * 3;
      this.bgRgb[target] = this.bgSum[target] / CALIBRATION_FRAMES;
      this.bgRgb[target + 1] = this.bgSum[target + 1] / CALIBRATION_FRAMES;
      this.bgRgb[target + 2] = this.bgSum[target + 2] / CALIBRATION_FRAMES;
    }

    for (let cell = 0; cell < total; cell += 1) {
      const target = cell * 3;
      const r = this.bgRgb[target];
      const g = this.bgRgb[target + 1];
      const b = this.bgRgb[target + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      this.bgY[cell] = y;
      this.bgCb[cell] = b - y;
      this.bgCr[cell] = r - y;
    }

    this.bgReady = true;
    this.calibrating = false;
    this.source.endCalibration?.();
  }

  private emptyResult(total: number): MaskFrameResult {
    this.lastOutsideSafePx = 0;
    this.lastBorderLeakPx = 0;
    this.lastBorderCandidatePx = 0;
    const result: MaskFrameResult = {
      mask: new Uint8Array(total),
      stats: { ...EMPTY_STATS, updatedAtMs: performance.now() },
    };
    this.lastResult = result;
    return result;
  }

  /**
   * 3x3 luminance-guided boundary refinement: resolves low-confidence halo
   * pixels along mask edges by voting with color-similar neighbors.
   */
  private refineGuidedEdges(
    pixels: Uint8ClampedArray,
    input: Uint8Array,
    output: Uint8Array,
  ): void {
    output.set(input);
    const { width, height } = this.grid;
    const invTwoSigma2 = 1 / (2 * 18 * 18);

    for (let y = 1; y < height - 1; y += 1) {
      const row = y * width;
      for (let x = 1; x < width - 1; x += 1) {
        const cell = row + x;
        if (this.confidence[cell] >= 0.28) continue;
        const self = input[cell];
        if (
          input[cell - 1] === self &&
          input[cell + 1] === self &&
          input[cell - width] === self &&
          input[cell + width] === self
        ) {
          continue;
        }

        const off = cell * 4;
        const cy = 0.299 * pixels[off] + 0.587 * pixels[off + 1] + 0.114 * pixels[off + 2];
        let fgScore = 0;
        let bgScore = 0;

        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nCell = (y + dy) * width + (x + dx);
            const nOff = nCell * 4;
            const ny =
              0.299 * pixels[nOff] + 0.587 * pixels[nOff + 1] + 0.114 * pixels[nOff + 2];
            const diff = ny - cy;
            const w = Math.exp(-diff * diff * invTwoSigma2);
            if (input[nCell] !== 0) fgScore += w;
            else bgScore += w;
          }
        }
        output[cell] = fgScore > bgScore ? 1 : 0;
      }
    }
  }

  /** 3x3 morphological close: dilate into a scratch buffer, erode into output. */
  private morphClose(input: Uint8Array, output: Uint8Array): void {
    const { width, height } = this.grid;

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let solid = 0;
        for (let dy = -1; dy <= 1 && solid === 0; dy += 1) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            if (input[ny * width + nx] !== 0) {
              solid = 1;
              break;
            }
          }
        }
        this.morphDilated[y * width + x] = solid;
      }
    }

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let solid = 1;
        for (let dy = -1; dy <= 1 && solid === 1; dy += 1) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) {
            solid = 0;
            break;
          }
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            if (nx < 0 || nx >= width) {
              solid = 0;
              break;
            }
            if (this.morphDilated[ny * width + nx] === 0) {
              solid = 0;
              break;
            }
          }
        }
        output[y * width + x] = solid;
      }
    }
  }
}
