import type { LesMode, LiveForcePoint, RegimeState, TelemetryPhysicsProfile } from './simulation';
import type { SpectralAnalysis } from '../engine/SpectralAnalyzer';

export type TunnelMode = '2d' | '3d';

export type GridPreset3DId = 'fast' | 'balanced' | 'high' | 'ultra';

export interface GridSize3D {
  readonly id: GridPreset3DId;
  readonly label: string;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
}

export const GRID_PRESETS_3D: Record<GridPreset3DId, GridSize3D> = {
  fast: { id: 'fast', label: '96×48×48', nx: 96, ny: 48, nz: 48 },
  balanced: { id: 'balanced', label: '128×64×64', nx: 128, ny: 64, nz: 64 },
  high: { id: 'high', label: '192×80×80', nx: 192, ny: 80, nz: 80 },
  ultra: { id: 'ultra', label: '256×96×96', nx: 256, ny: 96, nz: 96 },
};

export type CadPreset3DId =
  | 'sphere'
  | 'ahmed-25'
  | 'ahmed-35'
  | 'naca0012-wing'
  | 'bluff-cube';

export type CadOrientationOp =
  | 'turn-left'
  | 'turn-right'
  | 'turn-up'
  | 'turn-down'
  | 'flip-vertical'
  | 'flip-horizontal';

export type GroundMode3D = 'free-air' | 'moving-ground';
export type RefAreaMode3D = 'frontal' | 'planform';
export type WallMode3D = 'halfway-bb' | 'curved-ibb';
export type SliceField3D = 'speed' | 'vorticity' | 'cp';

export interface CadTransform3D {
  readonly pitchDeg: number; // Angle of Attack (alpha)
  readonly yawDeg: number; // Sideslip (beta)
  readonly rollDeg: number;
  readonly modelScale: number; // Fraction of tunnel height (0.15 .. 0.65)
  readonly groundClearance: number; // Cells above floor in moving-ground mode (or normalized vertical offset)
}

export interface CadMeshData {
  readonly id: string;
  readonly name: string;
  readonly presetId: CadPreset3DId | null;
  readonly positions: Float32Array; // Centered unit-length coordinates [-0.5..0.5] along primary axis
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly triangleCount: number;
  readonly vertexCount: number;
  readonly boundsMin: readonly [number, number, number];
  readonly boundsMax: readonly [number, number, number];
}

export interface CadMetrics3D {
  readonly frontalAreaPx: number;
  readonly planformAreaPx: number;
  readonly refAreaPx: number;
  readonly charLengthPx: number; // L_ref in lattice cells
  readonly blockagePct: number;
  readonly centroid: readonly [number, number, number]; // Grid coordinates [cx, cy, cz]
  readonly solidVoxelCount: number;
  readonly boundaryFluidCount: number;
  readonly voxelizeMs: number;
  readonly bboxGridMin: readonly [number, number, number];
  readonly bboxGridMax: readonly [number, number, number];
}

export interface VisOverlay3D {
  readonly surfaceCp: boolean;
  readonly sliceXY: boolean;
  readonly sliceXZ: boolean;
  readonly sliceYZ: boolean;
  readonly sliceZNorm: number; // 0..1 along Z for XY plane
  readonly sliceYNorm: number; // 0..1 along Y for XZ plane
  readonly sliceXNorm: number; // 0..1 along X for YZ plane
  readonly sliceField: SliceField3D;
  readonly streamlines: boolean;
  readonly qWake: boolean;
  readonly qThreshold: number;
}

export interface CutPlaneData {
  readonly width: number;
  readonly height: number;
  readonly values: Float32Array; // scalar values in field range
}

export interface VisFields3D {
  readonly vertexCp: Float32Array | null;
  readonly sliceXY: CutPlaneData | null;
  readonly sliceXZ: CutPlaneData | null;
  readonly sliceYZ: CutPlaneData | null;
  readonly streamlineVertices: Float32Array | null; // packed [x, y, z, speedNorm, ...] in grid coords
  readonly streamlineCount: number;
  readonly streamlineSegments: number;
  readonly qWakePoints: Float32Array | null; // packed [x, y, z, val, ...] in grid coords
  readonly qWakePointCount: number;
}

export interface TelemetryPoint3D {
  readonly steps: number;
  readonly convectiveTime: number;
  readonly cd: number;
  readonly cl: number;
  readonly cs: number;
  readonly cmPitch: number;
  readonly cmYaw: number;
  readonly cmRoll: number;
}

export interface Engine3DSnapshot {
  readonly steps: number;
  readonly settleSteps: number;
  readonly fps: number;
  readonly substeps: number;
  readonly grid: GridSize3D;
  readonly paused: boolean;
  readonly reynolds: number;
  readonly inletSpeed: number;
  readonly tau0: number;
  readonly nu0: number;
  readonly nuTurbMax: number;
  readonly turbulenceIntensity: number;
  readonly lesMode: LesMode;
  readonly lesActive: boolean;
  readonly smagorinskyCs: number;
  readonly wallMode: WallMode3D;
  readonly groundMode: GroundMode3D;
  readonly refAreaMode: RefAreaMode3D;
  readonly regimeState: RegimeState;
  readonly settled: boolean;
  readonly convectiveTime: number;
  readonly requiredConvectiveTime: number;
  readonly settledSamples: number;
  readonly settledWindowSeconds: number;
  readonly observedPeriods: number;
  readonly forceX: number;
  readonly forceY: number;
  readonly forceZ: number;
  readonly momentX: number;
  readonly momentY: number;
  readonly momentZ: number;
  readonly cd: number;
  readonly cl: number;
  readonly cs: number;
  readonly settledCd: number;
  readonly settledCl: number;
  readonly settledCs: number;
  readonly clRms: number;
  readonly cmRoll: number;
  readonly cmYaw: number;
  readonly cmPitch: number;
  readonly strouhal: number | null;
  readonly spectral: SpectralAnalysis;
  readonly forceSeries: readonly TelemetryPoint3D[];
  readonly compatibleRecentForces: readonly LiveForcePoint[];
  readonly metrics: CadMetrics3D;
  readonly f16Active: boolean;
  readonly adapterName: string;
  readonly maxStorageMB: number;
}

export interface Baseline3D {
  readonly label: string;
  readonly cd: number;
  readonly cl: number;
  readonly cs: number;
  readonly ld: number;
  readonly cmPitch: number;
  readonly blockagePct: number;
  readonly reynolds: number;
  readonly gridLabel: string;
}

export interface SweepPoint3D {
  readonly axis: 'pitch' | 'yaw';
  readonly angleDeg: number;
  readonly reynolds: number;
  readonly cd: number;
  readonly cl: number;
  readonly cs: number;
  readonly cmPitch: number;
  readonly cmYaw: number;
  readonly ld: number;
  readonly settled: boolean;
}

export const PHYSICS_3D = {
  inletSpeed: 0.08,
  tauFloor: 0.506,
  baseTau0: 0.54,
  smagorinskyCs: 0.12,
  steadyMinConvectiveTime: 10.0,
  unsteadyMinConvectiveTime: 22.0,
  forceIntervalFrames: 2,
  streamlineCount: 768,
  streamlineTrail: 20,
} as const;

/**
 * 3D settling gates. The 3D solver runs at a different cell count and cadence
 * than the 2D tunnel, so it must not inherit the 2D `PHYSICS` thresholds.
 */
export const TELEMETRY_3D: TelemetryPhysicsProfile = {
  convectiveSettleTime: 2.0,
  steadyMinConvectiveTime: PHYSICS_3D.steadyMinConvectiveTime,
  unsteadyMinConvectiveTime: PHYSICS_3D.unsteadyMinConvectiveTime,
  sheddingReThreshold: 50,
  minSheddingPeriods: 3,
  settledWindowSamples: 8,
  settledMinSamples: 8,
};
