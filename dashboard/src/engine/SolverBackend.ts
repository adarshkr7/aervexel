import type {
  BaselineA,
  EngineSnapshot,
  FlowProbe,
  ForceTrace,
  GridSize,
  LesMode,
  MaskStats,
  SolverBackendKind,
  ViewMode,
  WallMode,
} from '../types/simulation';

export interface BackendCapabilities {
  readonly kind: SolverBackendKind;
  readonly label: string;
  readonly asyncReadback: boolean;
  readonly notes: string;
}

export interface WebGpuSupportInfo {
  readonly supported: boolean;
  readonly adapterName: string | null;
  readonly computeReady: boolean;
  readonly reason: string;
}

/**
 * Clean backend boundary decoupling the D2Q9 solver execution from the UI workbench.
 * Today executed by WebGL2MrtBackend (LbmEngine); ready for progressive WebGPU compute
 * backends with storage buffers and zero ping-pong FBO overhead.
 */
export interface ISolverBackend {
  readonly kind: SolverBackendKind;

  start(): void;
  destroy(): void;

  setPaused(paused: boolean): void;
  isPaused(): boolean;
  setGrid(grid: GridSize): void;
  getGrid(): GridSize;
  setViewMode(mode: ViewMode): void;
  setGridVisible(visible: boolean): void;
  setBrushRadius(radius: number): void;

  setInletSpeed(speed: number): void;
  setTau0(tau: number): void;
  setLesMode(mode: LesMode): void;
  setWallMode(mode: WallMode): void;
  setSmagorinskyCs(cs: number): void;
  setSmagorinskyEnabled(enabled: boolean): void;
  setMrtEnabled(enabled: boolean): void;
  setParticlesEnabled(enabled: boolean): void;
  setSurfaceCpEnabled(enabled: boolean): void;
  setWakeRake(enabled: boolean, xNorm?: number): void;

  setMask(
    mask: Uint8Array,
    options?: {
      readonly stats?: MaskStats;
      readonly resetSettling?: boolean;
      readonly ibb?: Uint8Array;
    },
  ): void;
  clearMask(): void;
  loadCylinder(diameterCells?: number, placement?: { readonly cx?: number; readonly cy?: number }): void;
  loadPlate(angleDeg?: number, placement?: { readonly cx?: number; readonly cy?: number }): void;
  loadAirfoil(
    nacaCode?: string,
    angleDeg?: number,
    placement?: { readonly cx?: number; readonly cy?: number },
  ): void;
  paintAt(clientX: number, clientY: number, erase?: boolean): boolean;

  flush(): void;
  perturbWake(): void;
  probeAt(clientX: number, clientY: number): FlowProbe | null;

  pinBaselineA(): BaselineA | null;
  clearBaselineA(): void;
  hasBaselineA(): boolean;
  setVideoActive(active: boolean): void;
  uploadVideoFrame(source: TexImageSource): void;

  getSnapshot(): EngineSnapshot;
  enableForceTrace(enabled: boolean): void;
  exportForceTrace(): ForceTrace;
  capturePngBlob(): Promise<Blob | null>;
}
