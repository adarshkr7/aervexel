/**
 * Shared simulation contracts for Aervexel.
 *
 * The numbers in PHYSICS are locked by the master spec. Chunks 2-6 import
 * these instead of re-typing magic numbers, so TypeScript, GLSL uniforms, and
 * the CPU vision pipeline can never silently drift apart.
 */

export interface GridSize {
  readonly width: number;
  readonly height: number;
}

export const GRID_PRESETS = {
  standard: { width: 384, height: 192, label: '384 × 192' },
  fast: { width: 256, height: 128, label: '256 × 128 Fast' },
} as const satisfies Record<string, GridSize & { label: string }>;

export type GridPresetId = keyof typeof GRID_PRESETS;
export type GridPreset = (typeof GRID_PRESETS)[GridPresetId];

/** Display view: signed-vorticity smoke, or velocity with negative-ux wake tint. */
export type ViewMode = 'smoke-vorticity' | 'velocity-wake';

/** Input source: bundled desk clips, live webcam, or mouse/touch drawing. */
export type SourceMode = 'clip' | 'webcam' | 'draw';

export type MaskMode = 'empty-desk' | 'silhouette';

export interface D2Q9Direction {
  readonly index: number;
  readonly cx: number;
  readonly cy: number;
  readonly weight: number;
  readonly opposite: number;
}

/**
 * Exact D2Q9 packing order. Texture channels follow this table:
 *   Tex0 = (f0, f1, f2, f3), Tex1 = (f4, f5, f6, f7), Tex2.r = f8.
 */
export const D2Q9_DIRECTIONS: readonly D2Q9Direction[] = [
  { index: 0, cx: 0, cy: 0, weight: 4 / 9, opposite: 0 },
  { index: 1, cx: 1, cy: 0, weight: 1 / 9, opposite: 3 },
  { index: 2, cx: 0, cy: 1, weight: 1 / 9, opposite: 4 },
  { index: 3, cx: -1, cy: 0, weight: 1 / 9, opposite: 1 },
  { index: 4, cx: 0, cy: -1, weight: 1 / 9, opposite: 2 },
  { index: 5, cx: 1, cy: 1, weight: 1 / 36, opposite: 7 },
  { index: 6, cx: -1, cy: 1, weight: 1 / 36, opposite: 8 },
  { index: 7, cx: -1, cy: -1, weight: 1 / 36, opposite: 5 },
  { index: 8, cx: 1, cy: -1, weight: 1 / 36, opposite: 6 },
];

export const PHYSICS = {
  /** Inlet lattice speed and its 100-step startup ramp. */
  inletSpeed: 0.08,
  inletRampSteps: 100,
  speedOfSound2: 1 / 3,

  /** BGK + wall-safe Smagorinsky guards. */
  tauFloor: 0.525,
  /** Fixed base relaxation time. nu0 = (tau0 - 0.5) / 3 ≈ 0.0167. */
  baseTau0: 0.55,
  smagorinskyCs: 0.14,

  /** Outlet: zero-gradient copy + 16-cell quadratic viscous sponge. */
  spongeCells: 16,
  spongeTauMax: 1.6,

  /** Macroscopic safety clamps. */
  rhoMin: 0.7,
  rhoMax: 1.3,
  speedLimit: 0.18,
  populationMin: 0.0,
  populationMax: 2.0,

  /** Fresh-node refill (prevSolid && !currSolid) limits. */
  refillRhoMin: 0.8,
  refillRhoMax: 1.2,
  refillSpeedLimit: 0.12,
  refillFallbackRho: 1.0,

  /** Ladd momentum exchange: pressure offset is rho0 = 1.0. */
  pressureOffsetRho: 1.0,
  forceIntervalFrames: 6,
  /** Synchronous readPixels fallback cadence (5 Hz at 60 FPS). */
  fallbackForceIntervalFrames: 12,

  /** Telemetry gates. */
  convectiveSettleTime: 2.0,
  rollingWindowSeconds: 1.5,
  /** Force readback samples retained for the settled mean (~1.5 s at 5 Hz). */
  settledWindowSamples: 8,
  /** Minimum samples before a settled mean is reported or Baseline A can pin. */
  settledMinSamples: 8,
  maskMotionThreshold: 0.015,
  highBlockagePct: 25,
  matchedScaleTolerancePct: 3,
} as const;

export interface MaskStats {
  readonly areaPx: number;
  readonly centroidX: number;
  readonly centroidY: number;
  readonly frontalHeight: number;
  readonly chordLength: number;
  readonly blockagePct: number;
  readonly touchesBorder: boolean;
  readonly maskIoUDelta: number;
  readonly componentCount: number;
  readonly updatedAtMs: number;
}

export interface FlowMetrics {
  readonly cd: number;
  readonly cl: number;
  readonly frontalHeight: number;
  readonly chordLength: number;
  readonly blockagePct: number;
}

export interface BaselineA {
  readonly metrics: FlowMetrics;
  readonly pinnedAtMs: number;
}

/**
 * One raw force readback, indexed by lattice step rather than wall time.
 *
 * Headless FPS varies, so wall-clock sampling would produce non-uniform
 * intervals and corrupt an FFT. Fixed substeps + the fixed readback cadence
 * give a constant `sampleIntervalSteps`.
 */
export interface ForceTraceSample {
  /** Lattice steps completed when this readback was taken. */
  readonly steps: number;
  readonly fx: number;
  readonly fy: number;
  readonly cd: number;
  readonly cl: number;
}

export interface ForceTraceMeta {
  readonly grid: GridSize;
  readonly inletSpeed: number;
  readonly nu0: number;
  readonly substeps: number;
  /** Lattice steps between consecutive samples (constant for a valid trace). */
  readonly sampleIntervalSteps: number;
  readonly sampleCount: number;
  readonly firstStep: number;
  readonly lastStep: number;
  /** Steps accumulated after the mask was last (re)loaded. */
  readonly settleStepsAtExport: number;
  readonly diameterCells: number;
  readonly frontalHeight: number;
  readonly chordLength: number;
  readonly blockagePct: number;
  readonly reynolds: number;
  readonly smagorinskyEnabled: boolean;
  readonly fixedSubsteps: number | null;
}

export interface ForceTrace {
  readonly meta: ForceTraceMeta;
  readonly samples: readonly ForceTraceSample[];
}

/** One vision-pipeline tick, recorded for the Day 3 hostile-capture test. */
export interface VisionTraceSample {
  readonly atMs: number;
  readonly scenarioMs: number;
  readonly raw: boolean;
  readonly calibrating: boolean;
  readonly areaPx: number;
  readonly centroidX: number;
  readonly centroidY: number;
  readonly frontalHeight: number;
  readonly chordLength: number;
  readonly blockagePct: number;
  readonly touchesBorder: boolean;
  /** Solid cells removed by the safe-zone crop on this frame. */
  readonly outsideSafePx: number;
  /** Uploaded-mask solid cells on the outermost lattice row/column. Must stay 0. */
  readonly borderLeakPx: number;
  /** Solid cells on the outer border before cropping and component filtering. */
  readonly borderCandidatePx: number;
  readonly maskIoUDelta: number;
  readonly componentCount: number;
  readonly cd: number;
  readonly cl: number;
  readonly settled: boolean;
  readonly wakeUnsteadiness: number;
  readonly steps: number;
}

export interface VisionTraceMeta {
  readonly scene: string;
  readonly feed: string;
  readonly raw: boolean;
  /** False only for the explicit unsafe `?crop=off` failure capture. */
  readonly crop: boolean;
  readonly grid: GridSize;
  readonly startedAtMs: number;
  readonly sampleCount: number;
  readonly calibrationFrameTarget: number;
}

export interface VisionTrace {
  readonly meta: VisionTraceMeta;
  readonly samples: readonly VisionTraceSample[];
}

export interface TelemetrySample {
  readonly t: number;
  readonly cd: number;
  readonly cl: number;
  readonly wakeWidthCells: number;
  readonly blockagePct: number;
  readonly reynolds: number;
}

export interface SettledReadout {
  readonly cd: number;
  readonly cl: number;
  readonly wakeWidthCells: number;
  readonly blockagePct: number;
  readonly windowSeconds: number;
  readonly sampleCount: number;
}

export interface EngineStats {
  readonly fps: number;
  readonly substeps: number;
  readonly grid: GridSize;
  readonly paused: boolean;
  readonly smagorinskyEnabled: boolean;
  readonly computeForces: boolean;
  readonly simTimeSeconds: number;
}

/** Full state published by LbmEngine at ~5 Hz for the instrument HUD. */
export interface EngineSnapshot extends EngineStats {
  readonly viewMode: ViewMode;
  readonly steps: number;
  readonly mask: MaskStats;
  readonly forceX: number;
  readonly forceY: number;
  readonly cd: number;
  readonly cl: number;
  readonly reynolds: number;
  /** Convective time t* = steps · u0 / L_ref. */
  readonly convectiveTime: number;
  readonly settled: boolean;
  /** Mean c_d over the rolling settled window (0 until samples exist). */
  readonly settledCd: number;
  /** Mean c_l over the rolling settled window (0 until samples exist). */
  readonly settledCl: number;
  /**
   * RMS fluctuation of c_l over the settled window. A dimensionless 2D
   * wake-unsteadiness index, not a physical velocity.
   */
  readonly wakeUnsteadiness: number;
  /** Force samples currently in the rolling window. */
  readonly settledSamples: number;
  /** Wall-clock span of those samples, in seconds. */
  readonly settledWindowSeconds: number;
}
