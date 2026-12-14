import type { ForceTrace, LesMode } from '../types/simulation';
import type {
  CadMeshData,
  CadTransform3D,
  Engine3DSnapshot,
  GridSize3D,
  GroundMode3D,
  RefAreaMode3D,
  VisFields3D,
  VisOverlay3D,
  WallMode3D,
} from '../types/simulation3d';

export interface WebGpu3DCapabilities {
  readonly supported: boolean;
  readonly adapterName: string;
  readonly f16Supported: boolean;
  readonly maxStorageBufferMB: number;
  readonly maxBufferMB: number;
  readonly reason: string;
}

export interface ISolver3DBackend {
  setGrid(grid: GridSize3D): void;
  setCad(mesh: CadMeshData, transform: CadTransform3D): void;
  setTransform(transform: CadTransform3D): void;
  setGroundMode(mode: GroundMode3D): void;
  setRefAreaMode(mode: RefAreaMode3D): void;
  setWallMode(mode: WallMode3D): void;
  setInletSpeed(speed: number): void;
  setTau0(tau: number): void;
  setLesMode(mode: LesMode): void;
  setSmagorinskyCs(cs: number): void;
  setTurbulenceIntensity(intensity: number): void;
  setVisOverlays(overlays: VisOverlay3D): void;
  setPaused(paused: boolean): void;
  perturbWake(): void;
  flush(): void;
  start(): void;
  destroy(): void;
  getSnapshot(): Engine3DSnapshot;
  getVisFields(): VisFields3D;
  enableForceTrace(enabled: boolean): void;
  exportForceTrace(): ForceTrace;
}

export interface CloudCfdJobConfig {
  readonly grid: GridSize3D;
  readonly inletSpeed: number;
  readonly tau0: number;
  readonly groundMode: GroundMode3D;
  readonly lesMode: LesMode;
}

export interface CloudCfdJobStatus {
  readonly jobId: string;
  readonly state: 'queued' | 'meshing' | 'solving' | 'completed' | 'failed';
  readonly progressPct: number;
  readonly message: string;
}

/**
 * Clean seam for future cluster-scale CFD offload (30M+ cell GPU nodes) without modifying UI or Three.js visualization.
 */
export interface IRemoteCloudCfdBackend {
  submitJob(mesh: CadMeshData, config: CloudCfdJobConfig): Promise<{ readonly jobId: string }>;
  pollProgress(jobId: string): Promise<CloudCfdJobStatus>;
  fetchResultFields(jobId: string): Promise<VisFields3D>;
}

export class RemoteCloudCfdBackend implements IRemoteCloudCfdBackend {
  async submitJob(
    mesh: CadMeshData,
    config: CloudCfdJobConfig,
  ): Promise<{ readonly jobId: string }> {
    void mesh;
    void config;
    throw new Error(
      'RemoteCloudCfdBackend is not configured: attach an authenticated Aervexel Cloud Worker endpoint to offload high-Re runs.',
    );
  }

  async pollProgress(jobId: string): Promise<CloudCfdJobStatus> {
    return {
      jobId,
      state: 'failed',
      progressPct: 0,
      message: 'Local WebGPU compute mode active; no remote cluster endpoint configured.',
    };
  }

  async fetchResultFields(jobId: string): Promise<VisFields3D> {
    void jobId;
    throw new Error('RemoteCloudCfdBackend endpoint unavailable.');
  }
}
