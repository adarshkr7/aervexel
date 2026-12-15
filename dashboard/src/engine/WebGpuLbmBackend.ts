import {
  D2Q9_DIRECTIONS,
  PHYSICS,
  type BaselineA,
  type EngineSnapshot,
  type FlowProbe,
  type ForceTrace,
  type ForceTraceSample,
  type GridSize,
  type LesMode,
  type LiveForcePoint,
  type MaskStats,
  type SolverBackendKind,
  type SurfaceCpPoint,
  type SurfaceFeaturePoint,
  type ViewMode,
  type WakeRakeProfile,
  type WakeRakeSample,
  type WallMode,
} from '../types/simulation';
import {
  createCylinderGeometry,
  createNacaAirfoilGeometry,
  createPlateGeometry,
  safeZoneFor,
  stampDisc,
  type BodyPlacement,
  type SafeZone,
} from './presets';
import {
  DISPLAY_RENDER_WGSL,
  DYE_STEP_WGSL,
  FORCE_REDUCE_WGSL,
  LBM_STEP_WGSL,
  PARTICLE_RENDER_WGSL,
  PARTICLE_STEP_WGSL,
} from './shaders/webgpuLbm.wgsl';
import type { ISolverBackend, WebGpuSupportInfo } from './SolverBackend';
import { evaluateTelemetryState, type SettledForceSample } from './telemetryState';

const WEBGPU_SUBSTEP_LADDER = [8, 10, 12, 14] as const;
const PARTICLE_COUNT = 4096;

export interface WebGpuEngineOptions {
  readonly canvas: HTMLCanvasElement;
  readonly grid: GridSize;
  readonly lesMode?: LesMode;
  readonly fixedSubsteps?: number | null;
  readonly onTelemetry?: (snapshot: EngineSnapshot) => void;
  readonly onDeviceLost?: (reason: string) => void;
}

interface ForceSubmitMeta {
  readonly inletSpeed: number;
  readonly frontalHeight: number;
  readonly chordLength: number;
  readonly areaPx: number;
  readonly settleSteps: number;
}

interface ForceStagingSlot {
  readonly buffer: GPUBuffer;
  state: 'free' | 'mapping' | 'ready';
  gen: number;
  seq: number;
  meta: ForceSubmitMeta | null;
  steps: number;
  fx: number;
  fy: number;
  nuTurbSum: number;
  nuTurbMax: number;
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

export async function probeWebGpuSupport(): Promise<WebGpuSupportInfo> {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    return {
      supported: false,
      adapterName: null,
      computeReady: false,
      reason: 'navigator.gpu not exposed in this browser context',
    };
  }
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      return {
        supported: false,
        adapterName: null,
        computeReady: false,
        reason: 'No WebGPU adapter returned',
      };
    }
    const info = adapter.info;
    const adapterName =
      info?.description ||
      [info?.vendor, info?.architecture || info?.device].filter(Boolean).join(' ') ||
      'WebGPU Adapter';
    return {
      supported: true,
      adapterName,
      computeReady: true,
      reason: 'WebGPU compute solver ready (SoA f32 storage + WG 8×8)',
    };
  } catch (err) {
    return {
      supported: false,
      adapterName: null,
      computeReady: false,
      reason: err instanceof Error ? err.message : 'WebGPU probe failed',
    };
  }
}

interface GpuSimBuffers {
  readonly grid: GridSize;
  readonly cellCount: number;
  readonly fA: GPUBuffer;
  readonly fB: GPUBuffer;
  readonly macroBuf: GPUBuffer;
  readonly maskBuf: GPUBuffer;
  readonly ibb0Buf: GPUBuffer;
  readonly ibb1Buf: GPUBuffer;
  readonly forceBuf: GPUBuffer;
  readonly partialBuf: GPUBuffer;
  readonly reduceFinalBuf: GPUBuffer;
  readonly dyeA: GPUBuffer;
  readonly dyeB: GPUBuffer;
  readonly particleBuf: GPUBuffer;
  readonly macroStaging: GPUBuffer;
  readonly stepParams: GPUBuffer;
  readonly reduceParams0: GPUBuffer;
  readonly reduceParams1: GPUBuffer;
  readonly dyeParams: GPUBuffer;
  readonly displayParams: GPUBuffer;
  readonly particleParams: GPUBuffer;
  readonly particleDisplayParams: GPUBuffer;
  readonly stepBgAtoB: GPUBindGroup;
  readonly stepBgBtoA: GPUBindGroup;
  readonly reduceBg0: GPUBindGroup;
  readonly reduceBg1: GPUBindGroup;
  readonly dyeBgAtoB: GPUBindGroup;
  readonly dyeBgBtoA: GPUBindGroup;
  readonly displayBgA: GPUBindGroup;
  readonly displayBgB: GPUBindGroup;
  readonly particleStepBg: GPUBindGroup;
  readonly particleRenderBg: GPUBindGroup;
  readonly stagingRing: readonly ForceStagingSlot[];
}

/**
 * Live WebGPU D2Q9 Compute LBM Backend implementing ISolverBackend.
 * Uses SoA float32 storage buffers (`9 * W * H`), `@workgroup_size(8, 8)` fused step dispatches,
 * 2-stage workgroup force reduction to 16 bytes, and triple-buffered `MAP_READ` staging.
 */
export class WebGpuLbmBackend implements ISolverBackend {
  readonly kind: SolverBackendKind = 'webgpu-compute';

  private readonly canvas: HTMLCanvasElement;
  private readonly device: GPUDevice;
  private readonly ctx: GPUCanvasContext;
  private readonly format: string;
  private readonly onTelemetry?: (snapshot: EngineSnapshot) => void;
  private readonly onDeviceLost?: (reason: string) => void;

  private readonly stepPipeline: GPUComputePipeline;
  private readonly reducePipeline: GPUComputePipeline;
  private readonly dyePipeline: GPUComputePipeline;
  private readonly particleStepPipeline: GPUComputePipeline;
  private readonly displayPipeline: GPURenderPipeline;
  private readonly particleRenderPipeline: GPURenderPipeline;

  private grid: GridSize;
  private safe: SafeZone;
  private res: GpuSimBuffers;

  private currMask: Uint8Array;
  private uploadedMask: Uint8Array;
  private prevMask: Uint8Array;
  private maskWords: Uint32Array;
  private currIbb: Uint8Array;
  private ibb0Words: Uint32Array;
  private ibb1Words: Uint32Array;
  private baselineMask: Uint8Array | null = null;
  private maskDirty = true;
  private prevMaskStale = false;
  private resetSettlingOnMask = true;
  private readonly stepParamsStaging = new Uint32Array(20 * 64);
  private pendingStats: MaskStats | null = null;
  private maskStats: MaskStats = EMPTY_STATS;
  private solidBounds = { minX: 0, maxX: -1, minY: 0, maxY: -1 };
  private videoActive = false;

  private readIsA = true;
  private dyeReadIsA = true;
  private force = { fx: 0, fy: 0, nuTurbSum: 0, nuTurbMax: 0 };
  private resetGeneration = 0;
  private forceGeneration = 0;
  private forceSeq = 0;
  private particleStepCounter = 0;
  private settledHistory: SettledForceSample[] = [];
  private recentForces: LiveForcePoint[] = [];
  private forceTrace: ForceTraceSample[] = [];
  private traceEnabled = false;

  private lesMode: LesMode;
  private wallMode: WallMode = 'curved-ibb';
  private smagorinskyCs: number = PHYSICS.smagorinskyCs;
  private mrtEnabled = true;
  private particlesEnabled = false;
  private surfaceCpEnabled = false;
  private latestSurfaceCp: SurfaceCpPoint[] = [];
  private latestSurfaceFeatures: SurfaceFeaturePoint[] = [];
  private wakeRakeEnabled = false;
  private wakeRakeXNorm = 0.55;
  private latestWakeRake: WakeRakeProfile | null = null;

  private latestMacroCopy: Float32Array;
  private macroCopyState: 'idle' | 'mapping' = 'idle';
  private macroCopyDirty = false;
  private lastMacroCopyAt = 0;

  private inletSpeed: number = PHYSICS.inletSpeed;
  private tau0: number = PHYSICS.baseTau0;
  private perturbStartStep = 0;
  private perturbSpanSteps = 260;
  /** Set by mask edits; the perturbation is armed once fresh stats exist. */
  private perturbArmPending = false;
  private readonly fixedSubsteps: number | null;
  private viewMode: ViewMode = 'smoke-vorticity';
  private paused = false;
  private showGrid = false;
  private brushRadius = 4;
  private substeps: number;
  private warmupFrames = 0;
  private lowFpsStreak = 0;
  private highFpsStreak = 0;

  private rafHandle: number | null = null;
  private lastFrameAt = 0;
  private frameTimes: number[] = [];
  private fps = 0;
  private frameCounter = 0;
  private steps = 0;
  private settleSteps = 0;
  private lastEmitAt = 0;
  private destroyed = false;

  private displayWidth = 0;
  private displayHeight = 0;
  private readonly handleWindowResize = (): void => this.resizeDisplay();
  private readonly resizeObserver: ResizeObserver | null = null;

  static async create(options: WebGpuEngineOptions): Promise<WebGpuLbmBackend> {
    if (!navigator.gpu) {
      throw new Error('WebGPU is not supported in this browser');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      throw new Error('Failed to acquire a WebGPU adapter');
    }
    const device = await adapter.requestDevice();
    const ctx = options.canvas.getContext('webgpu') as unknown as GPUCanvasContext | null;
    if (!ctx) {
      device.destroy();
      throw new Error('Failed to acquire WebGPU canvas context');
    }
    const format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: 'opaque' });
    return new WebGpuLbmBackend(options, device, ctx, format);
  }

  private constructor(
    options: WebGpuEngineOptions,
    device: GPUDevice,
    ctx: GPUCanvasContext,
    format: string,
  ) {
    this.canvas = options.canvas;
    this.device = device;
    this.ctx = ctx;
    this.format = format;
    this.grid = options.grid;
    this.onTelemetry = options.onTelemetry;
    this.onDeviceLost = options.onDeviceLost;
    this.lesMode = options.lesMode ?? 'auto';
    this.fixedSubsteps = options.fixedSubsteps ?? null;
    this.substeps =
      this.fixedSubsteps !== null ? Math.max(1, Math.min(20, Math.round(this.fixedSubsteps))) : 10;
    this.safe = safeZoneFor(options.grid);

    const stepMod = device.createShaderModule({ code: LBM_STEP_WGSL, label: 'lbmStep' });
    const redMod = device.createShaderModule({ code: FORCE_REDUCE_WGSL, label: 'forceReduce' });
    const dyeMod = device.createShaderModule({ code: DYE_STEP_WGSL, label: 'dyeStep' });
    const dispMod = device.createShaderModule({ code: DISPLAY_RENDER_WGSL, label: 'displayRender' });
    const partStepMod = device.createShaderModule({ code: PARTICLE_STEP_WGSL, label: 'particleStep' });
    const partDispMod = device.createShaderModule({ code: PARTICLE_RENDER_WGSL, label: 'particleRender' });

    void device.lost?.then((info) => {
      if (this.destroyed || info.reason === 'destroyed') return;
      this.destroyed = true;
      if (this.rafHandle !== null) {
        cancelAnimationFrame(this.rafHandle);
        this.rafHandle = null;
      }
      const message = info.message || `WebGPU device lost (${info.reason})`;
      console.warn('[Aervexel WebGPU 2D]', message);
      this.onDeviceLost?.(message);
    });

    const stepLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: 'uniform', hasDynamicOffset: true },
        },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const stepPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [stepLayout] });
    this.stepPipeline = device.createComputePipeline({
      layout: stepPipelineLayout,
      compute: { module: stepMod, entryPoint: 'main' },
    });
    this.reducePipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: redMod, entryPoint: 'main' },
    });
    this.dyePipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: dyeMod, entryPoint: 'main' },
    });
    this.particleStepPipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: partStepMod, entryPoint: 'main' },
    });
    this.displayPipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: dispMod, entryPoint: 'vsMain' },
      fragment: {
        module: dispMod,
        entryPoint: 'fsMain',
        targets: [{ format }],
      },
      primitive: { topology: 'triangle-list' },
    });
    this.particleRenderPipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: partDispMod, entryPoint: 'vsMain' },
      fragment: {
        module: partDispMod,
        entryPoint: 'fsMain',
        targets: [
          {
            format,
            blend: {
              color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
    });

    this.resizeDisplay();
    window.addEventListener('resize', this.handleWindowResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resizeDisplay());
      this.resizeObserver.observe(this.canvas);
    }

    const total = this.grid.width * this.grid.height;
    this.currMask = new Uint8Array(total);
    this.uploadedMask = new Uint8Array(total);
    this.prevMask = new Uint8Array(total);
    this.maskWords = new Uint32Array(total);
    this.currIbb = new Uint8Array(total * 8).fill(128);
    this.ibb0Words = new Uint32Array(total);
    this.ibb1Words = new Uint32Array(total);
    this.latestMacroCopy = new Float32Array(total * 4);

    this.res = this.allocateBuffers(this.grid);
    this.resetFields();
  }

  private allocateBuffers(grid: GridSize): GpuSimBuffers {
    const dev = this.device;
    const cellCount = grid.width * grid.height;
    const popBytes = 9 * cellCount * 4;
    const vec4Bytes = cellCount * 16;
    const vec2Bytes = cellCount * 8;
    const u32Bytes = cellCount * 4;

    const fA = dev.createBuffer({
      size: popBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const fB = dev.createBuffer({
      size: popBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const macroBuf = dev.createBuffer({
      size: vec4Bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const maskBuf = dev.createBuffer({
      size: u32Bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const ibb0Buf = dev.createBuffer({
      size: u32Bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const ibb1Buf = dev.createBuffer({
      size: u32Bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const forceBuf = dev.createBuffer({
      size: vec4Bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const partialBuf = dev.createBuffer({
      size: 256 * 16,
      usage: GPUBufferUsage.STORAGE,
    });
    const reduceFinalBuf = dev.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const dyeA = dev.createBuffer({
      size: vec2Bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const dyeB = dev.createBuffer({
      size: vec2Bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const particleBuf = dev.createBuffer({
      size: PARTICLE_COUNT * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const macroStaging = dev.createBuffer({
      size: vec4Bytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    const stepParams = dev.createBuffer({
      size: 20 * 256,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const reduceParams0 = dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const reduceParams1 = dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const dyeParams = dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const displayParams = dev.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const particleParams = dev.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const particleDisplayParams = dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    const partialCount = Math.min(256, Math.ceil(cellCount / 128));
    dev.queue.writeBuffer(reduceParams0, 0, new Uint32Array([cellCount, 0, cellCount, 0]));
    dev.queue.writeBuffer(reduceParams1, 0, new Uint32Array([cellCount, 1, partialCount, 0]));

    const stepLayout = this.stepPipeline.getBindGroupLayout(0);
    const makeStepBg = (src: GPUBuffer, dst: GPUBuffer) =>
      dev.createBindGroup({
        layout: stepLayout,
        entries: [
          { binding: 0, resource: { buffer: stepParams, offset: 0, size: 32 } },
          { binding: 1, resource: { buffer: src } },
          { binding: 2, resource: { buffer: dst } },
          { binding: 3, resource: { buffer: macroBuf } },
          { binding: 4, resource: { buffer: maskBuf } },
          { binding: 5, resource: { buffer: ibb0Buf } },
          { binding: 6, resource: { buffer: ibb1Buf } },
          { binding: 7, resource: { buffer: forceBuf } },
        ],
      });

    const redLayout = this.reducePipeline.getBindGroupLayout(0);
    const reduceBg0 = dev.createBindGroup({
      layout: redLayout,
      entries: [
        { binding: 0, resource: { buffer: reduceParams0 } },
        { binding: 1, resource: { buffer: forceBuf } },
        { binding: 2, resource: { buffer: partialBuf } },
      ],
    });
    const reduceBg1 = dev.createBindGroup({
      layout: redLayout,
      entries: [
        { binding: 0, resource: { buffer: reduceParams1 } },
        { binding: 1, resource: { buffer: partialBuf } },
        { binding: 2, resource: { buffer: reduceFinalBuf } },
      ],
    });

    const dyeLayout = this.dyePipeline.getBindGroupLayout(0);
    const makeDyeBg = (src: GPUBuffer, dst: GPUBuffer) =>
      dev.createBindGroup({
        layout: dyeLayout,
        entries: [
          { binding: 0, resource: { buffer: dyeParams } },
          { binding: 1, resource: { buffer: src } },
          { binding: 2, resource: { buffer: dst } },
          { binding: 3, resource: { buffer: macroBuf } },
        ],
      });

    const dispLayout = this.displayPipeline.getBindGroupLayout(0);
    const makeDispBg = (dye: GPUBuffer) =>
      dev.createBindGroup({
        layout: dispLayout,
        entries: [
          { binding: 0, resource: { buffer: displayParams } },
          { binding: 1, resource: { buffer: macroBuf } },
          { binding: 2, resource: { buffer: dye } },
          { binding: 3, resource: { buffer: maskBuf } },
        ],
      });

    const particleStepBg = dev.createBindGroup({
      layout: this.particleStepPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: particleParams } },
        { binding: 1, resource: { buffer: particleBuf } },
        { binding: 2, resource: { buffer: macroBuf } },
        { binding: 3, resource: { buffer: maskBuf } },
      ],
    });
    const particleRenderBg = dev.createBindGroup({
      layout: this.particleRenderPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: particleDisplayParams } },
        { binding: 1, resource: { buffer: particleBuf } },
      ],
    });

    const stagingRing: ForceStagingSlot[] = [0, 1, 2].map(() => ({
      buffer: dev.createBuffer({
        size: 16,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }),
      state: 'free',
      gen: 0,
      seq: 0,
      meta: null,
      steps: 0,
      fx: 0,
      fy: 0,
      nuTurbSum: 0,
      nuTurbMax: 0,
    }));

    return {
      grid,
      cellCount,
      fA,
      fB,
      macroBuf,
      maskBuf,
      ibb0Buf,
      ibb1Buf,
      forceBuf,
      partialBuf,
      reduceFinalBuf,
      dyeA,
      dyeB,
      particleBuf,
      macroStaging,
      stepParams,
      reduceParams0,
      reduceParams1,
      dyeParams,
      displayParams,
      particleParams,
      particleDisplayParams,
      stepBgAtoB: makeStepBg(fA, fB),
      stepBgBtoA: makeStepBg(fB, fA),
      reduceBg0,
      reduceBg1,
      dyeBgAtoB: makeDyeBg(dyeA, dyeB),
      dyeBgBtoA: makeDyeBg(dyeB, dyeA),
      displayBgA: makeDispBg(dyeA),
      displayBgB: makeDispBg(dyeB),
      particleStepBg,
      particleRenderBg,
      stagingRing,
    };
  }

  private disposeBuffers(res: GpuSimBuffers): void {
    res.fA.destroy();
    res.fB.destroy();
    res.macroBuf.destroy();
    res.maskBuf.destroy();
    res.ibb0Buf.destroy();
    res.ibb1Buf.destroy();
    res.forceBuf.destroy();
    res.partialBuf.destroy();
    res.reduceFinalBuf.destroy();
    res.dyeA.destroy();
    res.dyeB.destroy();
    res.particleBuf.destroy();
    res.macroStaging.destroy();
    res.stepParams.destroy();
    res.reduceParams0.destroy();
    res.reduceParams1.destroy();
    res.dyeParams.destroy();
    res.displayParams.destroy();
    res.particleParams.destroy();
    res.particleDisplayParams.destroy();
    for (const s of res.stagingRing) s.buffer.destroy();
  }

  private resetFields(): void {
    const { cellCount, grid } = this.res;
    const fInit = new Float32Array(cellCount * 9);
    for (let i = 0; i < 9; i += 1) {
      fInit.fill(D2Q9_DIRECTIONS[i].weight, i * cellCount, (i + 1) * cellCount);
    }
    this.device.queue.writeBuffer(this.res.fA, 0, fInit);
    this.device.queue.writeBuffer(this.res.fB, 0, fInit);

    const macroInit = new Float32Array(cellCount * 4);
    for (let c = 0; c < cellCount; c += 1) macroInit[c * 4] = 1.0;
    this.device.queue.writeBuffer(this.res.macroBuf, 0, macroInit);
    this.latestMacroCopy.set(macroInit);

    const zeroDye = new Float32Array(cellCount * 2);
    this.device.queue.writeBuffer(this.res.dyeA, 0, zeroDye);
    this.device.queue.writeBuffer(this.res.dyeB, 0, zeroDye);

    const particleInit = new Float32Array(PARTICLE_COUNT * 4);
    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      particleInit[i * 4 + 0] = 1 + ((i * 37) % Math.max(grid.width - 2, 1));
      particleInit[i * 4 + 1] = 2 + ((i * 53) % Math.max(grid.height - 4, 1));
      particleInit[i * 4 + 2] = (i * 11) % 140;
      particleInit[i * 4 + 3] = 120 + ((i * 19) % 120);
    }
    this.device.queue.writeBuffer(this.res.particleBuf, 0, particleInit);

    this.readIsA = true;
    this.dyeReadIsA = true;
    this.steps = 0;
    this.settleSteps = 0;
    this.resetGeneration += 1;
    this.forceGeneration += 1;
    this.macroCopyState = 'idle';
    this.macroCopyDirty = false;
    this.lastMacroCopyAt = 0;
    for (const s of this.res.stagingRing) {
      if (s.state === 'ready') {
        s.state = 'free';
        s.meta = null;
      }
    }
    this.frameCounter = 0;
    this.lowFpsStreak = 0;
    this.highFpsStreak = 0;
    this.force = { fx: 0, fy: 0, nuTurbSum: 0, nuTurbMax: 0 };
    this.settledHistory = [];
    this.recentForces = [];
    this.forceTrace = [];
    this.latestSurfaceCp = [];
    this.latestSurfaceFeatures = [];
    this.latestWakeRake = null;
    this.armPerturbation();
  }

  private armPerturbation(): void {
    if (this.inletSpeed <= 1e-6) {
      this.perturbSpanSteps = 0;
      return;
    }
    const chord = Math.max(this.maskStats.chordLength, 20);
    const u0 = Math.max(this.inletSpeed, 0.03);
    const span = Math.max(120, Math.min(480, Math.round((1.2 * chord) / u0)));
    this.perturbStartStep = this.steps;
    this.perturbSpanSteps = span;
  }

  private effectiveReynolds(): number {
    const nu0 = (Math.max(this.tau0, PHYSICS.tauFloor) - 0.5) / 3;
    const chord = Math.max(this.maskStats.chordLength, 1);
    return (this.inletSpeed * chord) / nu0;
  }

  private effectiveSmagorinsky(): boolean {
    if (this.lesMode === 'on') return true;
    if (this.lesMode === 'off') return false;
    return this.maskStats.areaPx > 0 && this.effectiveReynolds() >= PHYSICS.laminarLesGuardRe;
  }

  start(): void {
    if (this.rafHandle !== null || this.destroyed) return;
    this.lastFrameAt = performance.now();
    this.rafHandle = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('resize', this.handleWindowResize);
    this.resizeObserver?.disconnect();
    if (this.rafHandle !== null) {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    this.disposeBuffers(this.res);
    this.device.destroy();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.lastFrameAt = performance.now();
    this.frameTimes = [];
    if (paused) {
      this.macroCopyDirty = true;
    }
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

  setInletSpeed(speed: number): void {
    this.inletSpeed = Math.max(0.0, Math.min(0.22, speed));
    this.settleSteps = 0;
    this.forceGeneration += 1;
    this.settledHistory = [];
    this.recentForces = [];
    this.armPerturbation();
  }

  setTau0(tau: number): void {
    this.tau0 = Math.max(PHYSICS.tauFloor, Math.min(0.9, tau));
    this.settleSteps = 0;
    this.forceGeneration += 1;
    this.settledHistory = [];
    this.recentForces = [];
    this.armPerturbation();
  }

  setLesMode(mode: LesMode): void {
    this.lesMode = mode;
    this.settleSteps = 0;
    this.forceGeneration += 1;
    this.settledHistory = [];
    this.recentForces = [];
  }

  setWallMode(mode: WallMode): void {
    this.wallMode = mode;
    this.settleSteps = 0;
    this.forceGeneration += 1;
    this.settledHistory = [];
    this.recentForces = [];
  }

  setSmagorinskyCs(cs: number): void {
    this.smagorinskyCs = Math.max(0.08, Math.min(0.24, cs));
    this.settleSteps = 0;
    this.forceGeneration += 1;
    this.settledHistory = [];
    this.recentForces = [];
  }

  setSmagorinskyEnabled(enabled: boolean): void {
    this.setLesMode(enabled ? 'on' : 'off');
  }

  setMrtEnabled(enabled: boolean): void {
    this.mrtEnabled = enabled;
    this.settleSteps = 0;
    this.forceGeneration += 1;
    this.settledHistory = [];
    this.recentForces = [];
  }

  setParticlesEnabled(enabled: boolean): void {
    this.particlesEnabled = enabled;
  }

  setSurfaceCpEnabled(enabled: boolean): void {
    this.surfaceCpEnabled = enabled;
    if (enabled && this.maskStats.areaPx > 0) {
      this.latestSurfaceCp = this.computeSurfaceCpFromCache();
    }
    if (enabled && this.paused) this.macroCopyDirty = true;
  }

  setWakeRake(enabled: boolean, xNorm?: number): void {
    this.wakeRakeEnabled = enabled;
    if (xNorm !== undefined) {
      this.wakeRakeXNorm = Math.max(0.15, Math.min(0.92, xNorm));
    }
    this.latestWakeRake = enabled ? this.computeWakeRakeFromCache() : null;
    if (enabled && this.paused) this.macroCopyDirty = true;
  }

  setGrid(grid: GridSize): void {
    if (grid.width === this.grid.width && grid.height === this.grid.height) return;
    const prevMask = this.currMask;
    const prevGrid = this.grid;
    const prevRes = this.res;
    const hadMask = prevMask.some((v) => v !== 0);

    const nextRes = this.allocateBuffers(grid);

    this.grid = grid;
    this.safe = safeZoneFor(grid);
    const total = grid.width * grid.height;
    this.currMask = new Uint8Array(total);
    this.uploadedMask = new Uint8Array(total);
    this.prevMask = new Uint8Array(total);
    this.maskWords = new Uint32Array(total);
    this.currIbb = new Uint8Array(total * 8).fill(128);
    this.ibb0Words = new Uint32Array(total);
    this.ibb1Words = new Uint32Array(total);
    this.latestMacroCopy = new Float32Array(total * 4);
    this.maskStats = EMPTY_STATS;
    this.baselineMask = null;
    this.maskDirty = true;
    this.prevMaskStale = false;
    this.macroCopyState = 'idle';
    this.macroCopyDirty = false;

    if (hadMask) {
      for (let y = 0; y < grid.height; y += 1) {
        const sy = Math.min(prevGrid.height - 1, Math.floor((y * prevGrid.height) / grid.height));
        for (let x = 0; x < grid.width; x += 1) {
          const sx = Math.min(prevGrid.width - 1, Math.floor((x * prevGrid.width) / grid.width));
          this.currMask[y * grid.width + x] = prevMask[sy * prevGrid.width + sx];
        }
      }
    }

    this.resizeDisplay();
    this.res = nextRes;
    this.disposeBuffers(prevRes);
    this.resetFields();
    this.warmupFrames = 0;
  }

  getGrid(): GridSize {
    return this.grid;
  }

  setMask(
    mask: Uint8Array,
    options: { readonly stats?: MaskStats; readonly resetSettling?: boolean; readonly ibb?: Uint8Array } = {},
  ): void {
    if (mask.length !== this.grid.width * this.grid.height) {
      throw new Error('setMask received an array with the wrong cell count');
    }
    this.currMask.set(mask);
    if (options.ibb && options.ibb.length === this.currIbb.length) {
      this.currIbb.set(options.ibb);
    } else if (!options.ibb) {
      this.currIbb.fill(128);
    }
    this.maskDirty = true;
    this.pendingStats = options.stats ?? null;
    this.resetSettlingOnMask = options.resetSettling ?? true;
    if (!options.stats) this.perturbArmPending = true;
  }

  clearMask(): void {
    this.currMask.fill(0);
    this.currIbb.fill(128);
    this.maskDirty = true;
    this.pendingStats = null;
    this.resetSettlingOnMask = true;
    this.perturbArmPending = true;
  }

  loadCylinder(diameterCells?: number, placement?: BodyPlacement): void {
    const geom = createCylinderGeometry(this.grid, diameterCells, placement);
    this.setMask(geom.mask, { ibb: geom.ibb });
  }

  loadPlate(angleDeg = 12, placement?: BodyPlacement): void {
    const geom = createPlateGeometry(this.grid, angleDeg, placement);
    this.setMask(geom.mask, { ibb: geom.ibb });
  }

  loadAirfoil(nacaCode = '2412', angleDeg = 6, placement?: BodyPlacement): void {
    const geom = createNacaAirfoilGeometry(this.grid, nacaCode, angleDeg, undefined, placement);
    this.setMask(geom.mask, { ibb: geom.ibb });
  }

  paintAt(clientX: number, clientY: number, erase = false): boolean {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return false;
    const x = nx * (this.grid.width - 1);
    const y = (1 - ny) * (this.grid.height - 1);
    stampDisc(this.currMask, this.grid, this.safe, x, y, this.brushRadius, erase);
    // Reset curved-IBB fractions only locally around the brush stroke, preserving
    // analytical IBB geometry elsewhere in the domain.
    const pad = this.brushRadius + 2;
    const x0 = Math.max(0, Math.floor(x - pad));
    const x1 = Math.min(this.grid.width - 1, Math.ceil(x + pad));
    const y0 = Math.max(0, Math.floor(y - pad));
    const y1 = Math.min(this.grid.height - 1, Math.ceil(y + pad));
    for (let gy = y0; gy <= y1; gy += 1) {
      const rowBase = gy * this.grid.width;
      for (let gx = x0; gx <= x1; gx += 1) {
        const base = (rowBase + gx) * 8;
        this.currIbb.fill(128, base, base + 8);
      }
    }
    this.maskDirty = true;
    this.pendingStats = null;
    this.resetSettlingOnMask = true;
    this.perturbArmPending = true;
    return true;
  }

  flush(): void {
    this.resetFields();
    this.syncMask(true);
  }

  perturbWake(): void {
    this.armPerturbation();
  }

  probeAt(clientX: number, clientY: number): FlowProbe | null {
    if (this.destroyed) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;

    const { width, height } = this.grid;
    const x = Math.max(0, Math.min(width - 1, Math.round(nx * (width - 1))));
    const y = Math.max(0, Math.min(height - 1, Math.round((1 - ny) * (height - 1))));
    const cx = Math.max(1, Math.min(width - 2, x));
    const cy = Math.max(1, Math.min(height - 2, y));

    const m = this.latestMacroCopy;
    const idx = (cy * width + cx) * 4;
    const rho = m[idx];
    const ux = m[idx + 1];
    const uy = m[idx + 2];
    const uyLeft = m[(cy * width + (cx - 1)) * 4 + 2];
    const uyRight = m[(cy * width + (cx + 1)) * 4 + 2];
    const uxBottom = m[((cy - 1) * width + cx) * 4 + 1];
    const uxTop = m[((cy + 1) * width + cx) * 4 + 1];

    const rx = Math.max(0, width - 24);
    const rhoRef =
      0.5 *
      (m[(Math.min(height - 1, 10) * width + rx) * 4] +
        m[(Math.max(0, height - 11) * width + rx) * 4]);
    const u0 = Math.max(this.inletSpeed, 1e-4);
    const q = 0.5 * u0 * u0;

    return {
      x,
      y,
      solid: this.currMask[y * width + x] !== 0,
      speedRatio: Math.hypot(ux, uy) / u0,
      uxRatio: ux / u0,
      uyRatio: uy / u0,
      cp: (rho - rhoRef) / 3 / q,
      vorticity: 0.5 * (uyRight - uyLeft - (uxTop - uxBottom)),
    };
  }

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

  setVideoActive(active: boolean): void {
    this.videoActive = active;
  }

  uploadVideoFrame(_source: TexImageSource): void {
    // WebGPU path handles geometric/analytic/mask silhouettes natively; AR video feed runs on WebGL2.
  }

  getSnapshot(): EngineSnapshot {
    const nu0 = (Math.max(this.tau0, PHYSICS.tauFloor) - 0.5) / 3;
    const u0 = this.inletSpeed;
    const q = 0.5 * u0 * u0;
    const hasFlow = q > 1e-10;
    const stats = this.maskStats;
    const front = Math.max(stats.frontalHeight, 1);
    const chord = Math.max(stats.chordLength, 1);
    const convectiveTime = (this.settleSteps * u0) / chord;
    const reynolds = (u0 * chord) / nu0;
    const activeLes = this.effectiveSmagorinsky();
    const activeFluidCells = Math.max(
      1,
      (this.grid.width - PHYSICS.spongeCells) * this.grid.height - stats.areaPx,
    );
    const nuTurbMean = activeLes ? Math.max(0, this.force.nuTurbSum / activeFluidCells) : 0;
    const nuTurbMax = activeLes ? Math.max(0, this.force.nuTurbMax) : 0;
    const hasContour = stats.areaPx > 0;

    const agg = evaluateTelemetryState({
      stats,
      reynolds,
      convectiveTime,
      chord,
      u0,
      videoActive: this.videoActive,
      recentForces: this.recentForces,
      settledHistory: this.settledHistory,
    });

    return {
      fps: this.fps,
      substeps: this.substeps,
      grid: this.grid,
      paused: this.paused,
      smagorinskyEnabled: activeLes,
      lesMode: this.lesMode,
      wallMode: this.wallMode,
      smagorinskyCs: this.smagorinskyCs,
      nu0,
      nuTurbMean,
      nuTurbMax,
      mrtEnabled: this.mrtEnabled,
      particlesEnabled: this.particlesEnabled,
      pboAsync: true,
      inletSpeed: this.inletSpeed,
      tau0: this.tau0,
      computeForces: hasContour,
      simTimeSeconds: convectiveTime,
      backendKind: this.kind,
      viewMode: this.viewMode,
      steps: this.steps,
      settleSteps: this.settleSteps,
      mask: stats,
      forceX: this.force.fx,
      forceY: this.force.fy,
      cd: hasContour && hasFlow ? this.force.fx / (q * front) : 0,
      cl: hasContour && hasFlow ? this.force.fy / (q * chord) : 0,
      reynolds,
      convectiveTime,
      regimeState: agg.regimeState,
      settled: agg.settled,
      settledCd: agg.settledCd,
      settledCl: agg.settledCl,
      clPeakToPeak: agg.clPeakToPeak,
      observedPeriods: agg.observedPeriods,
      requiredConvectiveTime: agg.requiredConvectiveTime,
      wakeUnsteadiness: agg.wakeUnsteadiness,
      settledSamples: agg.settledSamples,
      settledWindowSeconds: agg.settledWindowSeconds,
      strouhal: agg.strouhal,
      spectrum: agg.spectral.bins,
      surfaceCp: this.latestSurfaceCp,
      surfaceFeatures: this.latestSurfaceFeatures,
      wakeRake: this.latestWakeRake,
      forceSeries: this.recentForces.slice(),
    };
  }

  enableForceTrace(enabled: boolean): void {
    this.traceEnabled = enabled;
    if (!enabled) this.forceTrace = [];
  }

  exportForceTrace(): ForceTrace {
    const nu0 = (Math.max(this.tau0, PHYSICS.tauFloor) - 0.5) / 3;
    const samples = this.forceTrace;
    const chord = Math.max(this.maskStats.chordLength, 1);
    let sampleIntervalSteps = 0;
    if (samples.length >= 2) {
      const diffs: number[] = [];
      for (let i = 1; i < samples.length; i += 1) {
        diffs.push(samples[i].steps - samples[i - 1].steps);
      }
      diffs.sort((a, b) => a - b);
      sampleIntervalSteps = diffs[Math.floor(diffs.length / 2)];
    }
    if (!(sampleIntervalSteps > 0)) {
      sampleIntervalSteps = this.substeps * PHYSICS.forceIntervalFrames;
    }
    return {
      meta: {
        grid: this.grid,
        inletSpeed: this.inletSpeed,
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
        reynolds: (this.inletSpeed * chord) / nu0,
        smagorinskyEnabled: this.effectiveSmagorinsky(),
        fixedSubsteps: this.fixedSubsteps,
      },
      samples,
    };
  }

  capturePngBlob(): Promise<Blob | null> {
    if (this.destroyed) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.canvas.toBlob((blob) => resolve(blob), 'image/png');
    });
  }

  // ---------------------------------------------------------------- internals

  private frame = (now: number): void => {
    if (this.destroyed) return;

    const dt = now - this.lastFrameAt;
    this.lastFrameAt = now;
    if (dt > 0 && dt < 45) {
      this.frameTimes.push(dt);
      if (this.frameTimes.length > 30) this.frameTimes.shift();
    }
    const mean =
      this.frameTimes.length > 0
        ? this.frameTimes.reduce((s, v) => s + v, 0) / this.frameTimes.length
        : 16.7;
    this.fps = mean > 0 ? 1000 / mean : 0;

    if (!this.paused) this.governSubsteps(mean);
    this.syncMask();

    const encoder = this.device.createCommandEncoder();
    let pendingMaps = !this.paused ? this.encodeSimulation(encoder, now) : null;
    if (this.paused && this.macroCopyDirty && this.macroCopyState === 'idle') {
      this.macroCopyDirty = false;
      this.macroCopyState = 'mapping';
      this.lastMacroCopyAt = now;
      encoder.copyBufferToBuffer(
        this.res.macroBuf,
        0,
        this.res.macroStaging,
        0,
        this.res.cellCount * 16,
      );
      pendingMaps = { forceSlot: null, macroCopy: true };
    }
    this.encodeDisplay(encoder);
    this.device.queue.submit([encoder.finish()]);

    if (pendingMaps?.forceSlot) {
      void this.mapSlotWhenSubmitted(pendingMaps.forceSlot, pendingMaps.forceSlot.gen);
    }
    if (pendingMaps?.macroCopy) {
      void this.mapMacroWhenSubmitted(
        this.res.macroStaging,
        this.res.cellCount,
        this.resetGeneration,
      );
    }

    this.pollReadyForceSlots();
    this.emitTelemetry(now);
    this.rafHandle = requestAnimationFrame(this.frame);
  };

  private governSubsteps(meanFrameMs: number): void {
    this.warmupFrames += 1;
    if (this.warmupFrames < 45 || this.fixedSubsteps !== null) return;
    const index = WEBGPU_SUBSTEP_LADDER.indexOf(
      this.substeps as (typeof WEBGPU_SUBSTEP_LADDER)[number],
    );
    if (index === -1) return;

    if (meanFrameMs > 30.0) {
      this.lowFpsStreak += 1;
      this.highFpsStreak = 0;
      if (this.lowFpsStreak >= 3 && index > 0) {
        this.substeps = WEBGPU_SUBSTEP_LADDER[index - 1];
        this.frameTimes = [];
        this.lowFpsStreak = 0;
      }
    } else if (meanFrameMs < 13.0 && this.frameTimes.length >= 20) {
      this.highFpsStreak += 1;
      this.lowFpsStreak = 0;
      if (this.highFpsStreak >= 45 && index < WEBGPU_SUBSTEP_LADDER.length - 1) {
        this.substeps = WEBGPU_SUBSTEP_LADDER[index + 1];
        this.frameTimes = [];
        this.highFpsStreak = 0;
      }
    } else {
      this.lowFpsStreak = 0;
      this.highFpsStreak = 0;
    }
  }

  private pollReadyForceSlots(): void {
    const ready: ForceStagingSlot[] = [];
    for (const slot of this.res.stagingRing) {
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
      if (slot.gen !== this.forceGeneration) continue;
      this.consumeForceSample({
        steps: slot.steps,
        fx: slot.fx,
        fy: slot.fy,
        nuTurbSum: slot.nuTurbSum,
        nuTurbMax: slot.nuTurbMax,
        meta,
      });
    }
  }

  private encodeSimulation(
    encoder: GPUCommandEncoder,
    now: number,
  ): { readonly forceSlot: ForceStagingSlot | null; readonly macroCopy: boolean } {
    const { width, height } = this.grid;
    const wgX = Math.ceil(width / 8);
    const wgY = Math.ceil(height / 8);
    const doForce =
      this.frameCounter % PHYSICS.forceIntervalFrames === 0 && this.maskStats.areaPx > 0;
    const progress = Math.min(1, this.steps / Math.max(PHYSICS.inletRampSteps, 200));
    const uRamped = this.inletSpeed * (0.5 * (1 - Math.cos(Math.PI * progress)));

    const stepF32 = new Float32Array(this.stepParamsStaging.buffer);
    const baseFlags =
      (this.effectiveSmagorinsky() ? 1 : 0) |
      (this.mrtEnabled ? 2 : 0) |
      (this.wallMode === 'curved-ibb' ? 4 : 0);

    const activeSubsteps = Math.max(1, Math.min(20, this.substeps));
    for (let s = 0; s < activeSubsteps; s += 1) {
      const stepNum = this.steps + s;
      const perturbRel = stepNum - this.perturbStartStep;
      const perturb =
        perturbRel >= 0 && perturbRel < this.perturbSpanSteps
          ? 0.025 *
            this.inletSpeed *
            Math.sin((Math.PI * perturbRel) / Math.max(this.perturbSpanSteps, 1))
          : 0;
      const lastForce = doForce && s === activeSubsteps - 1;
      const baseU32 = s * 64;
      this.stepParamsStaging[baseU32 + 0] = width;
      this.stepParamsStaging[baseU32 + 1] = height;
      this.stepParamsStaging[baseU32 + 2] = this.res.cellCount;
      this.stepParamsStaging[baseU32 + 3] = baseFlags | (lastForce ? 8 : 0);
      stepF32[baseU32 + 4] = uRamped;
      stepF32[baseU32 + 5] = perturb;
      stepF32[baseU32 + 6] = this.tau0;
      stepF32[baseU32 + 7] = this.smagorinskyCs;
    }
    this.device.queue.writeBuffer(
      this.res.stepParams,
      0,
      new Uint32Array(this.stepParamsStaging.buffer, 0, activeSubsteps * 64),
    );

    for (let s = 0; s < activeSubsteps; s += 1) {
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.stepPipeline);
      pass.setBindGroup(
        0,
        this.readIsA ? this.res.stepBgAtoB : this.res.stepBgBtoA,
        [s * 256],
      );
      pass.dispatchWorkgroups(wgX, wgY, 1);
      pass.end();
      this.readIsA = !this.readIsA;
    }

    // Dye step
    const dyeBuf = new ArrayBuffer(16);
    new Uint32Array(dyeBuf, 0, 2).set([width, height]);
    new Float32Array(dyeBuf, 8, 2).set([this.substeps, 0.998]);
    this.device.queue.writeBuffer(this.res.dyeParams, 0, new Uint8Array(dyeBuf));
    const dyePass = encoder.beginComputePass();
    dyePass.setPipeline(this.dyePipeline);
    dyePass.setBindGroup(0, this.dyeReadIsA ? this.res.dyeBgAtoB : this.res.dyeBgBtoA);
    dyePass.dispatchWorkgroups(wgX, wgY, 1);
    dyePass.end();
    this.dyeReadIsA = !this.dyeReadIsA;

    if (this.particlesEnabled) {
      this.particleStepCounter += 1;
      const pBuf = new ArrayBuffer(32);
      new Uint32Array(pBuf, 0, 4).set([width, height, PARTICLE_COUNT, this.particleStepCounter]);
      new Float32Array(pBuf, 16, 4).set([activeSubsteps, this.inletSpeed, 0, 0]);
      this.device.queue.writeBuffer(this.res.particleParams, 0, new Uint8Array(pBuf));
      const pPass = encoder.beginComputePass();
      pPass.setPipeline(this.particleStepPipeline);
      pPass.setBindGroup(0, this.res.particleStepBg);
      pPass.dispatchWorkgroups(Math.ceil(PARTICLE_COUNT / 64), 1, 1);
      pPass.end();
    }

    // Async GPU reduction -> 16-byte staging slot (mapped AFTER queue.submit)
    let pendingForceSlot: ForceStagingSlot | null = null;
    if (doForce) {
      const freeSlot = this.res.stagingRing.find((slot) => slot.state === 'free');
      if (freeSlot) {
        const partialCount = Math.min(256, Math.ceil(this.res.cellCount / 128));
        const redPass = encoder.beginComputePass();
        redPass.setPipeline(this.reducePipeline);
        redPass.setBindGroup(0, this.res.reduceBg0);
        redPass.dispatchWorkgroups(partialCount, 1, 1);
        redPass.setBindGroup(0, this.res.reduceBg1);
        redPass.dispatchWorkgroups(1, 1, 1);
        redPass.end();

        encoder.copyBufferToBuffer(this.res.reduceFinalBuf, 0, freeSlot.buffer, 0, 16);
        freeSlot.state = 'mapping';
        freeSlot.gen = this.forceGeneration;
        freeSlot.seq = ++this.forceSeq;
        freeSlot.steps = this.steps + activeSubsteps;
        freeSlot.meta = {
          inletSpeed: this.inletSpeed,
          frontalHeight: Math.max(this.maskStats.frontalHeight, 1),
          chordLength: Math.max(this.maskStats.chordLength, 1),
          areaPx: this.maskStats.areaPx,
          settleSteps: this.settleSteps + activeSubsteps,
        };
        pendingForceSlot = freeSlot;
      }
    }

    // Throttled async macro readback for Surface c_p / Wake Rake / Probe (mapped AFTER queue.submit)
    let pendingMacroCopy = false;
    if (
      (this.surfaceCpEnabled ||
        this.wakeRakeEnabled ||
        this.macroCopyDirty ||
        now - this.lastMacroCopyAt >= 200) &&
      this.macroCopyState === 'idle' &&
      now - this.lastMacroCopyAt >= 180
    ) {
      this.lastMacroCopyAt = now;
      this.macroCopyDirty = false;
      this.macroCopyState = 'mapping';
      encoder.copyBufferToBuffer(
        this.res.macroBuf,
        0,
        this.res.macroStaging,
        0,
        this.res.cellCount * 16,
      );
      pendingMacroCopy = true;
    }

    this.steps += activeSubsteps;
    this.settleSteps += activeSubsteps;
    this.frameCounter += 1;
    return { forceSlot: pendingForceSlot, macroCopy: pendingMacroCopy };
  }

  private async mapSlotWhenSubmitted(
    slot: ForceStagingSlot,
    expectedForceGen: number,
  ): Promise<void> {
    try {
      await slot.buffer.mapAsync(GPUMapMode.READ, 0, 16);
      if (this.destroyed || expectedForceGen !== this.forceGeneration) {
        slot.buffer.unmap();
        slot.meta = null;
        slot.state = 'free';
        return;
      }
      const data = new Float32Array(slot.buffer.getMappedRange(0, 16));
      slot.fx = data[0];
      slot.fy = data[1];
      slot.nuTurbSum = data[2];
      slot.nuTurbMax = data[3];
      slot.buffer.unmap();
      slot.state = 'ready';
    } catch {
      slot.meta = null;
      slot.state = 'free';
    }
  }

  private async mapMacroWhenSubmitted(
    stagingBuf: GPUBuffer,
    expectedCellCount: number,
    expectedGen: number,
  ): Promise<void> {
    try {
      const byteLen = expectedCellCount * 16;
      await stagingBuf.mapAsync(GPUMapMode.READ, 0, byteLen);
      if (
        !this.destroyed &&
        expectedGen === this.resetGeneration &&
        expectedCellCount === this.res.cellCount
      ) {
        const mapped = new Float32Array(stagingBuf.getMappedRange(0, byteLen));
        this.latestMacroCopy.set(mapped);
        if (this.paused && this.onTelemetry) {
          if (this.surfaceCpEnabled && this.maskStats.areaPx > 0) {
            this.latestSurfaceCp = this.computeSurfaceCpFromCache();
          }
          if (this.wakeRakeEnabled && this.maskStats.areaPx > 0) {
            this.latestWakeRake = this.computeWakeRakeFromCache();
          }
          this.onTelemetry(this.getSnapshot());
        }
      }
      stagingBuf.unmap();
    } catch {
      // Ignore unmapped destruction race
    } finally {
      if (expectedGen === this.resetGeneration) {
        this.macroCopyState = 'idle';
      }
    }
  }

  private consumeForceSample(sample: {
    steps: number;
    fx: number;
    fy: number;
    nuTurbSum: number;
    nuTurbMax: number;
    meta: ForceSubmitMeta | null;
  }): void {
    this.force = {
      fx: sample.fx,
      fy: sample.fy,
      nuTurbSum: sample.nuTurbSum,
      nuTurbMax: sample.nuTurbMax,
    };
    const meta = sample.meta;
    const areaPx = meta ? meta.areaPx : this.maskStats.areaPx;
    if (areaPx > 0) {
      const u0 = meta ? meta.inletSpeed : this.inletSpeed;
      const front = meta ? meta.frontalHeight : Math.max(this.maskStats.frontalHeight, 1);
      const chord = meta ? meta.chordLength : Math.max(this.maskStats.chordLength, 1);
      const settle = meta ? meta.settleSteps : this.settleSteps;
      const q = 0.5 * u0 * u0;
      const hasFlow = q > 1e-10;
      const cd = hasFlow ? sample.fx / (q * front) : 0;
      const cl = hasFlow ? sample.fy / (q * chord) : 0;
      const convectiveTime = (settle * u0) / chord;

      this.recentForces.push({ steps: sample.steps, cd, cl, convectiveTime });
      if (this.recentForces.length > 360) this.recentForces.shift();

      if (this.traceEnabled) {
        this.forceTrace.push({
          steps: sample.steps,
          fx: sample.fx,
          fy: sample.fy,
          cd,
          cl,
        });
        // Trim in chunks: a bare shift() on a 200k array is O(n) per sample.
        if (this.forceTrace.length > 200128) {
          this.forceTrace.splice(0, this.forceTrace.length - 200000);
        }
      }

      if (convectiveTime >= PHYSICS.convectiveSettleTime) {
        this.settledHistory.push({
          steps: sample.steps,
          fx: sample.fx,
          fy: sample.fy,
          cd,
          cl,
          convectiveTime,
          atMs: performance.now(),
        });
        while (this.settledHistory.length > 360) this.settledHistory.shift();
      }
    }
  }

  private encodeDisplay(encoder: GPUCommandEncoder): void {
    const viewWidth = this.displayWidth || this.canvas.width;
    const viewHeight = this.displayHeight || this.canvas.height;
    const buf = new ArrayBuffer(32);
    const u32 = new Uint32Array(buf);
    const f32 = new Float32Array(buf);
    u32[0] = this.grid.width;
    u32[1] = this.grid.height;
    f32[2] = viewWidth;
    f32[3] = viewHeight;
    f32[4] = this.inletSpeed;
    u32[5] = this.viewMode === 'velocity-wake' ? 1 : this.viewMode === 'pressure-cp' ? 2 : 0;
    u32[6] = this.showGrid ? 1 : 0;
    u32[7] = 0;
    this.device.queue.writeBuffer(this.res.displayParams, 0, new Uint8Array(buf));

    const texView = this.ctx.getCurrentTexture().createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: texView,
          clearValue: { r: 0.027, g: 0.043, b: 0.071, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    pass.setPipeline(this.displayPipeline);
    pass.setBindGroup(0, this.dyeReadIsA ? this.res.displayBgA : this.res.displayBgB);
    pass.draw(3, 1);
    pass.end();

    if (this.particlesEnabled) {
      const pdBuf = new ArrayBuffer(16);
      new Uint32Array(pdBuf, 0, 2).set([this.grid.width, this.grid.height]);
      new Float32Array(pdBuf, 8, 2).set([viewWidth, viewHeight]);
      this.device.queue.writeBuffer(this.res.particleDisplayParams, 0, new Uint8Array(pdBuf));
      const pPass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: texView,
            loadOp: 'load',
            storeOp: 'store',
          },
        ],
      });
      pPass.setPipeline(this.particleRenderPipeline);
      pPass.setBindGroup(0, this.res.particleRenderBg);
      pPass.draw(6, PARTICLE_COUNT);
      pPass.end();
    }
  }

  private resizeDisplay(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssWidth = Math.max(1, Math.round(rect.width || window.innerWidth));
    const cssHeight = Math.max(1, Math.round(rect.height || window.innerHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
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
    this.ctx.configure({ device: this.device, format: this.format, alphaMode: 'opaque' });
  }

  private syncMask(force = false): void {
    const catchUpPrev = !this.maskDirty && !force && this.prevMaskStale && !this.paused;
    if (!this.maskDirty && !force && !catchUpPrev) return;
    const { width, height } = this.grid;
    const safe = this.safe;

    this.prevMask.set(this.uploadedMask);
    if (catchUpPrev) {
      for (let cell = 0; cell < width * height; cell += 1) {
        if (this.currMask[cell] !== 0) this.maskWords[cell] |= 2;
        else this.maskWords[cell] &= ~2;
      }
      this.device.queue.writeBuffer(this.res.maskBuf, 0, this.maskWords);
      this.prevMaskStale = false;
      if (this.maskStats.maskIoUDelta !== 0) {
        this.maskStats = {
          ...this.maskStats,
          maskIoUDelta: 0,
          updatedAtMs: performance.now(),
        };
      }
      return;
    }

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

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const cell = y * width + x;
        const solid = this.currMask[cell] !== 0;
        const prev = this.prevMask[cell] !== 0;
        const inSafe = x >= safe.minX && x <= safe.maxX && y >= safe.minY && y <= safe.maxY;
        const base = this.baselineMask !== null && this.baselineMask[cell] !== 0;

        this.maskWords[cell] =
          (solid ? 1 : 0) | (prev ? 2 : 0) | (inSafe ? 4 : 0) | (base ? 8 : 0);

        const iOff = cell * 8;
        this.ibb0Words[cell] =
          this.currIbb[iOff] |
          (this.currIbb[iOff + 1] << 8) |
          (this.currIbb[iOff + 2] << 16) |
          (this.currIbb[iOff + 3] << 24);
        this.ibb1Words[cell] =
          this.currIbb[iOff + 4] |
          (this.currIbb[iOff + 5] << 8) |
          (this.currIbb[iOff + 6] << 16) |
          (this.currIbb[iOff + 7] << 24);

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

    this.device.queue.writeBuffer(this.res.maskBuf, 0, this.maskWords);
    this.device.queue.writeBuffer(this.res.ibb0Buf, 0, this.ibb0Words);
    this.device.queue.writeBuffer(this.res.ibb1Buf, 0, this.ibb1Words);

    this.uploadedMask.set(this.currMask);
    this.maskDirty = false;
    this.prevMaskStale = intersection < union;
    this.solidBounds = area > 0 ? { minX, maxX, minY, maxY } : { minX: 0, maxX: -1, minY: 0, maxY: -1 };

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
    this.maskStats = this.pendingStats ?? computedStats;
    this.pendingStats = null;

    if (this.resetSettlingOnMask) {
      this.settleSteps = 0;
      this.forceGeneration += 1;
      this.settledHistory = [];
      this.recentForces = [];
      this.forceTrace = [];
    }
    this.macroCopyDirty = true;
    this.resetSettlingOnMask = true;

    if (this.perturbArmPending) {
      this.perturbArmPending = false;
      this.armPerturbation();
    }
  }

  private uploadGhostOverlay(): void {
    const total = this.grid.width * this.grid.height;
    const baseline = this.baselineMask;
    for (let cell = 0; cell < total; cell += 1) {
      if (baseline !== null && baseline[cell] !== 0) this.maskWords[cell] |= 8;
      else this.maskWords[cell] &= ~8;
    }
    this.device.queue.writeBuffer(this.res.maskBuf, 0, this.maskWords);
  }

  private computeSurfaceCpFromCache(): SurfaceCpPoint[] {
    const { minX, maxX, minY, maxY } = this.solidBounds;
    if (maxX <= minX || maxY < minY) return [];
    const { width, height } = this.grid;
    const x0 = Math.max(0, minX);
    const x1 = Math.min(width - 1, maxX);
    const y0 = Math.max(0, minY - 2);
    const y1 = Math.min(height - 1, maxY + 2);
    const m = this.latestMacroCopy;
    const rx = Math.max(0, width - 24);
    const rhoRef =
      0.5 *
      (m[(Math.min(height - 1, 10) * width + rx) * 4] +
        m[(Math.max(0, height - 11) * width + rx) * 4]);
    const qDyn = Math.max(0.5 * this.inletSpeed * this.inletSpeed, 1e-5);
    const spanX = Math.max(1, x1 - x0);
    const targetCols = Math.min(x1 - x0 + 1, 40);
    const points: SurfaceCpPoint[] = [];
    const features: SurfaceFeaturePoint[] = [];
    let bestStag: SurfaceFeaturePoint | null = null;
    let prevUxUpper: number | null = null;
    let prevUxLower: number | null = null;
    let upperSep = false;
    let lowerSep = false;

    for (let s = 0; s < targetCols; s += 1) {
      const gx = x0 + Math.round((s / Math.max(1, targetCols - 1)) * spanX);
      const xNorm = (gx - x0) / spanX;
      let colMinY = height;
      let colMaxY = -1;
      for (let gy = Math.max(0, minY); gy <= Math.min(height - 1, maxY); gy += 1) {
        if (this.currMask[gy * width + gx] !== 0) {
          if (gy < colMinY) colMinY = gy;
          if (gy > colMaxY) colMaxY = gy;
        }
      }
      if (colMaxY < colMinY) continue;
      let cpUpper: number | null = null;
      let cpLower: number | null = null;
      const uy = colMaxY + 1;
      if (uy <= y1 && this.currMask[uy * width + gx] === 0) {
        const idx = (uy * width + gx) * 4;
        cpUpper = (m[idx] - rhoRef) / 3 / qDyn;
        const ux = m[idx + 1];
        if (!bestStag || cpUpper > bestStag.cp) {
          bestStag = { xNorm, yNorm: uy / Math.max(height - 1, 1), gridX: gx, gridY: uy, cp: cpUpper, kind: 'stagnation' };
        }
        if (xNorm > 0.12 && xNorm < 0.96 && !upperSep && prevUxUpper !== null && prevUxUpper > 0 && ux <= 0) {
          upperSep = true;
          features.push({ xNorm, yNorm: uy / Math.max(height - 1, 1), gridX: gx, gridY: uy, cp: cpUpper, kind: 'separation' });
        }
        prevUxUpper = ux;
      }
      const ly = colMinY - 1;
      if (ly >= y0 && this.currMask[ly * width + gx] === 0) {
        const idx = (ly * width + gx) * 4;
        cpLower = (m[idx] - rhoRef) / 3 / qDyn;
        const ux = m[idx + 1];
        if (!bestStag || cpLower > bestStag.cp) {
          bestStag = { xNorm, yNorm: ly / Math.max(height - 1, 1), gridX: gx, gridY: ly, cp: cpLower, kind: 'stagnation' };
        }
        if (xNorm > 0.12 && xNorm < 0.96 && !lowerSep && prevUxLower !== null && prevUxLower > 0 && ux <= 0) {
          lowerSep = true;
          features.push({ xNorm, yNorm: ly / Math.max(height - 1, 1), gridX: gx, gridY: ly, cp: cpLower, kind: 'separation' });
        }
        prevUxLower = ux;
      }
      points.push({ xNorm, cpUpper, cpLower });
    }
    this.latestSurfaceFeatures = bestStag ? [bestStag, ...features] : features;
    return points;
  }

  private computeWakeRakeFromCache(): WakeRakeProfile | null {
    if (!this.wakeRakeEnabled || this.maskStats.areaPx === 0) return null;
    const { width, height } = this.grid;
    const xCell = Math.max(1, Math.min(width - 20, Math.round(this.wakeRakeXNorm * (width - 1))));
    const u0 = Math.max(this.inletSpeed, 1e-5);
    const front = Math.max(this.maskStats.frontalHeight, 1);
    const stride = height > 200 ? 2 : 1;
    const samples: WakeRakeSample[] = [];
    const fluidRatios: number[] = [];

    for (let y = 0; y < height; y += stride) {
      const solid = this.currMask[y * width + xCell] !== 0;
      const uxRatio = solid ? 0 : this.latestMacroCopy[(y * width + xCell) * 4 + 1] / u0;
      samples.push({ yNorm: y / Math.max(height - 1, 1), uxRatio });
      if (!solid) fluidRatios.push(uxRatio);
    }

    let ueRatio = 1.0;
    if (fluidRatios.length >= 8) {
      const sorted = [...fluidRatios].sort((a, b) => a - b);
      ueRatio = Math.max(1.0, sorted[Math.floor(sorted.length * 0.9)]);
    }
    let momentumDeficit = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const r = Math.max(0, Math.min(1, samples[i].uxRatio / ueRatio));
      momentumDeficit += r * (1 - r) * stride;
    }

    const cdWake =
      this.inletSpeed > 1e-5 ? (2 / front) * ueRatio * ueRatio * momentumDeficit : 0;
    return {
      enabled: true,
      xNorm: xCell / Math.max(width - 1, 1),
      xCell,
      cdWake,
      samples,
    };
  }

  private emitTelemetry(now: number): void {
    if (!this.onTelemetry) return;
    if (now - this.lastEmitAt < 200) return;
    this.lastEmitAt = now;
    if (this.surfaceCpEnabled && this.maskStats.areaPx > 0) {
      this.latestSurfaceCp = this.computeSurfaceCpFromCache();
    } else if (this.maskStats.areaPx === 0) {
      this.latestSurfaceCp = [];
      this.latestSurfaceFeatures = [];
    }
    if (this.wakeRakeEnabled && this.maskStats.areaPx > 0) {
      this.latestWakeRake = this.computeWakeRakeFromCache();
    } else {
      this.latestWakeRake = null;
    }
    this.onTelemetry(this.getSnapshot());
  }
}
