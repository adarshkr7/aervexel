import type { GridSize, MaskStats } from '../types/simulation';
import type { SafeZone } from '../engine/presets';

/**
 * 4-neighbor connected-component isolation and geometry for the conditioned
 * binary mask. Input rows follow the lattice convention (row 0 = y 0), which
 * keeps centroid/frontal-height values consistent with the solver.
 */
export const MIN_COMPONENT_PX = 40;
export const MIN_MULTI_COMPONENT_PX = 120;

export interface ContourResult {
  /** Largest kept component, lattice orientation. */
  readonly mask: Uint8Array;
  readonly stats: MaskStats;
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

export class ContourAnalyzer {
  private readonly labels: Int32Array;
  private readonly queue: Int32Array;
  private readonly kept: Uint8Array;
  private readonly previous: Uint8Array;

  constructor(
    private readonly grid: GridSize,
    private readonly safe: SafeZone,
  ) {
    const total = grid.width * grid.height;
    this.labels = new Int32Array(total);
    this.queue = new Int32Array(total);
    this.kept = new Uint8Array(total);
    this.previous = new Uint8Array(total);
  }

  reset(): void {
    this.previous.fill(0);
  }

  /**
   * Returns the largest component (>= 40 px) — or all components >= 120 px when
   * `multiElement` is enabled — plus motion/geometry stats.
   */
  analyze(binary: Uint8Array, filterComponents = true, multiElement = false): ContourResult {
    const { width, height } = this.grid;
    const total = width * height;
    if (binary.length !== total) {
      throw new Error('ContourAnalyzer received a mask with the wrong cell count');
    }

    this.labels.fill(0);
    this.kept.fill(0);

    let nextLabel = 1;
    let largestLabel = 0;
    let largestArea = 0;
    let validComponentCount = 0;
    let rawComponentCount = 0;
    let totalSolid = 0;
    const multiLabels = multiElement ? new Set<number>() : null;

    for (let seed = 0; seed < total; seed += 1) {
      if (binary[seed] === 0 || this.labels[seed] !== 0) continue;

      const label = nextLabel;
      nextLabel += 1;
      rawComponentCount += 1;
      let head = 0;
      let tail = 0;
      this.queue[tail++] = seed;
      this.labels[seed] = label;
      let size = 0;

      while (head < tail) {
        const cell = this.queue[head++];
        size += 1;
        const x = cell % width;
        const y = (cell / width) | 0;

        if (x > 0) {
          const next = cell - 1;
          if (binary[next] !== 0 && this.labels[next] === 0) {
            this.labels[next] = label;
            this.queue[tail++] = next;
          }
        }
        if (x < width - 1) {
          const next = cell + 1;
          if (binary[next] !== 0 && this.labels[next] === 0) {
            this.labels[next] = label;
            this.queue[tail++] = next;
          }
        }
        if (y > 0) {
          const next = cell - width;
          if (binary[next] !== 0 && this.labels[next] === 0) {
            this.labels[next] = label;
            this.queue[tail++] = next;
          }
        }
        if (y < height - 1) {
          const next = cell + width;
          if (binary[next] !== 0 && this.labels[next] === 0) {
            this.labels[next] = label;
            this.queue[tail++] = next;
          }
        }
      }

      totalSolid += size;
      if (size >= MIN_COMPONENT_PX) {
        validComponentCount += 1;
        if (size > largestArea) {
          largestArea = size;
          largestLabel = label;
        }
        if (multiLabels && size >= MIN_MULTI_COMPONENT_PX) {
          multiLabels.add(label);
        }
      }
    }

    const keptComponentCount = filterComponents
      ? multiLabels && multiLabels.size > 0
        ? multiLabels.size
        : largestLabel !== 0
          ? 1
          : 0
      : rawComponentCount;

    const hasForeground = filterComponents
      ? multiLabels
        ? multiLabels.size > 0 || largestLabel !== 0
        : largestLabel !== 0
      : totalSolid > 0;
    if (!hasForeground) {
      const delta = this.iouDelta();
      const stats: MaskStats = {
        ...EMPTY_STATS,
        maskIoUDelta: delta,
        componentCount: validComponentCount,
        updatedAtMs: performance.now(),
      };
      return { mask: this.kept, stats };
    }

    let area = 0;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    let sumX = 0;
    let sumY = 0;
    let sumX2 = 0;
    let sumY2 = 0;
    let sumXY = 0;
    let touchesBorder = false;

    for (let cell = 0; cell < total; cell += 1) {
      const lbl = this.labels[cell];
      const included = filterComponents
        ? multiLabels && multiLabels.size > 0
          ? multiLabels.has(lbl)
          : lbl === largestLabel
        : binary[cell] !== 0;
      if (!included) continue;
      this.kept[cell] = 1;
      const x = cell % width;
      const y = (cell / width) | 0;

      area += 1;
      sumX += x;
      sumY += y;
      sumX2 += x * x;
      sumY2 += y * y;
      sumXY += x * y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (
        x === this.safe.minX ||
        x === this.safe.maxX ||
        y === this.safe.minY ||
        y === this.safe.maxY
      ) {
        touchesBorder = true;
      }
    }

    const centroidX = sumX / area;
    const centroidY = sumY / area;
    const cxx = Math.max(0, sumX2 / area - centroidX * centroidX);
    const cyy = Math.max(0, sumY2 / area - centroidY * centroidY);
    const cxy = sumXY / area - centroidX * centroidY;
    const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);

    let minProjection = Number.POSITIVE_INFINITY;
    let maxProjection = Number.NEGATIVE_INFINITY;
    for (let cell = 0; cell < total; cell += 1) {
      if (this.kept[cell] === 0) continue;
      const x = cell % width;
      const y = (cell / width) | 0;
      const projection = x * cos + y * sin;
      if (projection < minProjection) minProjection = projection;
      if (projection > maxProjection) maxProjection = projection;
    }

    const frontalHeight = maxY - minY + 1;
    const projectedChord =
      Number.isFinite(minProjection) && Number.isFinite(maxProjection)
        ? maxProjection - minProjection + 1
        : maxX - minX + 1;
    // Safety fallback from the spec: never report a chord shorter than the
    // frontal height (nearly circular silhouettes).
    const chordLength = Math.max(frontalHeight, projectedChord);

    const stats: MaskStats = {
      areaPx: area,
      centroidX,
      centroidY,
      frontalHeight,
      chordLength,
      blockagePct: (frontalHeight / height) * 100,
      touchesBorder,
      maskIoUDelta: this.iouDelta(),
      componentCount: keptComponentCount,
      updatedAtMs: performance.now(),
    };

    return { mask: this.kept, stats };
  }

  /** Symmetric difference / union against the previous kept contour. */
  private iouDelta(): number {
    let intersection = 0;
    let union = 0;
    for (let i = 0; i < this.kept.length; i += 1) {
      const current = this.kept[i] !== 0;
      const previous = this.previous[i] !== 0;
      if (current && previous) intersection += 1;
      if (current || previous) union += 1;
    }
    const delta = union > 0 ? (union - intersection) / union : 0;
    this.previous.set(this.kept);
    return delta;
  }
}
