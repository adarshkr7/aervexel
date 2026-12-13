import {
  PHYSICS,
  type BaselineA,
  type EngineSnapshot,
  type ForceTrace,
  type ForceTraceSample,
  type GridSize,
  type MaskStats,
  type ViewMode,
} from '../types/simulation';
import {
  createDisplayMaskTexture,
  createFloatTexture,
  createFramebuffer,
  createMaskTexture,
} from './glContext';
import {
  bindTexture,
  createFullscreenVao,
  createGlProgram,
  drawFullscreen,
  uniform,
} from './glProgram';
import { ForceReducer, type ForceReadback } from './ForceReducer';
import {
  createCylinderMask,
  createEmptyMask,
  createPlateMask,
  safeZoneFor,
  stampDisc,
  type SafeZone,
} from './presets';
import lbmStepFrag from './shaders/lbmStep.frag.glsl?raw';
import dyeAdvectFrag from './shaders/dyeAdvect.frag.glsl?raw';
import displayFrag from './shaders/display.frag.glsl?raw';
import fullscreenVert from './shaders/fullscreen.vert.glsl?raw';

export interface LbmEngineOptions {
  readonly gl: WebGL2RenderingContext;
  readonly canvas: HTMLCanvasElement;
  readonly grid: GridSize;
  readonly smagorinskyEnabled?: boolean;
  /** Pin substeps (Day 1 profiling / `?sub=8`); disables the governor. */
  readonly fixedSubsteps?: number | null;
  readonly onTelemetry?: (snapshot: EngineSnapshot) => void;
}

interface SimResources {
  readonly grid: GridSize;
  readonly tex0A: WebGLTexture;
  readonly tex0B: WebGLTexture;
  readonly tex1A: WebGLTexture;
  readonly tex1B: WebGLTexture;
  readonly tex2A: WebGLTexture;
  readonly tex2B: WebGLTexture;
  readonly forceTex: WebGLTexture;
  readonly maskTex: WebGLTexture;
  readonly displayMaskTex: WebGLTexture;
  readonly videoTex: WebGLTexture;
  readonly dyeA: WebGLTexture;
  readonly dyeB: WebGLTexture;
  readonly fboA: WebGLFramebuffer;
  readonly fboB: WebGLFramebuffer;
  readonly dyeFboA: WebGLFramebuffer;
  readonly dyeFboB: WebGLFramebuffer;
  readonly reducer: ForceReducer;
}

const SUBSTEP_LADDER = [3, 4, 6, 8] as const;

/** Display-mask reconstruction kernel; σ ≈ 1.2 lattice cells. */
const BLUR_KERNEL = [1, 6, 15, 20, 15, 6, 1] as const;
const BLUR_KERNEL_NORM = 64;

function createDyeTexture(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) {
    throw new Error('gl.createTexture() returned null while allocating an RGBA16F dye texture');
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA16F,
    width,
    height,
    0,
    gl.RGBA,
    gl.HALF_FLOAT,
    null,
  );
  gl.bindTexture(gl.TEXTURE_2D, null);
  return texture;
}

function createVideoTexture(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) {
    throw new Error('gl.createTexture() returned null while allocating the RGBA8 video texture');
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  // RGBA8 can use LINEAR safely; it is the one texture that benefits from it.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return texture;
}

const EMPTY_STATS: MaskStats = {
  areaPx: 0,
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

interface SettledForceSample {
  readonly fx: number;
  readonly fy: number;
  readonly atMs: number;
}

/**
 * WebGL2 D2Q9 engine for the Day 1 solver slice.
 *
 * Owns the 3+1 MRT ping-pong, mask/BRDF uploads, dye rake, display pass, force
 * reduction, adaptive substep governor, the rolling settled telemetry window,
 * Baseline A ghost storage, and the CPU-side mask manipulation used by the draw
 * and trim brushes.
 */
export class LbmEngine {
  private readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement;
  private readonly onTelemetry?: (snapshot: EngineSnapshot) => void;

  private readonly stepProgram: ReturnType<typeof createGlProgram>;
  private readonly dyeProgram: ReturnType<typeof createGlProgram>;
  private readonly displayProgram: ReturnType<typeof createGlProgram>;
  private readonly vao: WebGLVertexArrayObject;

  private res: SimResources;
  private safe: SafeZone;
  private grid: GridSize;

  private currMask: Uint8Array;
  private uploadedMask: Uint8Array;
  private prevMask: Uint8Array;
  private maskRgba: Uint8Array;
  /** Display-only RGBA8: R = blurred solid coverage, A = blurred Baseline A. */
  private displayMaskRgba: Uint8Array;
  private blurScratch: Float32Array;
  private maskDirty = true;
  private resetSettlingOnMask = true;
  private pendingStats: MaskStats | null = null;
  private maskStats: MaskStats = EMPTY_STATS;
  private videoActive = false;

  private readIsA = true;
  private dyeReadIsA = true;
  private force: ForceReadback = { fx: 0, fy: 0 };
  private forceHistory: ForceReadback[] = [];
  private settledHistory: SettledForceSample[] = [];
  private forceTrace: ForceTraceSample[] = [];
  private traceEnabled = false;
  /** Pinned Baseline A silhouette (row 0 = lattice bottom); alpha in MaskTex. */
  private baselineMask: Uint8Array | null = null;

  private readonly smagorinskyEnabled: boolean;
  private readonly fixedSubsteps: number | null;
  private viewMode: ViewMode = 'smoke-vorticity';
  private paused = false;
  private showGrid = false;
  private brushRadius = 4;
  private substeps = 8;
  private warmupFrames = 0;

  private rafHandle: number | null = null;
  private lastFrameAt = 0;
  private frameTimes: number[] = [];
  private fps = 0;
  private frameCounter = 0;
  private steps = 0;
  private settleSteps = 0;
  private lastEmitAt = 0;
  private destroyed = false;

  /** Display backing-store size in device pixels (never tied to the grid). */
  private displayWidth = 0;
  private displayHeight = 0;
  private readonly handleWindowResize = (): void => this.resizeDisplay();

  constructor(options: LbmEngineOptions) {
    this.gl = options.gl;
    this.canvas = options.canvas;
    this.grid = options.grid;
    this.onTelemetry = options.onTelemetry;
    this.smagorinskyEnabled = options.smagorinskyEnabled ?? true;
    this.fixedSubsteps = options.fixedSubsteps ?? null;
    this.substeps = this.fixedSubsteps ?? 8;
    this.safe = safeZoneFor(options.grid);

    this.stepProgram = createGlProgram(this.gl, fullscreenVert, lbmStepFrag, 'lbmStep');
    this.dyeProgram = createGlProgram(this.gl, fullscreenVert, dyeAdvectFrag, 'dyeAdvect');
    this.displayProgram = createGlProgram(this.gl, fullscreenVert, displayFrag, 'display');
    this.vao = createFullscreenVao(this.gl);

    this.resizeDisplay();
    window.addEventListener('resize', this.handleWindowResize);

    const total = this.grid.width * this.grid.height;
    this.currMask = new Uint8Array(total);
    this.uploadedMask = new Uint8Array(total);
    this.prevMask = new Uint8Array(total);
    this.maskRgba = new Uint8Array(total * 4);
    this.displayMaskRgba = new Uint8Array(total * 4);
    this.blurScratch = new Float32Array(total);

    this.res = this.createResources(this.grid);
    this.resetFields();
  }

  // ---------------------------------------------------------------- resources

  private createResources(grid: GridSize): SimResources {
    const gl = this.gl;
    const tex0A = createFloatTexture(gl, grid.width, grid.height);
    const tex0B = createFloatTexture(gl, grid.width, grid.height);
    const tex1A = createFloatTexture(gl, grid.width, grid.height);
    const tex1B = createFloatTexture(gl, grid.width, grid.height);
    const tex2A = createFloatTexture(gl, grid.width, grid.height);
    const tex2B = createFloatTexture(gl, grid.width, grid.height);
    const forceTex = createFloatTexture(gl, grid.width, grid.height);
    const maskTex = createMaskTexture(gl, grid.width, grid.height);
    const displayMaskTex = createDisplayMaskTexture(gl, grid.width, grid.height);
    const videoTex = createVideoTexture(gl, grid.width, grid.height);
    const dyeA = createDyeTexture(gl, grid.width, grid.height);
    const dyeB = createDyeTexture(gl, grid.width, grid.height);

    const fboA = createFramebuffer(gl, [tex0A, tex1A, tex2A, forceTex], grid.width, grid.height);
    const fboB = createFramebuffer(gl, [tex0B, tex1B, tex2B, forceTex], grid.width, grid.height);
    if (!fboA.complete || !fboB.complete) {
      throw new Error('LBM step FBOs are incomplete; RGBA32F MRT is not usable on this device');
    }
    const dyeFboA = createFramebuffer(gl, [dyeA], grid.width, grid.height);
    const dyeFboB = createFramebuffer(gl, [dyeB], grid.width, grid.height);
    if (!dyeFboA.complete || !dyeFboB.complete) {
      throw new Error('Dye FBOs are incomplete; RGBA16F is not renderable on this device');
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    return {
      grid,
      tex0A,
      tex0B,
      tex1A,
      tex1B,
      tex2A,
      tex2B,
      forceTex,
      maskTex,
      displayMaskTex,
      videoTex,
      dyeA,
      dyeB,
      fboA: fboA.framebuffer,
      fboB: fboB.framebuffer,
      dyeFboA: dyeFboA.framebuffer,
      dyeFboB: dyeFboB.framebuffer,
      reducer: ForceReducer.create(gl, grid),
    };
  }

  private disposeResources(res: SimResources): void {
    const gl = this.gl;
    gl.deleteTexture(res.tex0A);
    gl.deleteTexture(res.tex0B);
    gl.deleteTexture(res.tex1A);
    gl.deleteTexture(res.tex1B);
    gl.deleteTexture(res.tex2A);
    gl.deleteTexture(res.tex2B);
    gl.deleteTexture(res.forceTex);
    gl.deleteTexture(res.maskTex);
    gl.deleteTexture(res.displayMaskTex);
    gl.deleteTexture(res.videoTex);
    gl.deleteTexture(res.dyeA);
    gl.deleteTexture(res.dyeB);
    gl.deleteFramebuffer(res.fboA);
    gl.deleteFramebuffer(res.fboB);
    gl.deleteFramebuffer(res.dyeFboA);
    gl.deleteFramebuffer(res.dyeFboB);
    res.reducer.destroy();
  }

  /**
   * Writes the rest equilibrium into both ping-pong sets and clears the dye.
   * Uses clearBufferfv so there is no extra init shader to maintain.
   */
  private resetFields(): void {
    const gl = this.gl;
    const w = this.grid.width;
    const h = this.grid.height;
    const eq0: [number, number, number, number] = [4 / 9, 1 / 9, 1 / 9, 1 / 9];
    const eq1: [number, number, number, number] = [1 / 9, 1 / 36, 1 / 36, 1 / 36];
    const eq2: [number, number, number, number] = [1 / 36, 1, 0, 0];

    for (const fbo of [this.res.fboA, this.res.fboB]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.clearBufferfv(gl.COLOR, 0, eq0);
      gl.clearBufferfv(gl.COLOR, 1, eq1);
      gl.clearBufferfv(gl.COLOR, 2, eq2);
      gl.clearBufferfv(gl.COLOR, 3, [0, 0, 0, 0]);
    }
    for (const fbo of [this.res.dyeFboA, this.res.dyeFboB]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);

    this.readIsA = true;
    this.dyeReadIsA = true;
    this.steps = 0;
    this.settleSteps = 0;
    this.frameCounter = 0;
    this.force = { fx: 0, fy: 0 };
    this.forceHistory = [];
    this.settledHistory = [];
    this.forceTrace = [];
  }

  // ---------------------------------------------------------------- public API

  start(): void {
    if (this.rafHandle !== null || this.destroyed) return;
    this.lastFrameAt = performance.now();
    this.rafHandle = requestAnimationFrame(this.frame);
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.lastFrameAt = performance.now();
    this.frameTimes = [];
  }

  isPaused(): boolean {
    return this.paused;
  }

  setViewMode(mode: ViewMode): void {
    this.viewMode = mode;
  }

  setGridVisible(visible: boolean): void {
    this.showGrid = visible;
  }

  setBrushRadius(radius: number): void {
    this.brushRadius = Math.max(1, Math.min(18, Math.round(radius)));
  }

  setGrid(grid: GridSize): void {
    if (grid.width === this.grid.width && grid.height === this.grid.height) return;

    const previousMask = this.currMask;
    const previousGrid = this.grid;
    const hadMask = previousMask.some((value) => value !== 0);

    this.disposeResources(this.res);
    this.grid = grid;
    this.safe = safeZoneFor(grid);
    const total = grid.width * grid.height;
    this.currMask = new Uint8Array(total);
    this.uploadedMask = new Uint8Array(total);
    this.prevMask = new Uint8Array(total);
    this.maskRgba = new Uint8Array(total * 4);
    this.displayMaskRgba = new Uint8Array(total * 4);
    this.blurScratch = new Float32Array(total);
    this.maskStats = EMPTY_STATS;
    this.baselineMask = null;
    this.maskDirty = true;

    // Nearest-neighbor resample keeps a hand-drawn silhouette across grid swaps.
    if (hadMask) {
      for (let y = 0; y < grid.height; y += 1) {
        const sy = Math.min(previousGrid.height - 1, Math.floor((y * previousGrid.height) / grid.height));
        for (let x = 0; x < grid.width; x += 1) {
          const sx = Math.min(previousGrid.width - 1, Math.floor((x * previousGrid.width) / grid.width));
          this.currMask[y * grid.width + x] = previousMask[sy * previousGrid.width + sx];
        }
      }
    }

    this.resizeDisplay();
    this.res = this.createResources(grid);
    this.resetFields();
    this.warmupFrames = 0;
  }

  getGrid(): GridSize {
    return this.grid;
  }

  /** Replace the whole mask (row 0 = lattice bottom). */
  setMask(
    mask: Uint8Array,
    options: { readonly stats?: MaskStats; readonly resetSettling?: boolean } = {},
  ): void {
    if (mask.length !== this.grid.width * this.grid.height) {
      throw new Error('setMask received an array with the wrong cell count');
    }
    this.currMask.set(mask);
    this.maskDirty = true;
    this.pendingStats = options.stats ?? null;
    this.resetSettlingOnMask = options.resetSettling ?? true;
  }

  clearMask(): void {
    this.currMask.fill(0);
    this.maskDirty = true;
    this.pendingStats = null;
    this.resetSettlingOnMask = true;
  }

  loadCylinder(diameterCells?: number): void {
    this.setMask(createCylinderMask(this.grid, diameterCells));
  }

  loadPlate(angleDeg = 12): void {
    this.setMask(createPlateMask(this.grid, angleDeg));
  }

  loadEmpty(): void {
    this.setMask(createEmptyMask(this.grid));
  }

  /** Pointer paint. Client coords are converted with the single WebGL y-flip. */
  paintAt(clientX: number, clientY: number, erase = false): boolean {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return false;

    const x = nx * (this.grid.width - 1);
    const y = (1 - ny) * (this.grid.height - 1);
    stampDisc(this.currMask, this.grid, this.safe, x, y, this.brushRadius, erase);
    this.maskDirty = true;
    this.pendingStats = null;
    this.resetSettlingOnMask = true;
    return true;
  }

  /** Restart the flow field and dye but keep the current mask. */
  flush(): void {
    this.resetFields();
    this.syncMask(true);
  }

  /**
   * Locks the settled frozen silhouette into MaskTex alpha as the dotted gold
   * Baseline A ghost and snapshots its rolling 2D metrics. Returns null unless
   * the contour is settled and closed (safe-zone interior).
   */
  pinBaselineA(): BaselineA | null {
    const snap = this.getSnapshot();
    if (!snap.settled || snap.mask.areaPx === 0 || snap.mask.touchesBorder) return null;

    this.baselineMask = this.currMask.slice();
    this.uploadGhostOverlay();
    return {
      metrics: {
        cd: snap.settledCd,
        cl: snap.settledCl,
        frontalHeight: snap.mask.frontalHeight,
        chordLength: snap.mask.chordLength,
        blockagePct: snap.mask.blockagePct,
      },
      pinnedAtMs: performance.now(),
    };
  }

  clearBaselineA(): void {
    if (!this.baselineMask) return;
    this.baselineMask = null;
    this.uploadGhostOverlay();
  }

  hasBaselineA(): boolean {
    return this.baselineMask !== null;
  }

  /** Enable/disable AR video compositing inside the solid mask. */
  setVideoActive(active: boolean): void {
    this.videoActive = active;
  }

  /**
   * Uploads one already grid-sized frame (VIDEO frame or synthetic canvas) into
   * VideoTex. UNPACK_FLIP_Y converts the Canvas2D top-down rows into WebGL's
   * bottom-up texture space so the AR pixels line up with MaskTex.
   */
  uploadVideoFrame(source: TexImageSource): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.res.videoTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      this.grid.width,
      this.grid.height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      source,
    );
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  getSnapshot(): EngineSnapshot {
    const nu0 = (Math.max(PHYSICS.baseTau0, PHYSICS.tauFloor) - 0.5) / 3;
    const u0 = PHYSICS.inletSpeed;
    const q = 0.5 * u0 * u0;
    const stats = this.maskStats;
    const front = Math.max(stats.frontalHeight, 1);
    const chord = Math.max(stats.chordLength, 1);
    const convectiveTime = (this.settleSteps * u0) / chord;
    const reynolds = (u0 * chord) / nu0;

    let meanFx = 0;
    let meanFy = 0;
    if (this.forceHistory.length > 0) {
      for (const sample of this.forceHistory) {
        meanFx += sample.fx;
        meanFy += sample.fy;
      }
      meanFx /= this.forceHistory.length;
      meanFy /= this.forceHistory.length;
    }

    const samples = this.settledHistory;
    let windowFx = 0;
    let windowFy = 0;
    for (const sample of samples) {
      windowFx += sample.fx;
      windowFy += sample.fy;
    }
    const meanWindowFx = samples.length > 0 ? windowFx / samples.length : 0;
    const meanWindowFy = samples.length > 0 ? windowFy / samples.length : 0;
    const hasContour = stats.areaPx > 0;

    const settledCd = hasContour && samples.length > 0 ? meanWindowFx / (q * front) : 0;
    const settledCl = hasContour && samples.length > 0 ? meanWindowFy / (q * chord) : 0;

    // RMS fluctuation of c_l over the window: a dimensionless 2D wake index.
    let wakeUnsteadiness = 0;
    if (hasContour && samples.length > 1) {
      let clSum = 0;
      for (const sample of samples) clSum += sample.fy / (q * chord);
      const meanCl = clSum / samples.length;
      let variance = 0;
      for (const sample of samples) {
        const deviation = sample.fy / (q * chord) - meanCl;
        variance += deviation * deviation;
      }
      wakeUnsteadiness = Math.sqrt(variance / samples.length);
    }

    const settledWindowSeconds =
      samples.length > 1
        ? (samples[samples.length - 1].atMs - samples[0].atMs) / 1000
        : 0;
    const settled =
      hasContour &&
      convectiveTime >= PHYSICS.convectiveSettleTime &&
      samples.length >= PHYSICS.settledMinSamples;

    return {
      fps: this.fps,
      substeps: this.substeps,
      grid: this.grid,
      paused: this.paused,
      smagorinskyEnabled: this.smagorinskyEnabled,
      computeForces: hasContour,
      simTimeSeconds: convectiveTime,
      viewMode: this.viewMode,
      steps: this.steps,
      mask: stats,
      forceX: meanFx,
      forceY: meanFy,
      cd: hasContour ? meanFx / (q * front) : 0,
      cl: hasContour ? meanFy / (q * chord) : 0,
      reynolds,
      convectiveTime,
      settled,
      settledCd,
      settledCl,
      wakeUnsteadiness,
      settledSamples: samples.length,
      settledWindowSeconds,
    };
  }

  /**
   * Turns on raw per-readback force logging for offline spectral analysis
   * (`?trace=forces`). The trace is step-indexed, so it stays analyzable even
   * when frame rate fluctuates. Disabling clears the buffer.
   */
  enableForceTrace(enabled: boolean): void {
    this.traceEnabled = enabled;
    if (!enabled) this.forceTrace = [];
  }

  /**
   * Snapshot of the raw force trace plus the lattice calibration needed to turn
   * a spectral peak into a Strouhal number.
   */
  exportForceTrace(): ForceTrace {
    const nu0 = (Math.max(PHYSICS.baseTau0, PHYSICS.tauFloor) - 0.5) / 3;
    const samples = this.forceTrace;
    const chord = Math.max(this.maskStats.chordLength, 1);

    // Recover the actual readback spacing from the data, then fall back to the
    // configured cadence if fewer than two samples exist.
    let sampleIntervalSteps = 0;
    if (samples.length >= 2) {
      const diffs: number[] = [];
      for (let index = 1; index < Math.min(samples.length, 32); index += 1) {
        diffs.push(samples[index].steps - samples[index - 1].steps);
      }
      diffs.sort((a, b) => a - b);
      sampleIntervalSteps = diffs[Math.floor(diffs.length / 2)];
    }
    if (!(sampleIntervalSteps > 0)) {
      sampleIntervalSteps = this.substeps * PHYSICS.fallbackForceIntervalFrames;
    }

    return {
      meta: {
        grid: this.grid,
        inletSpeed: PHYSICS.inletSpeed,
        nu0,
        substeps: this.substeps,
        sampleIntervalSteps,
        sampleCount: samples.length,
        firstStep: samples.length > 0 ? samples[0].steps : 0,
        lastStep: samples.length > 0 ? samples[samples.length - 1].steps : 0,
        settleStepsAtExport: this.settleSteps,
        diameterCells: chord,
        frontalHeight: this.maskStats.frontalHeight,
        chordLength: this.maskStats.chordLength,
        blockagePct: this.maskStats.blockagePct,
        reynolds: (PHYSICS.inletSpeed * chord) / nu0,
        smagorinskyEnabled: this.smagorinskyEnabled,
        fixedSubsteps: this.fixedSubsteps,
      },
      samples,
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('resize', this.handleWindowResize);
    if (this.rafHandle !== null) {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    this.disposeResources(this.res);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteProgram(this.stepProgram.program);
    this.gl.deleteProgram(this.dyeProgram.program);
    this.gl.deleteProgram(this.displayProgram.program);
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    this.gl.useProgram(null);
  }

  // ---------------------------------------------------------------- internals

  private frame = (now: number): void => {
    if (this.destroyed) return;

    const dt = now - this.lastFrameAt;
    this.lastFrameAt = now;
    if (dt > 0 && dt < 500) {
      this.frameTimes.push(dt);
      if (this.frameTimes.length > 30) this.frameTimes.shift();
    }
    const mean =
      this.frameTimes.length > 0
        ? this.frameTimes.reduce((sum, value) => sum + value, 0) / this.frameTimes.length
        : 16.7;
    this.fps = mean > 0 ? 1000 / mean : 0;

    if (!this.paused) this.governSubsteps(mean);

    // Always sync mask edits, even while paused, so draw changes are visible.
    this.syncMask();

    if (!this.paused) this.runSimulation();

    this.renderDisplay();
    this.emitTelemetry(now);
    this.rafHandle = requestAnimationFrame(this.frame);
  };

  private governSubsteps(meanFrameMs: number): void {
    // Ignore the first frames: shader compilation and first-use uploads always
    // spike. The spec's governor only steps down (8 → 6 → 4 → 3); there is no
    // upward path, so a transient can never permanently pin us at 3 substeps.
    this.warmupFrames += 1;
    if (this.warmupFrames < 45 || this.fixedSubsteps !== null) return;

    const index = SUBSTEP_LADDER.indexOf(this.substeps as (typeof SUBSTEP_LADDER)[number]);
    if (index > 0 && meanFrameMs > 20) {
      this.substeps = SUBSTEP_LADDER[index - 1];
      this.frameTimes = [];
    }
  }

  private runSimulation(): void {
    const substeps = this.substeps;
    const doForce =
      this.frameCounter % PHYSICS.fallbackForceIntervalFrames === 0 && this.maskStats.areaPx > 0;

    for (let step = 0; step < substeps; step += 1) {
      const last = step === substeps - 1;
      this.stepLattice(doForce && last);
    }

    if (doForce) {
      this.res.reducer.run(this.res.forceTex);
      this.force = this.res.reducer.read();
      this.forceHistory.push(this.force);
      if (this.forceHistory.length > 12) this.forceHistory.shift();
      if (this.traceEnabled) this.recordTraceSample(substeps);
      this.recordSettledSample();
    }

    this.advectDye(substeps);
    this.steps += substeps;
    this.settleSteps += substeps;
    this.frameCounter += 1;
  }

  /**
   * Keeps the last ~8 readbacks (≈1.5 s at the 5 Hz fallback cadence) once the
   * wake has convected t* ≥ 2. Uses sample count rather than wall time so slow
   * software-rendered frames still accumulate a usable settled mean.
   */
  /**
   * Appends one raw force readback, indexed by the lattice step count at the
   * moment of readback (`this.steps` has not yet been advanced for this frame).
   * Force coefficients use the same normalisation as the telemetry snapshot.
   */
  private recordTraceSample(substeps: number): void {
    const stats = this.maskStats;
    if (stats.areaPx === 0) return;
    const q = 0.5 * PHYSICS.inletSpeed * PHYSICS.inletSpeed;
    const front = Math.max(stats.frontalHeight, 1);
    const chord = Math.max(stats.chordLength, 1);
    this.forceTrace.push({
      steps: this.steps + substeps,
      fx: this.force.fx,
      fy: this.force.fy,
      cd: this.force.fx / (q * front),
      cl: this.force.fy / (q * chord),
    });
    if (this.forceTrace.length > 200000) this.forceTrace.shift();
  }

  private recordSettledSample(): void {
    const chord = Math.max(this.maskStats.chordLength, 1);
    const convectiveTime = (this.settleSteps * PHYSICS.inletSpeed) / chord;
    if (convectiveTime < PHYSICS.convectiveSettleTime) return;

    this.settledHistory.push({ fx: this.force.fx, fy: this.force.fy, atMs: performance.now() });
    while (this.settledHistory.length > PHYSICS.settledWindowSamples) {
      this.settledHistory.shift();
    }
  }

  private rampSpeed(): number {
    const ramp = Math.min(1, this.steps / PHYSICS.inletRampSteps);
    return PHYSICS.inletSpeed * ramp;
  }

  private stepLattice(computeForces: boolean): void {
    const gl = this.gl;
    const res = this.res;
    const { width, height } = this.grid;

    const write = this.readIsA ? res.fboB : res.fboA;
    const read0 = this.readIsA ? res.tex0A : res.tex0B;
    const read1 = this.readIsA ? res.tex1A : res.tex1B;
    const read2 = this.readIsA ? res.tex2A : res.tex2B;

    gl.bindFramebuffer(gl.FRAMEBUFFER, write);
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.stepProgram.program);

    bindTexture(gl, this.stepProgram, 'uTex0', 0, read0);
    bindTexture(gl, this.stepProgram, 'uTex1', 1, read1);
    bindTexture(gl, this.stepProgram, 'uTex2', 2, read2);
    bindTexture(gl, this.stepProgram, 'uMaskTex', 3, res.maskTex);

    gl.uniform2f(uniform(this.stepProgram, 'uGridSize'), width, height);
    gl.uniform1f(uniform(this.stepProgram, 'uInletSpeed'), this.rampSpeed());
    gl.uniform1f(uniform(this.stepProgram, 'uTau0'), PHYSICS.baseTau0);
    gl.uniform1f(
      uniform(this.stepProgram, 'uSmagorinsky'),
      this.smagorinskyEnabled ? 1 : 0,
    );
    gl.uniform1f(uniform(this.stepProgram, 'uComputeForces'), computeForces ? 1 : 0);

    drawFullscreen(gl, this.vao);
    this.readIsA = !this.readIsA;
  }

  private advectDye(substeps: number): void {
    const gl = this.gl;
    const res = this.res;
    const { width, height } = this.grid;

    const write = this.dyeReadIsA ? res.dyeFboB : res.dyeFboA;
    const readDye = this.dyeReadIsA ? res.dyeA : res.dyeB;
    const velocity = this.readIsA ? res.tex2A : res.tex2B;

    gl.bindFramebuffer(gl.FRAMEBUFFER, write);
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.dyeProgram.program);

    bindTexture(gl, this.dyeProgram, 'uDye', 0, readDye);
    bindTexture(gl, this.dyeProgram, 'uTex2', 1, velocity);

    gl.uniform2f(uniform(this.dyeProgram, 'uGridSize'), width, height);
    gl.uniform1f(uniform(this.dyeProgram, 'uDt'), substeps);
    gl.uniform1f(uniform(this.dyeProgram, 'uDecay'), 0.998);

    drawFullscreen(gl, this.vao);
    this.dyeReadIsA = !this.dyeReadIsA;
  }

  /**
   * Sizes the display backing store from the canvas CSS box at device-pixel
   * density. The lattice stays at 384×192 (or 256×128) for physics; only the
   * final compositing pass runs at native resolution, so smoke, vorticity and
   * silhouette edges are reconstructed instead of magnified as blocks.
   */
  private resizeDisplay(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssWidth = Math.max(1, Math.round(rect.width || window.innerWidth));
    const cssHeight = Math.max(1, Math.round(rect.height || window.innerHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    // Cap the pixel budget so a 4K retina window cannot stall the display pass.
    const maxPixels = 2_600_000;
    let scale = dpr;
    const budgeted = cssWidth * cssHeight * scale * scale;
    if (budgeted > maxPixels) scale *= Math.sqrt(maxPixels / budgeted);

    const width = Math.max(1, Math.round(cssWidth * scale));
    const height = Math.max(1, Math.round(cssHeight * scale));
    if (width === this.canvas.width && height === this.canvas.height) return;

    this.canvas.width = width;
    this.canvas.height = height;
    this.displayWidth = width;
    this.displayHeight = height;
  }

  private renderDisplay(): void {
    const gl = this.gl;
    const res = this.res;
    const { width, height } = this.grid;

    const velocity = this.readIsA ? res.tex2A : res.tex2B;
    const dye = this.dyeReadIsA ? res.dyeA : res.dyeB;

    const viewWidth = this.displayWidth || this.canvas.width;
    const viewHeight = this.displayHeight || this.canvas.height;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, viewWidth, viewHeight);
    gl.useProgram(this.displayProgram.program);

    bindTexture(gl, this.displayProgram, 'uTex2', 0, velocity);
    bindTexture(gl, this.displayProgram, 'uDyeTex', 1, dye);
    bindTexture(gl, this.displayProgram, 'uDisplayMaskTex', 2, res.displayMaskTex);
    bindTexture(gl, this.displayProgram, 'uVideoTex', 3, res.videoTex);

    gl.uniform2f(uniform(this.displayProgram, 'uGridSize'), width, height);
    gl.uniform2f(uniform(this.displayProgram, 'uResolution'), viewWidth, viewHeight);
    gl.uniform1f(uniform(this.displayProgram, 'uInletSpeed'), PHYSICS.inletSpeed);
    gl.uniform1i(
      uniform(this.displayProgram, 'uView'),
      this.viewMode === 'velocity-wake' ? 1 : 0,
    );
    gl.uniform1f(uniform(this.displayProgram, 'uShowGrid'), this.showGrid ? 1 : 0);
    gl.uniform1f(uniform(this.displayProgram, 'uHasVideo'), this.videoActive ? 1 : 0);

    drawFullscreen(gl, this.vao);
  }

  private syncMask(force = false): void {
    if (!this.maskDirty && !force) return;
    const gl = this.gl;
    const res = this.res;
    const { width, height } = this.grid;
    const safe = this.safe;

    this.prevMask.set(this.uploadedMask);

    let area = 0;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    let sumX = 0;
    let sumY = 0;
    let touchesBorder = false;
    let intersection = 0;
    let union = 0;

    const rgba = this.maskRgba;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const cell = y * width + x;
        const solid = this.currMask[cell] !== 0;
        const prev = this.prevMask[cell] !== 0;
        const inSafe = x >= safe.minX && x <= safe.maxX && y >= safe.minY && y <= safe.maxY;
        const offset = cell * 4;
        rgba[offset] = solid ? 255 : 0;
        rgba[offset + 1] = prev ? 255 : 0;
        rgba[offset + 2] = inSafe ? 255 : 0;
        rgba[offset + 3] =
          this.baselineMask !== null && this.baselineMask[cell] !== 0 ? 255 : 0;

        if (solid && prev) intersection += 1;
        if (solid || prev) union += 1;

        if (solid) {
          area += 1;
          sumX += x;
          sumY += y;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          if (x === safe.minX || x === safe.maxX || y === safe.minY || y === safe.maxY) {
            touchesBorder = true;
          }
        }
      }
    }

    gl.bindTexture(gl.TEXTURE_2D, res.maskTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      width,
      height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      rgba,
    );
    gl.bindTexture(gl.TEXTURE_2D, null);

    this.uploadedMask.set(this.currMask);
    this.maskDirty = false;
    this.updateDisplayMask();

    const frontalHeight = maxY >= 0 ? maxY - minY + 1 : 0;
    const chordLength = maxX >= 0 ? maxX - minX + 1 : 0;
    const computedStats: MaskStats = {
      areaPx: area,
      centroidX: area > 0 ? sumX / area : 0,
      centroidY: area > 0 ? sumY / area : 0,
      frontalHeight,
      chordLength,
      blockagePct: (frontalHeight / height) * 100,
      touchesBorder,
      maskIoUDelta: union > 0 ? 1 - intersection / union : 0,
      componentCount: area > 0 ? 1 : 0,
      updatedAtMs: performance.now(),
    };

    // Vision frames carry pipeline stats (component count, PCA chord, IoU).
    // Direct edits (draw mode) fall back to the geometric scan above.
    this.maskStats = this.pendingStats ?? computedStats;
    this.pendingStats = null;

    if (this.resetSettlingOnMask) {
      this.settleSteps = 0;
      this.forceHistory = [];
      this.settledHistory = [];
      this.forceTrace = [];
    }
    this.resetSettlingOnMask = true;
  }

  /**
   * Rebuilds the display-only mask: a separable 7-tap (σ ≈ 1.2 cells) blur of
   * the binary silhouette and Baseline A, so the native-resolution compositing
   * pass can draw one continuous contour instead of the lattice staircase.
   * Runs only when the mask changes — never per frame.
   */
  private updateDisplayMask(): void {
    const gl = this.gl;
    const { width, height } = this.grid;
    const rgba = this.displayMaskRgba;
    rgba.fill(0);
    this.blurMaskChannel(this.currMask, rgba, 0, width, height);
    this.blurMaskChannel(this.baselineMask, rgba, 3, width, height);

    gl.bindTexture(gl.TEXTURE_2D, this.res.displayMaskTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      width,
      height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      rgba,
    );
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /**
   * Separable 7-tap blur (σ ≈ 1.2 cells) of one binary channel into
   * `out[outOffset]`. Wider than a bilinear reconstruction so the vision
   * pipeline's one-cell contour noise reads as a smooth surface at native
   * resolution, while the physics mask itself stays strictly binary.
   */
  private blurMaskChannel(
    src: Uint8Array | null,
    out: Uint8Array,
    outOffset: number,
    width: number,
    height: number,
  ): void {
    if (src === null) return;
    const scratch = this.blurScratch;
    const lastX = width - 1;
    const lastY = height - 1;
    const kernel = BLUR_KERNEL;
    const radius = (kernel.length - 1) / 2;
    const norm = BLUR_KERNEL_NORM;

    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        let acc = 0;
        for (let k = -radius; k <= radius; k += 1) {
          const sx = Math.min(lastX, Math.max(0, x + k));
          acc += (src[row + sx] !== 0 ? 1 : 0) * kernel[k + radius];
        }
        scratch[row + x] = acc / norm;
      }
    }

    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        let acc = 0;
        for (let k = -radius; k <= radius; k += 1) {
          const sy = Math.min(lastY, Math.max(0, y + k));
          acc += scratch[sy * width + x] * kernel[k + radius];
        }
        out[(row + x) * 4 + outOffset] = Math.round((acc / norm) * 255);
      }
    }
  }

  /**
   * Ghost-only upload: rewrites MaskTex alpha without touching curr/prev/safe
   * pixels, stats, or the settling clock. Used when Baseline A is pinned or
   * cleared while the simulation is frozen and maskDirty is false.
   */
  private uploadGhostOverlay(): void {
    const gl = this.gl;
    const rgba = this.maskRgba;
    const baseline = this.baselineMask;
    const total = this.grid.width * this.grid.height;
    for (let cell = 0; cell < total; cell += 1) {
      rgba[cell * 4 + 3] = baseline !== null && baseline[cell] !== 0 ? 255 : 0;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.res.maskTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      this.grid.width,
      this.grid.height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      rgba,
    );
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.updateDisplayMask();
  }

  private emitTelemetry(now: number): void {
    if (!this.onTelemetry) return;
    if (now - this.lastEmitAt < 200) return;
    this.lastEmitAt = now;
    this.onTelemetry(this.getSnapshot());
  }
}
