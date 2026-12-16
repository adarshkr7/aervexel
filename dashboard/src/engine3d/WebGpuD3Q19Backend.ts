import { evaluateTelemetryState, type SettledForceSample } from '../engine/telemetryState';
import { analyzeSpectrum } from '../engine/SpectralAnalyzer';
import { type ForceTrace, type ForceTraceSample, type LesMode, type LiveForcePoint } from '../types/simulation';
import {
  PHYSICS_3D,
  TELEMETRY_3D,
  type CadMeshData,
  type CadMetrics3D,
  type CadTransform3D,
  type CutPlaneData,
  type Engine3DSnapshot,
  type GridSize3D,
  type GroundMode3D,
  type RefAreaMode3D,
  type TelemetryPoint3D,
  type VisFields3D,
  type VisOverlay3D,
  type WallMode3D,
} from '../types/simulation3d';
import { transformCadToTunnel, type TransformedCadData } from './cadMetrics';
import { createBuiltInCadMesh } from './cadPresets';
import {
  D3Q19_INIT_WGSL,
  D3Q19_STEP_EVEN_WGSL,
  D3Q19_STEP_ODD_WGSL,
  EXTRACT_Q_WAKE_WGSL,
  EXTRACT_SLICE_3D_WGSL,
  FORCE_REDUCE_3D_WGSL,
  SAMPLE_VERTEX_CP_WGSL,
  STREAMLINES_3D_WGSL,
} from './shaders/d3q19.wgsl';
import type { ISolver3DBackend, WebGpu3DCapabilities } from './Solver3DBackend';
import { voxelizeCadToTunnel } from './voxelizer3d';

const SUBSTEP_LADDER_3D = [4, 6, 8, 10, 12] as const;
const MAX_Q_WAKE_POINTS = 6144;

interface Force3DSubmitMeta {
  readonly inletSpeed: number;
  readonly refAreaPx: number;
  readonly charLengthPx: number;
  readonly solidVoxelCount: number;
}

interface Force3DStagingSlot {
  readonly buffer: GPUBuffer;
  state: 'free' | 'mapping' | 'ready';
  gen: number;
  seq: number;
  meta: Force3DSubmitMeta | null;
  /** Total solver steps when the readback was enqueued (CSV/report domain). */
  steps: number;
  /** Settle-clock steps when the readback was enqueued (telemetry domain). */
  settleSteps: number;
  fx: number;
  fy: number;
  fz: number;
  mx: number;
  my: number;
  mz: number;
  nuTurbMax: number;
}

interface Grid3DGpuResources {
  readonly cellCount: number;
  readonly fPop0: GPUBuffer;
  readonly fPop1: GPUBuffer;
  readonly macroBuf: GPUBuffer;
  readonly flagsBuf: GPUBuffer;
  readonly ibbBuf: GPUBuffer;
  readonly forceBuf: GPUBuffer;
  readonly partialBuf: GPUBuffer;
  readonly reduceFinalBuf: GPUBuffer;
  readonly stepParams: GPUBuffer;
  readonly reduceParams0: GPUBuffer;
  readonly reduceParams1: GPUBuffer;
  readonly stepBg: GPUBindGroup;
  readonly initBg: GPUBindGroup;
  readonly reduceBg0: GPUBindGroup;
  readonly reduceBg1: GPUBindGroup;
  readonly forceRing: readonly Force3DStagingSlot[];
  readonly sliceParamsXY: GPUBuffer;
  readonly sliceParamsXZ: GPUBuffer;
  readonly sliceParamsYZ: GPUBuffer;
  readonly sliceOutXY: GPUBuffer;
  readonly sliceOutXZ: GPUBuffer;
  readonly sliceOutYZ: GPUBuffer;
  readonly sliceStagingXY: GPUBuffer;
  readonly sliceStagingXZ: GPUBuffer;
  readonly sliceStagingYZ: GPUBuffer;
  readonly sliceBgXY: GPUBindGroup;
  readonly sliceBgXZ: GPUBindGroup;
  readonly sliceBgYZ: GPUBindGroup;
  readonly qParams: GPUBuffer;
  readonly qOutBuf: GPUBuffer;
  readonly qStaging: GPUBuffer;
  readonly qBg: GPUBindGroup;
  readonly streamParams: GPUBuffer;
  readonly streamBuf: GPUBuffer;
  readonly streamStaging: GPUBuffer;
  readonly streamBg: GPUBindGroup;
}

interface MeshCpGpuResources {
  readonly vertexCount: number;
  readonly posNrmBuf: GPUBuffer;
  readonly cpOutBuf: GPUBuffer;
  readonly cpStaging: GPUBuffer;
  readonly cpParams: GPUBuffer;
  readonly cpBg: GPUBindGroup;
}

function capsFromAdapter(adapter: GPUAdapter): WebGpu3DCapabilities {
  const maxStorage = adapter.limits?.maxStorageBufferBindingSize ?? 134_217_728;
  const maxBuf = adapter.limits?.maxBufferSize ?? 268_435_456;
  const f16Supported = adapter.features?.has('shader-f16') ?? false;
  const info = adapter.info;
  const adapterName = info?.description || info?.architecture || info?.vendor || 'WebGPU GPU';
  return {
    supported: true,
    adapterName,
    f16Supported,
    maxStorageBufferMB: Math.round(maxStorage / (1024 * 1024)),
    maxBufferMB: Math.round(maxBuf / (1024 * 1024)),
    reason: 'WebGPU 3D Compute Ready',
  };
}

export async function probeWebGpu3D(): Promise<WebGpu3DCapabilities> {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    return {
      supported: false,
      adapterName: 'Unavailable',
      f16Supported: false,
      maxStorageBufferMB: 0,
      maxBufferMB: 0,
      reason: 'navigator.gpu missing — WebGPU requires Chrome/Edge 113+.',
    };
  }
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      return {
        supported: false,
        adapterName: 'No GPU Adapter',
        f16Supported: false,
        maxStorageBufferMB: 0,
        maxBufferMB: 0,
        reason: 'navigator.gpu.requestAdapter() returned null.',
      };
    }
    return capsFromAdapter(adapter);
  } catch (err) {
    return {
      supported: false,
      adapterName: 'Error',
      f16Supported: false,
      maxStorageBufferMB: 0,
      maxBufferMB: 0,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export class WebGpuD3Q19Backend implements ISolver3DBackend {
  private readonly device: GPUDevice;
  private readonly caps: WebGpu3DCapabilities;
  private readonly initPipeline: GPUComputePipeline;
  private readonly evenPipeline: GPUComputePipeline;
  private readonly oddPipeline: GPUComputePipeline;
  private readonly reducePipeline: GPUComputePipeline;
  private readonly slicePipeline: GPUComputePipeline;
  private readonly cpPipeline: GPUComputePipeline;
  private readonly qPipeline: GPUComputePipeline;
  private readonly streamPipeline: GPUComputePipeline;

  private grid: GridSize3D;
  private res: Grid3DGpuResources;
  private cpRes: MeshCpGpuResources | null = null;
  private mesh: CadMeshData;
  private transform: CadTransform3D;
  private transformed: TransformedCadData;
  private metrics: CadMetrics3D;

  private groundMode: GroundMode3D = 'free-air';
  private refAreaMode: RefAreaMode3D = 'frontal';
  private wallMode: WallMode3D = 'halfway-bb';
  private inletSpeed: number = PHYSICS_3D.inletSpeed;
  private tau0: number = PHYSICS_3D.baseTau0;
  private lesMode: LesMode = 'auto';
  private smagorinskyCs: number = PHYSICS_3D.smagorinskyCs;
  private turbulenceIntensity = 0.0;
  private paused = false;
  private substeps: number = 6;
  private readonly fixedSubsteps: number | null;

  private visOverlays: VisOverlay3D = {
    surfaceCp: true,
    sliceXY: true,
    sliceXZ: false,
    sliceYZ: false,
    sliceZNorm: 0.5,
    sliceYNorm: 0.5,
    sliceXNorm: 0.52,
    sliceField: 'speed',
    streamlines: true,
    qWake: false,
    qThreshold: 0.45,
  };

  private visFields: VisFields3D = {
    vertexCp: null,
    sliceXY: null,
    sliceXZ: null,
    sliceYZ: null,
    streamlineVertices: null,
    streamlineCount: PHYSICS_3D.streamlineCount,
    streamlineSegments: PHYSICS_3D.streamlineTrail,
    qWakePoints: null,
    qWakePointCount: 0,
  };

  private steps = 0;
  private settleSteps = 0;
  private frameCounter = 0;
  private resetGeneration = 0;
  private forceSeq = 0;
  private solidTouchesBorder = false;
  private perturbStartStep = 0;
  private perturbSpanSteps = 160;
  private streamlinesNeedReset = true;
  private cadDirty = true;
  private destroyed = false;
  private rafHandle: number | null = null;

  private readonly stepParamsStaging = new Uint32Array(16 * 64);
  private frameTimes: number[] = [];
  private lastTickAt = 0;
  private lastTelemetryAt = 0;
  private lastVisExtractAt = 0;
  private warmupFrames = 0;
  private lowFpsStreak = 0;
  private highFpsStreak = 0;
  private fps = 60;

  private latestForce = {
    fx: 0,
    fy: 0,
    fz: 0,
    mx: 0,
    my: 0,
    mz: 0,
    nuTurbMax: 0,
  };
  private settledHistory: SettledForceSample[] = [];
  private settled3DMoments: { cs: number; cmRoll: number; cmYaw: number; cmPitch: number }[] = [];
  private recentForces3D: TelemetryPoint3D[] = [];
  private compatibleForces: LiveForcePoint[] = [];
  private forceTraceEnabled = false;
  private forceTrace: ForceTraceSample[] = [];

  private mappingSliceXY = false;
  private mappingSliceXZ = false;
  private mappingSliceYZ = false;
  private mappingCp = false;
  private mappingQ = false;
  private mappingStream = false;

  private readonly onTelemetry: (snap: Engine3DSnapshot) => void;
  private readonly onVisUpdate?: (fields: VisFields3D) => void;
  private readonly onDeviceLost?: (reason: string) => void;

  private constructor(params: {
    device: GPUDevice;
    caps: WebGpu3DCapabilities;
    grid: GridSize3D;
    mesh: CadMeshData;
    transform: CadTransform3D;
    fixedSubsteps: number | null;
    onTelemetry: (snap: Engine3DSnapshot) => void;
    onVisUpdate?: (fields: VisFields3D) => void;
    onDeviceLost?: (reason: string) => void;
  }) {
    this.device = params.device;
    this.caps = params.caps;
    this.grid = params.grid;
    this.mesh = params.mesh;
    this.transform = params.transform;
    this.fixedSubsteps = params.fixedSubsteps;
    if (params.fixedSubsteps !== null) {
      this.substeps = Math.max(2, Math.min(12, Math.round(params.fixedSubsteps / 2) * 2));
    }
    this.onTelemetry = params.onTelemetry;
    this.onVisUpdate = params.onVisUpdate;
    this.onDeviceLost = params.onDeviceLost;

    void this.device.lost?.then((info) => {
      if (this.destroyed || info.reason === 'destroyed') return;
      this.destroyed = true;
      if (this.rafHandle !== null) {
        cancelAnimationFrame(this.rafHandle);
        this.rafHandle = null;
      }
      const message = info.message || `WebGPU 3D device lost (${info.reason})`;
      console.warn('[Aervexel 3D WebGPU]', message);
      this.onDeviceLost?.(message);
    });

    const initMod = this.device.createShaderModule({ code: D3Q19_INIT_WGSL, label: 'd3q19Init' });
    const evenMod = this.device.createShaderModule({ code: D3Q19_STEP_EVEN_WGSL, label: 'd3q19Even' });
    const oddMod = this.device.createShaderModule({ code: D3Q19_STEP_ODD_WGSL, label: 'd3q19Odd' });
    const redMod = this.device.createShaderModule({ code: FORCE_REDUCE_3D_WGSL, label: 'd3q19Reduce' });
    const sliceMod = this.device.createShaderModule({ code: EXTRACT_SLICE_3D_WGSL, label: 'd3q19Slice' });
    const cpMod = this.device.createShaderModule({ code: SAMPLE_VERTEX_CP_WGSL, label: 'd3q19Cp' });
    const qMod = this.device.createShaderModule({ code: EXTRACT_Q_WAKE_WGSL, label: 'd3q19Q' });
    const stMod = this.device.createShaderModule({ code: STREAMLINES_3D_WGSL, label: 'd3q19Stream' });

    const stepBgl = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const stepPl = this.device.createPipelineLayout({ bindGroupLayouts: [stepBgl] });

    this.initPipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module: initMod, entryPoint: 'main' },
    });
    this.evenPipeline = this.device.createComputePipeline({
      layout: stepPl,
      compute: { module: evenMod, entryPoint: 'main' },
    });
    this.oddPipeline = this.device.createComputePipeline({
      layout: stepPl,
      compute: { module: oddMod, entryPoint: 'main' },
    });
    this.reducePipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module: redMod, entryPoint: 'main' },
    });
    this.slicePipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module: sliceMod, entryPoint: 'main' },
    });
    this.cpPipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module: cpMod, entryPoint: 'main' },
    });
    this.qPipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module: qMod, entryPoint: 'main' },
    });
    this.streamPipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module: stMod, entryPoint: 'main' },
    });

    this.transformed = transformCadToTunnel(this.mesh, this.transform, this.grid, this.groundMode);
    this.metrics = {
      frontalAreaPx: this.transformed.frontalAreaPx,
      planformAreaPx: this.transformed.planformAreaPx,
      refAreaPx: this.transformed.frontalAreaPx,
      charLengthPx: this.transformed.charLengthPx,
      blockagePct: this.transformed.blockagePct,
      centroid: this.transformed.centroid,
      solidVoxelCount: 0,
      boundaryFluidCount: 0,
      voxelizeMs: 0,
      bboxGridMin: this.transformed.min,
      bboxGridMax: this.transformed.max,
    };

    this.res = this.allocateGridResources(this.grid);
    this.syncCadAndVoxelizer();
  }

  static async create(options: {
    grid: GridSize3D;
    mesh?: CadMeshData;
    transform?: CadTransform3D;
    fixedSubsteps?: number | null;
    onTelemetry: (snap: Engine3DSnapshot) => void;
    onVisUpdate?: (fields: VisFields3D) => void;
    onDeviceLost?: (reason: string) => void;
  }): Promise<WebGpuD3Q19Backend> {
    if (!navigator.gpu) {
      throw new Error('WebGPU is not supported in this browser.');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      throw new Error('Unable to acquire high-performance WebGPU adapter.');
    }

    const requiredLimits: Record<string, number> = {};
    if (adapter.limits?.maxStorageBufferBindingSize) {
      requiredLimits.maxStorageBufferBindingSize = adapter.limits.maxStorageBufferBindingSize;
    }
    if (adapter.limits?.maxBufferSize) {
      requiredLimits.maxBufferSize = adapter.limits.maxBufferSize;
    }
    const requiredFeatures: string[] = [];
    if (adapter.features?.has('shader-f16')) {
      requiredFeatures.push('shader-f16');
    }

    const device = await adapter.requestDevice({
      requiredFeatures,
      requiredLimits,
    });
    device.addEventListener?.('uncapturederror', (ev) => {
      console.error('[Aervexel 3D WebGPU]', ev.error?.message ?? ev);
    });
    const caps = capsFromAdapter(adapter);

    const mesh = options.mesh ?? createBuiltInCadMesh('sphere');
    const transform: CadTransform3D = options.transform ?? {
      pitchDeg: 0,
      yawDeg: 0,
      rollDeg: 0,
      modelScale: 0.34,
      groundClearance: 3,
    };

    return new WebGpuD3Q19Backend({
      device,
      caps,
      grid: options.grid,
      mesh,
      transform,
      fixedSubsteps: options.fixedSubsteps ?? null,
      onTelemetry: options.onTelemetry,
      onVisUpdate: options.onVisUpdate,
      onDeviceLost: options.onDeviceLost,
    });
  }

  private allocateGridResources(grid: GridSize3D): Grid3DGpuResources {
    const dev = this.device;
    const cellCount = grid.nx * grid.ny * grid.nz;
    const f32Bytes = 4;
    const vec4Bytes = cellCount * 16;

    const fPop0 = dev.createBuffer({
      size: cellCount * 10 * f32Bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      label: 'fPop0',
    });
    const fPop1 = dev.createBuffer({
      size: cellCount * 9 * f32Bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      label: 'fPop1',
    });
    const macroBuf = dev.createBuffer({
      size: vec4Bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      label: 'macro3d',
    });
    const flagsBuf = dev.createBuffer({
      size: cellCount * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      label: 'flags3d',
    });
    // Allocate ibbBuf safely up to 5 words * cellCount only if under storage buffer cap, else fallback safely
    const maxBindingBytes = dev.limits?.maxStorageBufferBindingSize ?? 134_217_728;
    const ibbTargetBytes = cellCount * 5 * 4;
    const ibbAllocBytes = ibbTargetBytes <= maxBindingBytes ? ibbTargetBytes : 64;
    const ibbBuf = dev.createBuffer({
      size: ibbAllocBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      label: 'ibb3d',
    });
    const forceBuf = dev.createBuffer({
      size: 2 * vec4Bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      label: 'force3d',
    });

    const partialCount = Math.min(256, Math.ceil(cellCount / 128));
    const partialBuf = dev.createBuffer({
      size: partialCount * 2 * 16,
      usage: GPUBufferUsage.STORAGE,
    });
    const reduceFinalBuf = dev.createBuffer({
      size: 32,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });

    const stepParams = dev.createBuffer({
      size: 16 * 256,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const reduceParams0 = dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const reduceParams1 = dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    dev.queue.writeBuffer(reduceParams0, 0, new Uint32Array([cellCount, 0, cellCount, 0]));
    dev.queue.writeBuffer(reduceParams1, 0, new Uint32Array([cellCount, 1, partialCount, 0]));

    const stepBg = dev.createBindGroup({
      layout: this.evenPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: stepParams, offset: 0, size: 64 } },
        { binding: 1, resource: { buffer: fPop0 } },
        { binding: 2, resource: { buffer: fPop1 } },
        { binding: 3, resource: { buffer: macroBuf } },
        { binding: 4, resource: { buffer: flagsBuf } },
        { binding: 5, resource: { buffer: ibbBuf } },
        { binding: 6, resource: { buffer: forceBuf } },
      ],
    });
    const initBg = dev.createBindGroup({
      layout: this.initPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: stepParams, offset: 0, size: 64 } },
        { binding: 1, resource: { buffer: fPop0 } },
        { binding: 2, resource: { buffer: fPop1 } },
        { binding: 3, resource: { buffer: macroBuf } },
      ],
    });
    const reduceBg0 = dev.createBindGroup({
      layout: this.reducePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: reduceParams0 } },
        { binding: 1, resource: { buffer: forceBuf } },
        { binding: 2, resource: { buffer: partialBuf } },
      ],
    });
    const reduceBg1 = dev.createBindGroup({
      layout: this.reducePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: reduceParams1 } },
        { binding: 1, resource: { buffer: partialBuf } },
        { binding: 2, resource: { buffer: reduceFinalBuf } },
      ],
    });

    const forceRing: Force3DStagingSlot[] = [0, 1, 2].map(() => ({
      buffer: dev.createBuffer({ size: 32, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
      state: 'free',
      gen: 0,
      seq: 0,
      meta: null,
      steps: 0,
      settleSteps: 0,
      fx: 0,
      fy: 0,
      fz: 0,
      mx: 0,
      my: 0,
      mz: 0,
      nuTurbMax: 0,
    }));

    const mkSlice = (w: number, h: number) => {
      const bytes = Math.max(64, w * h * 4);
      const params = dev.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const out = dev.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const staging = dev.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const bg = dev.createBindGroup({
        layout: this.slicePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: params } },
          { binding: 1, resource: { buffer: macroBuf } },
          { binding: 2, resource: { buffer: flagsBuf } },
          { binding: 3, resource: { buffer: out } },
        ],
      });
      return { params, out, staging, bg };
    };
    const xy = mkSlice(grid.nx, grid.ny);
    const xz = mkSlice(grid.nx, grid.nz);
    const yz = mkSlice(grid.nz, grid.ny);

    const qParams = dev.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const qBytes = 16 + MAX_Q_WAKE_POINTS * 16;
    const qOutBuf = dev.createBuffer({
      size: qBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const qStaging = dev.createBuffer({
      size: qBytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const qBg = dev.createBindGroup({
      layout: this.qPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: qParams } },
        { binding: 1, resource: { buffer: macroBuf } },
        { binding: 2, resource: { buffer: flagsBuf } },
        { binding: 3, resource: { buffer: qOutBuf } },
      ],
    });

    const streamParams = dev.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const streamBytes = PHYSICS_3D.streamlineCount * PHYSICS_3D.streamlineTrail * 16;
    const streamBuf = dev.createBuffer({
      size: streamBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const streamStaging = dev.createBuffer({
      size: streamBytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const streamBg = dev.createBindGroup({
      layout: this.streamPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: streamParams } },
        { binding: 1, resource: { buffer: macroBuf } },
        { binding: 2, resource: { buffer: flagsBuf } },
        { binding: 3, resource: { buffer: streamBuf } },
      ],
    });

    return {
      cellCount,
      fPop0,
      fPop1,
      macroBuf,
      flagsBuf,
      ibbBuf,
      forceBuf,
      partialBuf,
      reduceFinalBuf,
      stepParams,
      reduceParams0,
      reduceParams1,
      stepBg,
      initBg,
      reduceBg0,
      reduceBg1,
      forceRing,
      sliceParamsXY: xy.params,
      sliceParamsXZ: xz.params,
      sliceParamsYZ: yz.params,
      sliceOutXY: xy.out,
      sliceOutXZ: xz.out,
      sliceOutYZ: yz.out,
      sliceStagingXY: xy.staging,
      sliceStagingXZ: xz.staging,
      sliceStagingYZ: yz.staging,
      sliceBgXY: xy.bg,
      sliceBgXZ: xz.bg,
      sliceBgYZ: yz.bg,
      qParams,
      qOutBuf,
      qStaging,
      qBg,
      streamParams,
      streamBuf,
      streamStaging,
      streamBg,
    };
  }

  private destroyGridResources(r: Grid3DGpuResources): void {
    r.fPop0.destroy();
    r.fPop1.destroy();
    r.macroBuf.destroy();
    r.flagsBuf.destroy();
    r.ibbBuf.destroy();
    r.forceBuf.destroy();
    r.partialBuf.destroy();
    r.reduceFinalBuf.destroy();
    r.stepParams.destroy();
    r.reduceParams0.destroy();
    r.reduceParams1.destroy();
    for (const s of r.forceRing) s.buffer.destroy();
    r.sliceParamsXY.destroy();
    r.sliceParamsXZ.destroy();
    r.sliceParamsYZ.destroy();
    r.sliceOutXY.destroy();
    r.sliceOutXZ.destroy();
    r.sliceOutYZ.destroy();
    r.sliceStagingXY.destroy();
    r.sliceStagingXZ.destroy();
    r.sliceStagingYZ.destroy();
    r.qParams.destroy();
    r.qOutBuf.destroy();
    r.qStaging.destroy();
    r.streamParams.destroy();
    r.streamBuf.destroy();
    r.streamStaging.destroy();
  }

  private destroyCpResources(): void {
    if (!this.cpRes) return;
    this.cpRes.posNrmBuf.destroy();
    this.cpRes.cpOutBuf.destroy();
    this.cpRes.cpStaging.destroy();
    this.cpRes.cpParams.destroy();
    this.cpRes = null;
  }

  private ibbAllocated = false;

  private syncCadAndVoxelizer(): void {
    this.transformed = transformCadToTunnel(this.mesh, this.transform, this.grid, this.groundMode);
    const computeIbb =
      this.wallMode === 'curved-ibb' &&
      this.res.cellCount * 5 * 4 <= (this.device.limits?.maxStorageBufferBindingSize ?? 134_217_728);
    this.ibbAllocated = computeIbb;
    const vox = voxelizeCadToTunnel(
      this.transformed.positions,
      this.mesh.indices,
      this.mesh.triangleCount,
      this.transformed.min,
      this.transformed.max,
      this.grid,
      this.groundMode,
      computeIbb,
    );

    const refAreaPx =
      this.refAreaMode === 'planform' ? this.transformed.planformAreaPx : this.transformed.frontalAreaPx;
    this.metrics = {
      frontalAreaPx: this.transformed.frontalAreaPx,
      planformAreaPx: this.transformed.planformAreaPx,
      refAreaPx,
      charLengthPx: this.transformed.charLengthPx,
      blockagePct: this.transformed.blockagePct,
      centroid: this.transformed.centroid,
      solidVoxelCount: vox.solidCount,
      boundaryFluidCount: vox.boundaryFluidCount,
      voxelizeMs: vox.voxelizeMs,
      bboxGridMin: this.transformed.min,
      bboxGridMax: this.transformed.max,
    };

    this.solidTouchesBorder = vox.touchesBorder;
    this.device.queue.writeBuffer(this.res.flagsBuf, 0, vox.flags);
    if (computeIbb) {
      this.device.queue.writeBuffer(this.res.ibbBuf, 0, vox.ibbPacked);
    }

    // Upload transformed mesh vertexPos + vertexNormal to GPU for Surface C_p sampling
    const vCount = this.mesh.vertexCount;
    if (!this.cpRes || this.cpRes.vertexCount !== vCount) {
      this.destroyCpResources();
      const posNrmBuf = this.device.createBuffer({
        size: Math.max(64, vCount * 2 * 16),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const cpOutBuf = this.device.createBuffer({
        size: Math.max(64, vCount * 4),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      });
      const cpStaging = this.device.createBuffer({
        size: Math.max(64, vCount * 4),
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
      const cpParams = this.device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const cpBg = this.device.createBindGroup({
        layout: this.cpPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: cpParams } },
          { binding: 1, resource: { buffer: posNrmBuf } },
          { binding: 2, resource: { buffer: this.res.macroBuf } },
          { binding: 3, resource: { buffer: this.res.flagsBuf } },
          { binding: 4, resource: { buffer: cpOutBuf } },
        ],
      });
      this.cpRes = { vertexCount: vCount, posNrmBuf, cpOutBuf, cpStaging, cpParams, cpBg };
    }

    const interleaved = new Float32Array(vCount * 8);
    for (let v = 0; v < vCount; v += 1) {
      interleaved[v * 8 + 0] = this.transformed.positions[v * 3 + 0];
      interleaved[v * 8 + 1] = this.transformed.positions[v * 3 + 1];
      interleaved[v * 8 + 2] = this.transformed.positions[v * 3 + 2];
      interleaved[v * 8 + 4] = this.transformed.normals[v * 3 + 0];
      interleaved[v * 8 + 5] = this.transformed.normals[v * 3 + 1];
      interleaved[v * 8 + 6] = this.transformed.normals[v * 3 + 2];
    }
    this.device.queue.writeBuffer(this.cpRes.posNrmBuf, 0, interleaved);

    this.cadDirty = false;
    this.streamlinesNeedReset = true;
    this.flush();
  }

  private resetSettling(): void {
    this.settleSteps = 0;
    this.resetGeneration += 1;
    if (this.res) {
      for (const s of this.res.forceRing) {
        if (s.state === 'ready') {
          s.state = 'free';
          s.meta = null;
        }
      }
    }
    this.settledHistory = [];
    this.settled3DMoments = [];
    this.recentForces3D = [];
    this.compatibleForces = [];
    this.forceTrace = [];
    this.latestForce = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0, nuTurbMax: 0 };
    this.armPerturbation();
  }

  private armPerturbation(): void {
    if (this.inletSpeed <= 1e-6) {
      this.perturbSpanSteps = 0;
      return;
    }
    const chord = Math.max(this.metrics.charLengthPx, 10);
    const span = Math.max(80, Math.min(300, Math.round((1.0 * chord) / Math.max(this.inletSpeed, 0.03))));
    this.perturbStartStep = this.steps;
    this.perturbSpanSteps = span;
  }

  setGrid(grid: GridSize3D): void {
    if (grid.nx === this.grid.nx && grid.ny === this.grid.ny && grid.nz === this.grid.nz) return;
    const prevRes = this.res;
    const nextRes = this.allocateGridResources(grid);
    this.grid = grid;
    this.res = nextRes;
    this.destroyCpResources();
    this.destroyGridResources(prevRes);
    this.cadDirty = true;
    this.syncCadAndVoxelizer();
  }

  setCad(mesh: CadMeshData, transform: CadTransform3D): void {
    this.mesh = mesh;
    this.transform = transform;
    this.cadDirty = true;
    this.resetGeneration += 1;
    this.visFields = { ...this.visFields, vertexCp: null };
    this.onVisUpdate?.(this.visFields);
  }

  setTransform(transform: CadTransform3D): void {
    this.transform = transform;
    this.cadDirty = true;
  }

  setGroundMode(mode: GroundMode3D): void {
    if (this.groundMode === mode) return;
    this.groundMode = mode;
    this.cadDirty = true;
  }

  setRefAreaMode(mode: RefAreaMode3D): void {
    if (this.refAreaMode === mode) return;
    this.refAreaMode = mode;
    this.metrics = {
      ...this.metrics,
      refAreaPx: mode === 'planform' ? this.metrics.planformAreaPx : this.metrics.frontalAreaPx,
    };
    this.resetSettling();
  }

  setWallMode(mode: WallMode3D): void {
    if (this.wallMode === mode) return;
    this.wallMode = mode;
    this.cadDirty = true;
  }

  setInletSpeed(speed: number): void {
    this.inletSpeed = Math.max(0, Math.min(0.24, speed));
    this.resetSettling();
  }

  setTau0(tau: number): void {
    this.tau0 = Math.max(PHYSICS_3D.tauFloor, Math.min(0.95, tau));
    this.resetSettling();
  }

  setLesMode(mode: LesMode): void {
    this.lesMode = mode;
    this.resetSettling();
  }

  setSmagorinskyCs(cs: number): void {
    const clamped = Math.max(0.06, Math.min(0.24, cs));
    if (Math.abs(clamped - this.smagorinskyCs) < 1e-6) return;
    this.smagorinskyCs = clamped;
    this.resetSettling();
  }

  setTurbulenceIntensity(intensity: number): void {
    const clamped = Math.max(0, Math.min(0.15, intensity));
    if (Math.abs(clamped - this.turbulenceIntensity) < 1e-6) return;
    this.turbulenceIntensity = clamped;
    this.resetSettling();
  }

  setVisOverlays(overlays: VisOverlay3D): void {
    this.visOverlays = overlays;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  perturbWake(): void {
    this.armPerturbation();
  }

  flush(): void {
    this.steps = 0;
    this.streamlinesNeedReset = true;
    this.resetSettling();
    this.writeUniformStep(0, false);
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(this.initPipeline);
    pass.setBindGroup(0, this.res.initBg);
    pass.dispatchWorkgroups(
      Math.ceil(this.grid.nx / 8),
      Math.ceil(this.grid.ny / 4),
      Math.ceil(this.grid.nz / 2),
    );
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  private effectiveReynolds(): number {
    const nu0 = (Math.max(this.tau0, PHYSICS_3D.tauFloor) - 0.5) / 3;
    return (this.inletSpeed * Math.max(this.metrics.charLengthPx, 1)) / Math.max(nu0, 1e-6);
  }

  private effectiveLes(): boolean {
    if (this.lesMode === 'on') return true;
    if (this.lesMode === 'off') return false;
    return this.effectiveReynolds() >= 200;
  }

  private writeUniformStep(slotIdx: number, computeForce: boolean): void {
    const baseU32 = slotIdx * 64;
    const f32View = new Float32Array(this.stepParamsStaging.buffer);
    const stepNum = this.steps + slotIdx;
    const progress = Math.min(1, stepNum / 600);
    const uRamped =
      this.inletSpeed <= 1e-6 ? 0 : this.inletSpeed * 0.5 * (1 - Math.cos(Math.PI * progress));
    const pRel = stepNum - this.perturbStartStep;
    const perturb =
      pRel >= 0 && pRel < this.perturbSpanSteps && this.inletSpeed > 1e-6
        ? 0.02 * this.inletSpeed * Math.sin((Math.PI * pRel) / Math.max(this.perturbSpanSteps, 1))
        : 0;

    const flags =
      (this.effectiveLes() ? 1 : 0) |
      (this.wallMode === 'curved-ibb' && this.ibbAllocated ? 2 : 0) |
      (computeForce ? 4 : 0) |
      (this.groundMode === 'moving-ground' ? 8 : 0);

    this.stepParamsStaging[baseU32 + 0] = this.grid.nx;
    this.stepParamsStaging[baseU32 + 1] = this.grid.ny;
    this.stepParamsStaging[baseU32 + 2] = this.grid.nz;
    this.stepParamsStaging[baseU32 + 3] = this.res.cellCount;
    this.stepParamsStaging[baseU32 + 4] = flags;
    this.stepParamsStaging[baseU32 + 5] = stepNum;
    this.stepParamsStaging[baseU32 + 6] = 0;
    this.stepParamsStaging[baseU32 + 7] = 0;
    f32View[baseU32 + 8] = uRamped;
    f32View[baseU32 + 9] = this.tau0;
    f32View[baseU32 + 10] = this.smagorinskyCs;
    f32View[baseU32 + 11] = this.turbulenceIntensity;
    f32View[baseU32 + 12] = this.metrics.centroid[0];
    f32View[baseU32 + 13] = this.metrics.centroid[1];
    f32View[baseU32 + 14] = this.metrics.centroid[2];
    f32View[baseU32 + 15] = perturb;

    if (slotIdx === 0) {
      this.device.queue.writeBuffer(
        this.res.stepParams,
        0,
        new Uint32Array(this.stepParamsStaging.buffer, 0, 64),
      );
    }
  }

  start(): void {
    if (this.rafHandle !== null) return;
    this.lastTickAt = performance.now();
    this.rafHandle = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafHandle !== null) {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    this.destroyGridResources(this.res);
    this.destroyCpResources();
    this.device.destroy();
  }

  private readonly frame = (now: number): void => {
    if (this.destroyed) return;
    const dt = now - this.lastTickAt;
    this.lastTickAt = now;
    if (dt > 0 && dt < 120) {
      this.frameTimes.push(dt);
      if (this.frameTimes.length > 24) this.frameTimes.shift();
    }
    const mean =
      this.frameTimes.length > 0
        ? this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length
        : 16.67;
    this.fps = mean > 0 ? 1000 / mean : 60;
    if (!this.paused) this.governSubsteps(mean);

    if (this.cadDirty) {
      this.syncCadAndVoxelizer();
    }

    let pendingForce: Force3DStagingSlot | null = null;
    let copyXY = false;
    let copyXZ = false;
    let copyYZ = false;
    let copyCp = false;
    let copyQ = false;
    let copyStream = false;

    const enc = this.device.createCommandEncoder();
    const { nx, ny, nz } = this.grid;
    const wgX = Math.ceil(nx / 8);
    const wgY = Math.ceil(ny / 4);
    const wgZ = Math.ceil(nz / 2);

    if (!this.paused) {
      // Strictly dispatch EVEN number of substeps so parity resets cleanly after (EVEN, ODD) pairs
      const pairs = Math.max(1, Math.min(6, Math.round(this.substeps / 2)));
      const activeSubsteps = pairs * 2;
      const doForce =
        this.frameCounter % PHYSICS_3D.forceIntervalFrames === 0 &&
        this.metrics.solidVoxelCount > 0;

      for (let s = 0; s < activeSubsteps; s += 1) {
        const isForceStep = doForce && s === activeSubsteps - 1;
        this.writeUniformStep(s, isForceStep);
      }
      this.device.queue.writeBuffer(
        this.res.stepParams,
        0,
        new Uint32Array(this.stepParamsStaging.buffer, 0, activeSubsteps * 64),
      );

      for (let s = 0; s < activeSubsteps; s += 1) {
        const pass = enc.beginComputePass();
        pass.setPipeline(s % 2 === 0 ? this.evenPipeline : this.oddPipeline);
        pass.setBindGroup(0, this.res.stepBg, [s * 256]);
        pass.dispatchWorkgroups(wgX, wgY, wgZ);
        pass.end();
      }

      if (doForce) {
        const freeSlot = this.res.forceRing.find((slot) => slot.state === 'free');
        if (freeSlot) {
          const partialCount = Math.min(256, Math.ceil(this.res.cellCount / 128));
          const redPass = enc.beginComputePass();
          redPass.setPipeline(this.reducePipeline);
          redPass.setBindGroup(0, this.res.reduceBg0);
          redPass.dispatchWorkgroups(partialCount, 1, 1);
          redPass.setBindGroup(0, this.res.reduceBg1);
          redPass.dispatchWorkgroups(1, 1, 1);
          redPass.end();

          enc.copyBufferToBuffer(this.res.reduceFinalBuf, 0, freeSlot.buffer, 0, 32);
          freeSlot.state = 'mapping';
          freeSlot.gen = this.resetGeneration;
          freeSlot.seq = ++this.forceSeq;
          freeSlot.steps = this.steps + activeSubsteps;
          freeSlot.settleSteps = this.settleSteps + activeSubsteps;
          freeSlot.meta = {
            inletSpeed: this.inletSpeed,
            refAreaPx: Math.max(this.metrics.refAreaPx, 1),
            charLengthPx: Math.max(this.metrics.charLengthPx, 1),
            solidVoxelCount: this.metrics.solidVoxelCount,
          };
          pendingForce = freeSlot;
        }
      }

      // Advect 3D GPU streamlines every simulation frame if enabled
      if (this.visOverlays.streamlines) {
        const stU32 = new Uint32Array(16);
        const stF32 = new Float32Array(stU32.buffer);
        stU32[0] = nx;
        stU32[1] = ny;
        stU32[2] = nz;
        stU32[3] = PHYSICS_3D.streamlineCount;
        stU32[4] = PHYSICS_3D.streamlineTrail;
        stU32[5] = this.streamlinesNeedReset ? 1 : 0;
        stU32[6] = this.steps > 350 ? 1 : 0;
        stF32[8] = this.inletSpeed;
        stF32[9] = this.metrics.centroid[1];
        stF32[10] = this.metrics.centroid[2];
        stF32[11] = Math.max(ny * 0.34, (this.metrics.bboxGridMax[1] - this.metrics.bboxGridMin[1]) * 1.25);
        stF32[12] = Math.max(nz * 0.36, (this.metrics.bboxGridMax[2] - this.metrics.bboxGridMin[2]) * 1.1);
        stF32[13] = 1.65 / Math.max(this.inletSpeed, 0.04);
        this.device.queue.writeBuffer(this.res.streamParams, 0, stU32);
        this.streamlinesNeedReset = false;

        const stPass = enc.beginComputePass();
        stPass.setPipeline(this.streamPipeline);
        stPass.setBindGroup(0, this.res.streamBg);
        stPass.dispatchWorkgroups(Math.ceil(PHYSICS_3D.streamlineCount / 64), 1, 1);
        stPass.end();
      }

      this.steps += activeSubsteps;
      this.settleSteps += activeSubsteps;
      this.frameCounter += 1;
    }

    // Periodic lightweight async GPU vis readbacks (slices, vertex Cp, Q-criterion, streamline trails)
    if (now - this.lastVisExtractAt >= 90) {
      this.lastVisExtractAt = now;
      const fieldCode =
        this.visOverlays.sliceField === 'vorticity'
          ? 1
          : this.visOverlays.sliceField === 'cp'
            ? 2
            : 0;

      const encodeSlice = (
        axis: 0 | 1 | 2,
        norm: number,
        outW: number,
        outH: number,
        paramsBuf: GPUBuffer,
        outBuf: GPUBuffer,
        stagingBuf: GPUBuffer,
        bg: GPUBindGroup,
      ) => {
        const idxMax = axis === 0 ? nz - 1 : axis === 1 ? ny - 1 : nx - 1;
        const sliceIdx = Math.max(1, Math.min(idxMax - 1, Math.round(norm * idxMax)));
        const u32 = new Uint32Array(12);
        const f32 = new Float32Array(u32.buffer);
        u32[0] = nx;
        u32[1] = ny;
        u32[2] = nz;
        u32[3] = axis;
        u32[4] = sliceIdx;
        u32[5] = fieldCode;
        u32[6] = outW;
        u32[7] = outH;
        f32[8] = this.inletSpeed;
        this.device.queue.writeBuffer(paramsBuf, 0, u32);
        const p = enc.beginComputePass();
        p.setPipeline(this.slicePipeline);
        p.setBindGroup(0, bg);
        p.dispatchWorkgroups(Math.ceil(outW / 8), Math.ceil(outH / 8), 1);
        p.end();
        enc.copyBufferToBuffer(outBuf, 0, stagingBuf, 0, outW * outH * 4);
      };

      if (this.visOverlays.sliceXY && !this.mappingSliceXY) {
        encodeSlice(
          0,
          this.visOverlays.sliceZNorm,
          nx,
          ny,
          this.res.sliceParamsXY,
          this.res.sliceOutXY,
          this.res.sliceStagingXY,
          this.res.sliceBgXY,
        );
        this.mappingSliceXY = true;
        copyXY = true;
      }
      if (this.visOverlays.sliceXZ && !this.mappingSliceXZ) {
        encodeSlice(
          1,
          this.visOverlays.sliceYNorm,
          nx,
          nz,
          this.res.sliceParamsXZ,
          this.res.sliceOutXZ,
          this.res.sliceStagingXZ,
          this.res.sliceBgXZ,
        );
        this.mappingSliceXZ = true;
        copyXZ = true;
      }
      if (this.visOverlays.sliceYZ && !this.mappingSliceYZ) {
        encodeSlice(
          2,
          this.visOverlays.sliceXNorm,
          nz,
          ny,
          this.res.sliceParamsYZ,
          this.res.sliceOutYZ,
          this.res.sliceStagingYZ,
          this.res.sliceBgYZ,
        );
        this.mappingSliceYZ = true;
        copyYZ = true;
      }

      if (this.visOverlays.surfaceCp && this.cpRes && !this.mappingCp) {
        const u32 = new Uint32Array(8);
        const f32 = new Float32Array(u32.buffer);
        u32[0] = nx;
        u32[1] = ny;
        u32[2] = nz;
        u32[3] = this.cpRes.vertexCount;
        f32[4] = this.inletSpeed;
        f32[5] = 1.35;
        this.device.queue.writeBuffer(this.cpRes.cpParams, 0, u32);
        const p = enc.beginComputePass();
        p.setPipeline(this.cpPipeline);
        p.setBindGroup(0, this.cpRes.cpBg);
        p.dispatchWorkgroups(Math.ceil(this.cpRes.vertexCount / 64), 1, 1);
        p.end();
        enc.copyBufferToBuffer(this.cpRes.cpOutBuf, 0, this.cpRes.cpStaging, 0, this.cpRes.vertexCount * 4);
        this.mappingCp = true;
        copyCp = true;
      }

      if (this.visOverlays.qWake && !this.mappingQ) {
        const u32 = new Uint32Array(8);
        const f32 = new Float32Array(u32.buffer);
        u32[0] = nx;
        u32[1] = ny;
        u32[2] = nz;
        u32[3] = MAX_Q_WAKE_POINTS;
        f32[4] = this.inletSpeed;
        f32[5] = this.metrics.charLengthPx;
        f32[6] = this.visOverlays.qThreshold;
        this.device.queue.writeBuffer(this.res.qParams, 0, u32);
        this.device.queue.writeBuffer(this.res.qOutBuf, 0, new Uint32Array([0, 0, 0, 0]));
        const p = enc.beginComputePass();
        p.setPipeline(this.qPipeline);
        p.setBindGroup(0, this.res.qBg);
        p.dispatchWorkgroups(
          Math.ceil(nx / 8),
          Math.ceil(ny / 8),
          Math.ceil(nz / 8),
        );
        p.end();
        enc.copyBufferToBuffer(this.res.qOutBuf, 0, this.res.qStaging, 0, 16 + MAX_Q_WAKE_POINTS * 16);
        this.mappingQ = true;
        copyQ = true;
      }

      if (this.visOverlays.streamlines && !this.mappingStream) {
        const streamBytes = PHYSICS_3D.streamlineCount * PHYSICS_3D.streamlineTrail * 16;
        enc.copyBufferToBuffer(this.res.streamBuf, 0, this.res.streamStaging, 0, streamBytes);
        this.mappingStream = true;
        copyStream = true;
      }
    }

    this.device.queue.submit([enc.finish()]);
    const gen = this.resetGeneration;
    const resSnapshot = this.res;

    if (pendingForce) void this.mapForceSlot(pendingForce, pendingForce.gen);
    if (copyXY) void this.mapSlice(this.res.sliceStagingXY, nx, ny, 'sliceXY', resSnapshot, gen, () => { this.mappingSliceXY = false; });
    if (copyXZ) void this.mapSlice(this.res.sliceStagingXZ, nx, nz, 'sliceXZ', resSnapshot, gen, () => { this.mappingSliceXZ = false; });
    if (copyYZ) void this.mapSlice(this.res.sliceStagingYZ, nz, ny, 'sliceYZ', resSnapshot, gen, () => { this.mappingSliceYZ = false; });
    if (copyCp && this.cpRes) void this.mapVertexCp(this.cpRes, gen);
    if (copyQ) void this.mapQWake(resSnapshot, gen);
    if (copyStream) void this.mapStreamlines(resSnapshot, gen);

    this.pollReadyForces();
    if (now - this.lastTelemetryAt >= 110) {
      this.lastTelemetryAt = now;
      this.onTelemetry(this.getSnapshot());
    }
    this.rafHandle = requestAnimationFrame(this.frame);
  };

  private governSubsteps(meanMs: number): void {
    this.warmupFrames += 1;
    if (this.warmupFrames < 30 || this.fixedSubsteps !== null) return;
    const idx = SUBSTEP_LADDER_3D.indexOf(this.substeps as (typeof SUBSTEP_LADDER_3D)[number]);
    if (idx === -1) return;
    if (meanMs > 30.0) {
      this.lowFpsStreak += 1;
      this.highFpsStreak = 0;
      if (this.lowFpsStreak >= 3 && idx > 0) {
        this.substeps = SUBSTEP_LADDER_3D[idx - 1];
        this.frameTimes = [];
        this.lowFpsStreak = 0;
      }
    } else if (meanMs < 11.5 && this.frameTimes.length >= 16) {
      this.highFpsStreak += 1;
      this.lowFpsStreak = 0;
      if (this.highFpsStreak >= 30 && idx < SUBSTEP_LADDER_3D.length - 1) {
        this.substeps = SUBSTEP_LADDER_3D[idx + 1];
        this.frameTimes = [];
        this.highFpsStreak = 0;
      }
    } else {
      this.lowFpsStreak = 0;
      this.highFpsStreak = 0;
    }
  }

  private async mapForceSlot(slot: Force3DStagingSlot, expectedGen: number): Promise<void> {
    try {
      await slot.buffer.mapAsync(GPUMapMode.READ, 0, 32);
      if (this.destroyed || expectedGen !== this.resetGeneration) {
        slot.buffer.unmap();
        slot.meta = null;
        slot.state = 'free';
        return;
      }
      const d = new Float32Array(slot.buffer.getMappedRange(0, 32));
      slot.fx = d[0];
      slot.fy = d[1];
      slot.fz = d[2];
      slot.mx = d[4];
      slot.my = d[5];
      slot.mz = d[6];
      slot.nuTurbMax = d[7];
      slot.buffer.unmap();
      slot.state = 'ready';
    } catch {
      slot.meta = null;
      slot.state = 'free';
    }
  }

  private pollReadyForces(): void {
    const ready: Force3DStagingSlot[] = [];
    for (const slot of this.res.forceRing) {
      if (slot.state === 'ready') {
        slot.state = 'free';
        ready.push(slot);
      }
    }
    if (ready.length === 0) return;
    ready.sort((a, b) => a.seq - b.seq);

    for (const slot of ready) {
      const meta = slot.meta;
      slot.meta = null;
      if (slot.gen !== this.resetGeneration) continue;
      if (meta && meta.solidVoxelCount <= 0) continue;

      this.latestForce = {
        fx: slot.fx,
        fy: slot.fy,
        fz: slot.fz,
        mx: slot.mx,
        my: slot.my,
        mz: slot.mz,
        nuTurbMax: slot.nuTurbMax,
      };
      const u0 = meta ? meta.inletSpeed : this.inletSpeed;
      const aRef = meta ? meta.refAreaPx : Math.max(this.metrics.refAreaPx, 1);
      const lRef = meta ? meta.charLengthPx : Math.max(this.metrics.charLengthPx, 1);
      const q = 0.5 * u0 * u0;
      const hasFlow = u0 > 1e-5;
      const cd = hasFlow ? slot.fx / (q * aRef) : 0;
      const cl = hasFlow ? slot.fy / (q * aRef) : 0;
      const cs = hasFlow ? slot.fz / (q * aRef) : 0;
      const cmRoll = hasFlow ? slot.mx / (q * aRef * lRef) : 0;
      const cmYaw = hasFlow ? slot.my / (q * aRef * lRef) : 0;
      const cmPitch = hasFlow ? -slot.mz / (q * aRef * lRef) : 0;

      const tStar = (slot.settleSteps * u0) / lRef;
      const pt: TelemetryPoint3D = {
        steps: slot.settleSteps,
        convectiveTime: tStar,
        cd,
        cl,
        cs,
        cmPitch,
        cmYaw,
        cmRoll,
      };
      this.recentForces3D.push(pt);
      if (this.recentForces3D.length > 360) this.recentForces3D.shift();

      this.compatibleForces.push({ steps: slot.settleSteps, cd, cl, convectiveTime: tStar });
      if (this.compatibleForces.length > 360) this.compatibleForces.shift();

      if (tStar >= TELEMETRY_3D.convectiveSettleTime) {
        this.settledHistory.push({
          steps: slot.settleSteps,
          fx: slot.fx,
          fy: slot.fy,
          cd,
          cl,
          convectiveTime: tStar,
          atMs: performance.now(),
        });
        this.settled3DMoments.push({ cs, cmRoll, cmYaw, cmPitch });
        while (this.settledHistory.length > 260) {
          this.settledHistory.shift();
          this.settled3DMoments.shift();
        }
      }

      if (this.forceTraceEnabled) {
        this.forceTrace.push({
          steps: slot.steps,
          fx: slot.fx,
          fy: slot.fy,
          cd,
          cl,
        });
        // Trim in chunks: a bare shift() on a 100k array is O(n) per sample.
        if (this.forceTrace.length > 100064) {
          this.forceTrace.splice(0, this.forceTrace.length - 100000);
        }
      }
    }
  }

  private async mapSlice(
    staging: GPUBuffer,
    w: number,
    h: number,
    key: 'sliceXY' | 'sliceXZ' | 'sliceYZ',
    expectedRes: Grid3DGpuResources,
    expectedGen: number,
    release: () => void,
  ): Promise<void> {
    try {
      await staging.mapAsync(GPUMapMode.READ, 0, w * h * 4);
      if (!this.destroyed && this.res === expectedRes && expectedGen === this.resetGeneration) {
        const mapped = new Float32Array(staging.getMappedRange(0, w * h * 4));
        const copy = new Float32Array(mapped);
        const plane: CutPlaneData = { width: w, height: h, values: copy };
        this.visFields = { ...this.visFields, [key]: plane };
        this.onVisUpdate?.(this.visFields);
      }
      staging.unmap();
    } catch {
      // Ignore destruction races
    } finally {
      release();
    }
  }

  private async mapVertexCp(cpRes: MeshCpGpuResources, expectedGen: number): Promise<void> {
    try {
      const bytes = cpRes.vertexCount * 4;
      await cpRes.cpStaging.mapAsync(GPUMapMode.READ, 0, bytes);
      if (!this.destroyed && this.cpRes === cpRes && expectedGen === this.resetGeneration) {
        const mapped = new Float32Array(cpRes.cpStaging.getMappedRange(0, bytes));
        this.visFields = { ...this.visFields, vertexCp: new Float32Array(mapped) };
        this.onVisUpdate?.(this.visFields);
      }
      cpRes.cpStaging.unmap();
    } catch {
      // Ignore destruction races
    } finally {
      this.mappingCp = false;
    }
  }

  private async mapQWake(expectedRes: Grid3DGpuResources, expectedGen: number): Promise<void> {
    try {
      const bytes = 16 + MAX_Q_WAKE_POINTS * 16;
      await expectedRes.qStaging.mapAsync(GPUMapMode.READ, 0, bytes);
      if (!this.destroyed && this.res === expectedRes && expectedGen === this.resetGeneration) {
        const mapped = expectedRes.qStaging.getMappedRange(0, bytes);
        const cnt = Math.min(MAX_Q_WAKE_POINTS, new Uint32Array(mapped, 0, 1)[0]);
        const pts = new Float32Array(cnt * 4);
        pts.set(new Float32Array(mapped, 16, cnt * 4));
        this.visFields = { ...this.visFields, qWakePoints: pts, qWakePointCount: cnt };
        this.onVisUpdate?.(this.visFields);
      }
      expectedRes.qStaging.unmap();
    } catch {
      // Ignore
    } finally {
      this.mappingQ = false;
    }
  }

  private async mapStreamlines(expectedRes: Grid3DGpuResources, expectedGen: number): Promise<void> {
    try {
      const bytes = PHYSICS_3D.streamlineCount * PHYSICS_3D.streamlineTrail * 16;
      await expectedRes.streamStaging.mapAsync(GPUMapMode.READ, 0, bytes);
      if (!this.destroyed && this.res === expectedRes && expectedGen === this.resetGeneration) {
        const mapped = new Float32Array(expectedRes.streamStaging.getMappedRange(0, bytes));
        this.visFields = { ...this.visFields, streamlineVertices: new Float32Array(mapped) };
        this.onVisUpdate?.(this.visFields);
      }
      expectedRes.streamStaging.unmap();
    } catch {
      // Ignore
    } finally {
      this.mappingStream = false;
    }
  }

  getVisFields(): VisFields3D {
    return this.visFields;
  }

  getSnapshot(): Engine3DSnapshot {
    const nu0 = (Math.max(this.tau0, PHYSICS_3D.tauFloor) - 0.5) / 3;
    const reynolds = this.effectiveReynolds();
    const lRef = Math.max(this.metrics.charLengthPx, 1);
    const aRef = Math.max(this.metrics.refAreaPx, 1);
    const convectiveTime = (this.settleSteps * this.inletSpeed) / lRef;
    const q = 0.5 * this.inletSpeed * this.inletSpeed;
    const hasFlow = this.inletSpeed > 1e-5;

    const fakeMaskStats = {
      areaPx: this.metrics.solidVoxelCount,
      frontalHeight: Math.sqrt(aRef),
      chordLength: lRef,
      blockagePct: this.metrics.blockagePct,
      centroidX: this.metrics.centroid[0],
      centroidY: this.metrics.centroid[1],
      componentCount: this.metrics.solidVoxelCount > 0 ? 1 : 0,
      touchesBorder: this.solidTouchesBorder,
      maskIoUDelta: 0,
      updatedAtMs: performance.now(),
    };

    const agg = evaluateTelemetryState({
      stats: fakeMaskStats,
      reynolds,
      convectiveTime,
      chord: lRef,
      u0: this.inletSpeed,
      videoActive: false,
      recentForces: this.compatibleForces,
      settledHistory: this.settledHistory,
      physics: TELEMETRY_3D,
    });

    const momentCount = Math.min(agg.settledSamples, this.settled3DMoments.length);
    const tail =
      agg.settled && momentCount > 0 ? this.settled3DMoments.slice(-momentCount) : [];
    let csSum = 0;
    let cmpSum = 0;
    let cmySum = 0;
    let cmrSum = 0;
    for (const s of tail) {
      csSum += s.cs;
      cmpSum += s.cmPitch;
      cmySum += s.cmYaw;
      cmrSum += s.cmRoll;
    }
    const div = tail.length;

    const cd = hasFlow ? this.latestForce.fx / (q * aRef) : 0;
    const cl = hasFlow ? this.latestForce.fy / (q * aRef) : 0;
    const cs = hasFlow ? this.latestForce.fz / (q * aRef) : 0;
    const cmRoll = div > 0 ? cmrSum / div : hasFlow ? this.latestForce.mx / (q * aRef * lRef) : 0;
    const cmYaw = div > 0 ? cmySum / div : hasFlow ? this.latestForce.my / (q * aRef * lRef) : 0;
    const cmPitch = div > 0 ? cmpSum / div : hasFlow ? -this.latestForce.mz / (q * aRef * lRef) : 0;

    return {
      steps: this.steps,
      settleSteps: this.settleSteps,
      fps: this.fps,
      substeps: this.substeps,
      grid: this.grid,
      paused: this.paused,
      reynolds,
      inletSpeed: this.inletSpeed,
      tau0: this.tau0,
      nu0,
      nuTurbMax: this.effectiveLes() ? this.latestForce.nuTurbMax : 0,
      turbulenceIntensity: this.turbulenceIntensity,
      lesMode: this.lesMode,
      lesActive: this.effectiveLes(),
      smagorinskyCs: this.smagorinskyCs,
      wallMode: this.wallMode,
      groundMode: this.groundMode,
      refAreaMode: this.refAreaMode,
      regimeState: agg.regimeState,
      settled: agg.settled,
      convectiveTime,
      requiredConvectiveTime: agg.requiredConvectiveTime,
      settledSamples: agg.settledSamples,
      settledWindowSeconds: agg.settledWindowSeconds,
      observedPeriods: agg.observedPeriods,
      forceX: this.latestForce.fx,
      forceY: this.latestForce.fy,
      forceZ: this.latestForce.fz,
      momentX: this.latestForce.mx,
      momentY: this.latestForce.my,
      momentZ: this.latestForce.mz,
      cd,
      cl,
      cs,
      settledCd: agg.settledCd,
      settledCl: agg.settledCl,
      settledCs: div > 0 ? csSum / div : cs,
      clRms: agg.wakeUnsteadiness,
      cmRoll,
      cmYaw,
      cmPitch,
      strouhal: agg.strouhal,
      spectral: agg.spectral ?? analyzeSpectrum([], lRef, this.inletSpeed, false),
      forceSeries: this.recentForces3D.slice(),
      compatibleRecentForces: this.compatibleForces.slice(),
      metrics: this.metrics,
      f16Active: false,
      adapterName: this.caps.adapterName,
      maxStorageMB: this.caps.maxStorageBufferMB,
    };
  }

  enableForceTrace(enabled: boolean): void {
    this.forceTraceEnabled = enabled;
    if (!enabled) this.forceTrace = [];
  }

  exportForceTrace(): ForceTrace {
    const samples = this.forceTrace.slice();
    let sampleIntervalSteps = 0;
    if (samples.length >= 2) {
      const diffs: number[] = [];
      for (let i = 1; i < samples.length; i += 1) {
        const d = samples[i].steps - samples[i - 1].steps;
        if (d > 0) diffs.push(d);
      }
      if (diffs.length > 0) {
        diffs.sort((a, b) => a - b);
        sampleIntervalSteps = diffs[Math.floor(diffs.length / 2)];
      }
    }
    if (!(sampleIntervalSteps > 0)) {
      sampleIntervalSteps = this.substeps * PHYSICS_3D.forceIntervalFrames;
    }
    return {
      meta: {
        grid: { width: this.grid.nx, height: this.grid.ny },
        inletSpeed: this.inletSpeed,
        nu0: (Math.max(this.tau0, PHYSICS_3D.tauFloor) - 0.5) / 3,
        substeps: this.substeps,
        sampleIntervalSteps,
        sampleCount: samples.length,
        firstStep: samples[0]?.steps ?? 0,
        lastStep: samples[samples.length - 1]?.steps ?? 0,
        settleStepsAtExport: this.settleSteps,
        diameterCells: this.metrics.charLengthPx,
        frontalHeight: Math.sqrt(this.metrics.frontalAreaPx),
        chordLength: this.metrics.charLengthPx,
        blockagePct: this.metrics.blockagePct,
        reynolds: this.effectiveReynolds(),
        smagorinskyEnabled: this.effectiveLes(),
        fixedSubsteps: this.fixedSubsteps,
      },
      samples,
    };
  }
}
