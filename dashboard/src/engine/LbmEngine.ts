import {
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
import type { ISolverBackend } from './SolverBackend';
import { evaluateTelemetryState, type SettledForceSample } from './telemetryState';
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
import { ForceReducer, type AsyncForceSample, type ForceReadback } from './ForceReducer';
import {
  createCylinderGeometry,
  createEmptyMask,
  createNacaAirfoilGeometry,
  createPlateGeometry,
  safeZoneFor,
  stampDisc,
  stampDiscValue,
  type BodyPlacement,
  type SafeZone,
} from './presets';
import lbmStepFrag from './shaders/lbmStep.frag.glsl?raw';
import dyeAdvectFrag from './shaders/dyeAdvect.frag.glsl?raw';
import displayFrag from './shaders/display.frag.glsl?raw';
import fullscreenVert from './shaders/fullscreen.vert.glsl?raw';
import particleStepFrag from './shaders/particleStep.frag.glsl?raw';
import particleDrawVert from './shaders/particleDraw.vert.glsl?raw';
import particleDrawFrag from './shaders/particleDraw.frag.glsl?raw';

const PARTICLE_COLS = 64;
const PARTICLE_ROWS = 32;
const PARTICLE_COUNT = PARTICLE_COLS * PARTICLE_ROWS;

export interface LbmEngineOptions {
  readonly gl: WebGL2RenderingContext;
  readonly canvas: HTMLCanvasElement;
  readonly grid: GridSize;
  readonly lesMode?: LesMode;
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
  readonly ibbTex0: WebGLTexture;
  readonly ibbTex1: WebGLTexture;
  readonly displayMaskTex: WebGLTexture;
  readonly videoTex: WebGLTexture;
  readonly dyeA: WebGLTexture;
  readonly dyeB: WebGLTexture;
  readonly fboA: WebGLFramebuffer;
  readonly fboB: WebGLFramebuffer;
  readonly dyeFboA: WebGLFramebuffer;
  readonly dyeFboB: WebGLFramebuffer;
  readonly particleA: WebGLTexture;
  readonly particleB: WebGLTexture;
  readonly particleFboA: WebGLFramebuffer;
  readonly particleFboB: WebGLFramebuffer;
  readonly reducer: ForceReducer;
}

const SUBSTEP_LADDER = [8, 10, 12, 14] as const;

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

interface FrameBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

/**
 * WebGL2 D2Q9 engine implementing ISolverBackend (WebGL2MrtBackend).
 *
 * Owns the 3+1 MRT ping-pong, mask/IBB uploads, dye rake, display pass, force
 * reduction, adaptive substep governor, the rolling settled telemetry window,
 * Baseline A ghost storage, and the CPU-side mask manipulation used by the draw
 * and trim brushes.
 */
export class LbmEngine implements ISolverBackend {
  readonly kind: SolverBackendKind = 'webgl2-mrt';
  private readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement;
  private readonly onTelemetry?: (snapshot: EngineSnapshot) => void;

  private readonly stepProgram: ReturnType<typeof createGlProgram>;
  private readonly dyeProgram: ReturnType<typeof createGlProgram>;
  private readonly displayProgram: ReturnType<typeof createGlProgram>;
  private readonly particleStepProgram: ReturnType<typeof createGlProgram>;
  private readonly particleDrawProgram: ReturnType<typeof createGlProgram>;
  private readonly vao: WebGLVertexArrayObject;
  private readonly particleVao: WebGLVertexArrayObject;

  private res: SimResources;
  private safe: SafeZone;
  private grid: GridSize;

  private currMask: Uint8Array;
  private uploadedMask: Uint8Array;
  private prevMask: Uint8Array;
  private maskRgba: Uint8Array;
  private currIbb: Uint8Array;
  private ibbRgba0: Uint8Array;
  private ibbRgba1: Uint8Array;
  /** Display-only RGBA8: R = blurred solid coverage, A = blurred Baseline A. */
  private displayMaskRgba: Uint8Array;
  private blurScratch: Float32Array;
  private maskDirty = true;
  private prevMaskStale = false;
  private lastStatsFromVision = false;
  private resetSettlingOnMask = true;
  private pendingStats: MaskStats | null = null;
  private maskStats: MaskStats = EMPTY_STATS;
  private videoActive = false;

  private readIsA = true;
  private dyeReadIsA = true;
  private particleReadIsA = true;
  private particleInitPending = true;
  private force: ForceReadback = { fx: 0, fy: 0, nuTurbSum: 0, nuTurbMax: 0 };
  private forceHistory: ForceReadback[] = [];
  private settledHistory: SettledForceSample[] = [];
  private recentForces: LiveForcePoint[] = [];
  private forceTrace: ForceTraceSample[] = [];
  private traceEnabled = false;
  /** Pinned Baseline A silhouette (row 0 = lattice bottom); alpha in MaskTex. */
  private baselineMask: Uint8Array | null = null;
  private solidBounds: FrameBounds = { minX: 0, maxX: -1, minY: 0, maxY: -1 };
  private surfaceCpEnabled = false;
  private latestSurfaceCp: SurfaceCpPoint[] = [];
  private latestSurfaceFeatures: SurfaceFeaturePoint[] = [];
  private wakeRakeEnabled = false;
  private wakeRakeXNorm = 0.55;
  private latestWakeRake: WakeRakeProfile | null = null;
  private readonly probeBuffer = new Float32Array(36);
  private readonly refRhoBuffer = new Float32Array(4);
  private wakeColumnBuffer = new Float32Array(192 * 4);

  private lesMode: LesMode;
  private wallMode: WallMode = 'curved-ibb';
  private smagorinskyCs: number = PHYSICS.smagorinskyCs;
  private mrtEnabled = true;
  private particlesEnabled = false;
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
  private substeps = 10;
  private warmupFrames = 0;
  private lowFpsStreak = 0;
  private highFpsStreak = 0;
  private hadSyncProbeThisFrame = false;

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
  private readonly resizeObserver: ResizeObserver | null = null;

  constructor(options: LbmEngineOptions) {
    this.gl = options.gl;
    this.canvas = options.canvas;
    this.grid = options.grid;
    this.onTelemetry = options.onTelemetry;
    this.lesMode =
      options.lesMode ??
      (options.smagorinskyEnabled === undefined
        ? 'auto'
        : options.smagorinskyEnabled
          ? 'on'
          : 'off');
    this.fixedSubsteps = options.fixedSubsteps ?? null;
    this.substeps = this.fixedSubsteps ?? 10;
    this.safe = safeZoneFor(options.grid);

    this.stepProgram = createGlProgram(this.gl, fullscreenVert, lbmStepFrag, 'lbmStep');
    this.dyeProgram = createGlProgram(this.gl, fullscreenVert, dyeAdvectFrag, 'dyeAdvect');
    this.displayProgram = createGlProgram(this.gl, fullscreenVert, displayFrag, 'display');
    this.particleStepProgram = createGlProgram(
      this.gl,
      fullscreenVert,
      particleStepFrag,
      'particleStep',
    );
    this.particleDrawProgram = createGlProgram(
      this.gl,
      particleDrawVert,
      particleDrawFrag,
      'particleDraw',
    );
    this.vao = createFullscreenVao(this.gl);
    const pVao = this.gl.createVertexArray();
    if (!pVao) throw new Error('gl.createVertexArray() returned null for particles');
    this.particleVao = pVao;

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
    this.maskRgba = new Uint8Array(total * 4);
    this.currIbb = new Uint8Array(total * 8).fill(128);
    this.ibbRgba0 = new Uint8Array(total * 4).fill(128);
    this.ibbRgba1 = new Uint8Array(total * 4).fill(128);
    this.displayMaskRgba = new Uint8Array(total * 4);
    this.blurScratch = new Float32Array(total);
    this.wakeColumnBuffer = new Float32Array(this.grid.height * 4);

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
    const ibbTex0 = createMaskTexture(gl, grid.width, grid.height);
    const ibbTex1 = createMaskTexture(gl, grid.width, grid.height);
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

    const particleA = createFloatTexture(gl, PARTICLE_COLS, PARTICLE_ROWS);
    const particleB = createFloatTexture(gl, PARTICLE_COLS, PARTICLE_ROWS);
    const particleFboA = createFramebuffer(gl, [particleA], PARTICLE_COLS, PARTICLE_ROWS);
    const particleFboB = createFramebuffer(gl, [particleB], PARTICLE_COLS, PARTICLE_ROWS);
    if (!particleFboA.complete || !particleFboB.complete) {
      throw new Error('Particle FBOs are incomplete; RGBA32F is not renderable');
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
      ibbTex0,
      ibbTex1,
      displayMaskTex,
      videoTex,
      dyeA,
      dyeB,
      fboA: fboA.framebuffer,
      fboB: fboB.framebuffer,
      dyeFboA: dyeFboA.framebuffer,
      dyeFboB: dyeFboB.framebuffer,
      particleA,
      particleB,
      particleFboA: particleFboA.framebuffer,
      particleFboB: particleFboB.framebuffer,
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
    gl.deleteTexture(res.ibbTex0);
    gl.deleteTexture(res.ibbTex1);
    gl.deleteTexture(res.displayMaskTex);
    gl.deleteTexture(res.videoTex);
    gl.deleteTexture(res.dyeA);
    gl.deleteTexture(res.dyeB);
    gl.deleteTexture(res.particleA);
    gl.deleteTexture(res.particleB);
    gl.deleteFramebuffer(res.fboA);
    gl.deleteFramebuffer(res.fboB);
    gl.deleteFramebuffer(res.dyeFboA);
    gl.deleteFramebuffer(res.dyeFboB);
    gl.deleteFramebuffer(res.particleFboA);
    gl.deleteFramebuffer(res.particleFboB);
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
    this.particleReadIsA = true;
    this.particleInitPending = true;
    this.steps = 0;
    this.settleSteps = 0;
    this.frameCounter = 0;
    this.lowFpsStreak = 0;
    this.highFpsStreak = 0;
    this.force = { fx: 0, fy: 0, nuTurbSum: 0, nuTurbMax: 0 };
    this.forceHistory = [];
    this.settledHistory = [];
    this.recentForces = [];
    this.forceTrace = [];
    this.latestSurfaceCp = [];
    this.latestSurfaceFeatures = [];
    this.latestWakeRake = null;
    this.armPerturbation();
    this.res.reducer.reset();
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

  setInletSpeed(speed: number): void {
    this.inletSpeed = Math.max(0.0, Math.min(0.22, speed));
    this.settleSteps = 0;
    this.settledHistory = [];
    this.recentForces = [];
    this.res.reducer.reset();
    this.armPerturbation();
  }

  setTau0(tau: number): void {
    this.tau0 = Math.max(PHYSICS.tauFloor, Math.min(0.9, tau));
    this.settleSteps = 0;
    this.settledHistory = [];
    this.recentForces = [];
    this.res.reducer.reset();
    this.armPerturbation();
  }

  setLesMode(mode: LesMode): void {
    this.lesMode = mode;
    this.settleSteps = 0;
    this.settledHistory = [];
    this.recentForces = [];
    this.res.reducer.reset();
  }

  setWallMode(mode: WallMode): void {
    this.wallMode = mode;
    this.settleSteps = 0;
    this.settledHistory = [];
    this.recentForces = [];
    this.res.reducer.reset();
  }

  setWakeRake(enabled: boolean, xNorm?: number): void {
    this.wakeRakeEnabled = enabled;
    if (xNorm !== undefined) {
      this.wakeRakeXNorm = Math.max(0.15, Math.min(0.92, xNorm));
    }
    if (!enabled) {
      this.latestWakeRake = null;
    } else {
      this.latestWakeRake = this.computeWakeRake();
    }
  }

  setSmagorinskyCs(cs: number): void {
    this.smagorinskyCs = Math.max(0.08, Math.min(0.24, cs));
    this.settleSteps = 0;
    this.settledHistory = [];
    this.recentForces = [];
    this.res.reducer.reset();
  }

  setSmagorinskyEnabled(enabled: boolean): void {
    this.setLesMode(enabled ? 'on' : 'off');
  }

  setMrtEnabled(enabled: boolean): void {
    this.mrtEnabled = enabled;
    this.settleSteps = 0;
    this.settledHistory = [];
    this.recentForces = [];
    this.res.reducer.reset();
  }

  setParticlesEnabled(enabled: boolean): void {
    if (enabled && !this.particlesEnabled) {
      this.particleInitPending = true;
    }
    this.particlesEnabled = enabled;
  }

  setSurfaceCpEnabled(enabled: boolean): void {
    this.surfaceCpEnabled = enabled;
    if (enabled) {
      this.latestSurfaceCp = this.computeSurfaceCp();
    }
  }

  /**
   * Samples a 3x3 patch from Tex2 at the pointer location to return real
   * local speed ratio, pressure coefficient c_p, and curl vorticity omega_z.
   */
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

    const gl = this.gl;
    const readFbo = this.readIsA ? this.res.fboA : this.res.fboB;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT2);
    gl.readPixels(cx - 1, cy - 1, 3, 3, gl.RGBA, gl.FLOAT, this.probeBuffer);
    gl.readPixels(Math.max(0, width - 24), 10, 1, 1, gl.RGBA, gl.FLOAT, this.refRhoBuffer);
    const rhoRefBot = this.refRhoBuffer[1];
    gl.readPixels(
      Math.max(0, width - 24),
      Math.max(0, height - 11),
      1,
      1,
      gl.RGBA,
      gl.FLOAT,
      this.refRhoBuffer,
    );
    const rhoRef = 0.5 * (rhoRefBot + this.refRhoBuffer[1]);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);

    this.hadSyncProbeThisFrame = true;
    const b = this.probeBuffer;
    const rho = b[17];
    const ux = b[18];
    const uy = b[19];
    const uyLeft = b[15];
    const uyRight = b[23];
    const uxBottom = b[6];
    const uxTop = b[30];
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

  setGrid(grid: GridSize): void {
    if (grid.width === this.grid.width && grid.height === this.grid.height) return;

    const previousMask = this.currMask;
    const previousGrid = this.grid;
    const previousRes = this.res;
    const hadMask = previousMask.some((value) => value !== 0);

    // Allocate replacement GPU resources before disposing old ones so allocation
    // failure leaves the active grid intact.
    const nextRes = this.createResources(grid);
    this.disposeResources(previousRes);
    this.res = nextRes;

    this.grid = grid;
    this.safe = safeZoneFor(grid);
    const total = grid.width * grid.height;
    this.currMask = new Uint8Array(total);
    this.uploadedMask = new Uint8Array(total);
    this.prevMask = new Uint8Array(total);
    this.maskRgba = new Uint8Array(total * 4);
    this.currIbb = new Uint8Array(total * 8).fill(128);
    this.ibbRgba0 = new Uint8Array(total * 4).fill(128);
    this.ibbRgba1 = new Uint8Array(total * 4).fill(128);
    this.displayMaskRgba = new Uint8Array(total * 4);
    this.blurScratch = new Float32Array(total);
    this.wakeColumnBuffer = new Float32Array(grid.height * 4);
    this.maskStats = EMPTY_STATS;
    this.baselineMask = null;
    this.maskDirty = true;
    this.prevMaskStale = false;
    this.lastStatsFromVision = false;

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
    this.resetFields();
    this.warmupFrames = 0;
  }

  getGrid(): GridSize {
    return this.grid;
  }

  /** Replace the whole mask (row 0 = lattice bottom). */
  setMask(
    mask: Uint8Array,
    options: {
      readonly stats?: MaskStats;
      readonly resetSettling?: boolean;
      readonly ibb?: Uint8Array;
    } = {},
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
    // Vision frames arrive every frame with their own stats; only discrete mask
    // edits should (re)arm the startup perturbation.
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

  perturbWake(): void {
    this.armPerturbation();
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
    // The repainted cells no longer describe the old wall: reset their Bouzidi
    // fraction to the centred value instead of keeping stale reflection offsets.
    stampDiscValue(this.currIbb, this.grid, this.safe, x, y, this.brushRadius, 128);
    this.maskDirty = true;
    this.pendingStats = null;
    this.resetSettlingOnMask = true;
    this.perturbArmPending = true;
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
      pboAsync: this.res.reducer.isAsyncPbo(),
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
    const nu0 = (Math.max(this.tau0, PHYSICS.tauFloor) - 0.5) / 3;
    const samples = this.forceTrace;
    const chord = Math.max(this.maskStats.chordLength, 1);

    // Recover the actual readback spacing from the full trace, then fall back to the
    // configured cadence if fewer than two samples exist.
    let sampleIntervalSteps = 0;
    if (samples.length >= 2) {
      const diffs: number[] = [];
      for (let index = 1; index < samples.length; index += 1) {
        const d = samples[index].steps - samples[index - 1].steps;
        if (d > 0) diffs.push(d);
      }
      if (diffs.length > 0) {
        diffs.sort((a, b) => a - b);
        sampleIntervalSteps = diffs[Math.floor(diffs.length / 2)];
      }
    }
    if (!(sampleIntervalSteps > 0)) {
      sampleIntervalSteps = this.substeps * PHYSICS.fallbackForceIntervalFrames;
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

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('resize', this.handleWindowResize);
    this.resizeObserver?.disconnect();
    if (this.rafHandle !== null) {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    this.disposeResources(this.res);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteVertexArray(this.particleVao);
    this.gl.deleteProgram(this.stepProgram.program);
    this.gl.deleteProgram(this.dyeProgram.program);
    this.gl.deleteProgram(this.displayProgram.program);
    this.gl.deleteProgram(this.particleStepProgram.program);
    this.gl.deleteProgram(this.particleDrawProgram.program);
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    this.gl.useProgram(null);
  }

  // ---------------------------------------------------------------- internals

  private frame = (now: number): void => {
    if (this.destroyed) return;

    const dt = now - this.lastFrameAt;
    this.lastFrameAt = now;
    // Ignore severe single-frame outliers (tab switch or manual synchronous probe readback)
    // so transient stalls never lock the bidirectional governor to a low substep rung.
    if (dt > 0 && dt < 45 && !this.hadSyncProbeThisFrame) {
      this.frameTimes.push(dt);
      if (this.frameTimes.length > 30) this.frameTimes.shift();
    }
    this.hadSyncProbeThisFrame = false;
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
    if (this.particlesEnabled) this.drawParticles();
    this.emitTelemetry(now);
    this.rafHandle = requestAnimationFrame(this.frame);
  };

  private governSubsteps(meanFrameMs: number): void {
    this.warmupFrames += 1;
    if (this.warmupFrames < 45 || this.fixedSubsteps !== null) return;

    const index = SUBSTEP_LADDER.indexOf(this.substeps as (typeof SUBSTEP_LADDER)[number]);
    if (index === -1) return;

    if (meanFrameMs > 30.0) {
      this.lowFpsStreak += 1;
      this.highFpsStreak = 0;
      if (this.lowFpsStreak >= 3 && index > 0) {
        this.substeps = SUBSTEP_LADDER[index - 1];
        this.frameTimes = [];
        this.lowFpsStreak = 0;
      }
    } else if (meanFrameMs < 13.5 && this.frameTimes.length >= 20) {
      this.highFpsStreak += 1;
      this.lowFpsStreak = 0;
      if (this.highFpsStreak >= 45 && index < SUBSTEP_LADDER.length - 1) {
        this.substeps = SUBSTEP_LADDER[index + 1];
        this.frameTimes = [];
        this.highFpsStreak = 0;
      }
    } else {
      this.lowFpsStreak = 0;
      this.highFpsStreak = 0;
    }
  }

  private runSimulation(): void {
    const substeps = this.substeps;
    const interval = this.res.reducer.isAsyncPbo()
      ? PHYSICS.forceIntervalFrames
      : PHYSICS.fallbackForceIntervalFrames;
    const doForce = this.frameCounter % interval === 0 && this.maskStats.areaPx > 0;

    // Drain completed async PBO readback without stalling the GPU pipeline.
    const completed = this.res.reducer.poll();
    if (completed) this.consumeForceSample(completed);

    for (let step = 0; step < substeps; step += 1) {
      const last = step === substeps - 1;
      this.stepLattice(doForce && last);
    }

    if (doForce) {
      const immediate = this.res.reducer.submit(this.res.forceTex, this.steps + substeps, {
        settleSteps: this.settleSteps + substeps,
        inletSpeed: this.inletSpeed,
        chord: Math.max(this.maskStats.chordLength, 1),
        front: Math.max(this.maskStats.frontalHeight, 1),
      });
      if (immediate) this.consumeForceSample(immediate);
    }

    this.advectDye(substeps);
    if (this.particlesEnabled) this.stepParticles(substeps);
    this.steps += substeps;
    this.settleSteps += substeps;
    this.frameCounter += 1;
  }

  private consumeForceSample(sample: AsyncForceSample): void {
    this.force = {
      fx: sample.fx,
      fy: sample.fy,
      nuTurbSum: sample.nuTurbSum,
      nuTurbMax: sample.nuTurbMax,
    };
    this.forceHistory.push(this.force);
    if (this.forceHistory.length > 12) this.forceHistory.shift();

    const stats = this.maskStats;
    if (stats.areaPx > 0) {
      const u0 = sample.meta?.inletSpeed ?? this.inletSpeed;
      const front = sample.meta?.front ?? Math.max(stats.frontalHeight, 1);
      const chord = sample.meta?.chord ?? Math.max(stats.chordLength, 1);
      const sampleSettleSteps = sample.meta?.settleSteps ?? this.settleSteps;
      const q = 0.5 * u0 * u0;
      const hasFlow = q > 1e-10;
      const cd = hasFlow ? sample.fx / (q * front) : 0;
      const cl = hasFlow ? sample.fy / (q * chord) : 0;
      const convectiveTime = (sampleSettleSteps * u0) / chord;

      this.recentForces.push({
        steps: sample.steps,
        cd,
        cl,
        convectiveTime,
      });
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
        while (this.settledHistory.length > 360) {
          this.settledHistory.shift();
        }
      }
    }
  }

  private rampSpeed(): number {
    const progress = Math.min(1, this.steps / Math.max(PHYSICS.inletRampSteps, 200));
    const smoothRamp = 0.5 * (1 - Math.cos(Math.PI * progress));
    return this.inletSpeed * smoothRamp;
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
    bindTexture(gl, this.stepProgram, 'uIbbTex0', 4, res.ibbTex0);
    bindTexture(gl, this.stepProgram, 'uIbbTex1', 5, res.ibbTex1);

    const perturbRel = this.steps - this.perturbStartStep;
    const perturb =
      perturbRel >= 0 && perturbRel < this.perturbSpanSteps
        ? 0.025 *
          this.inletSpeed *
          Math.sin((Math.PI * perturbRel) / Math.max(this.perturbSpanSteps, 1))
        : 0;
    gl.uniform2f(uniform(this.stepProgram, 'uGridSize'), width, height);
    gl.uniform1f(uniform(this.stepProgram, 'uInletSpeed'), this.rampSpeed());
    gl.uniform1f(uniform(this.stepProgram, 'uPerturb'), perturb);
    gl.uniform1f(uniform(this.stepProgram, 'uTau0'), this.tau0);
    gl.uniform1f(
      uniform(this.stepProgram, 'uSmagorinsky'),
      this.effectiveSmagorinsky() ? 1 : 0,
    );
    gl.uniform1f(uniform(this.stepProgram, 'uSmagorinskyCs'), this.smagorinskyCs);
    gl.uniform1f(uniform(this.stepProgram, 'uMrt'), this.mrtEnabled ? 1 : 0);
    gl.uniform1f(
      uniform(this.stepProgram, 'uIbb'),
      this.wallMode === 'curved-ibb' ? 1 : 0,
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

  private stepParticles(substeps: number): void {
    const gl = this.gl;
    const res = this.res;
    const write = this.particleReadIsA ? res.particleFboB : res.particleFboA;
    const readPart = this.particleReadIsA ? res.particleA : res.particleB;
    const velocity = this.readIsA ? res.tex2A : res.tex2B;

    gl.bindFramebuffer(gl.FRAMEBUFFER, write);
    gl.viewport(0, 0, PARTICLE_COLS, PARTICLE_ROWS);
    gl.useProgram(this.particleStepProgram.program);

    bindTexture(gl, this.particleStepProgram, 'uParticles', 0, readPart);
    bindTexture(gl, this.particleStepProgram, 'uTex2', 1, velocity);
    bindTexture(gl, this.particleStepProgram, 'uMaskTex', 2, res.maskTex);

    gl.uniform2f(uniform(this.particleStepProgram, 'uGridSize'), this.grid.width, this.grid.height);
    gl.uniform1f(uniform(this.particleStepProgram, 'uDt'), substeps);
    gl.uniform1f(uniform(this.particleStepProgram, 'uInit'), this.particleInitPending ? 1 : 0);
    gl.uniform1f(uniform(this.particleStepProgram, 'uFrame'), this.frameCounter);

    drawFullscreen(gl, this.vao);
    this.particleReadIsA = !this.particleReadIsA;
    this.particleInitPending = false;
  }

  private drawParticles(): void {
    const gl = this.gl;
    const res = this.res;
    const particles = this.particleReadIsA ? res.particleA : res.particleB;
    const velocity = this.readIsA ? res.tex2A : res.tex2B;
    const viewWidth = this.displayWidth || this.canvas.width;
    const viewHeight = this.displayHeight || this.canvas.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, viewWidth, viewHeight);
    gl.useProgram(this.particleDrawProgram.program);

    bindTexture(gl, this.particleDrawProgram, 'uParticles', 0, particles);
    bindTexture(gl, this.particleDrawProgram, 'uTex2', 1, velocity);

    gl.uniform2f(uniform(this.particleDrawProgram, 'uGridSize'), this.grid.width, this.grid.height);
    gl.uniform2f(uniform(this.particleDrawProgram, 'uResolution'), viewWidth, viewHeight);
    gl.uniform1f(uniform(this.particleDrawProgram, 'uInletSpeed'), this.inletSpeed);
    gl.uniform1f(uniform(this.particleDrawProgram, 'uPointSize'), Math.max(2.2, 2.5 * dpr));

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.particleVao);
    gl.drawArrays(gl.POINTS, 0, PARTICLE_COUNT);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  private computeSurfaceCp(): SurfaceCpPoint[] {
    const { minX, maxX, minY, maxY } = this.solidBounds;
    if (maxX <= minX || maxY < minY) return [];
    const { width, height } = this.grid;
    const x0 = Math.max(0, minX);
    const x1 = Math.min(width - 1, maxX);
    const y0 = Math.max(0, minY - 2);
    const y1 = Math.min(height - 1, maxY + 2);
    const rw = x1 - x0 + 1;
    const rh = y1 - y0 + 1;
    if (rw < 3 || rh < 3) return [];

    const gl = this.gl;
    const readFbo = this.readIsA ? this.res.fboA : this.res.fboB;
    const patch = new Float32Array(rw * rh * 4);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT2);
    gl.readPixels(x0, y0, rw, rh, gl.RGBA, gl.FLOAT, patch);
    gl.readPixels(Math.max(0, width - 24), 10, 1, 1, gl.RGBA, gl.FLOAT, this.refRhoBuffer);
    const rhoBot = this.refRhoBuffer[1];
    gl.readPixels(
      Math.max(0, width - 24),
      Math.max(0, height - 11),
      1,
      1,
      gl.RGBA,
      gl.FLOAT,
      this.refRhoBuffer,
    );
    const rhoRef = 0.5 * (rhoBot + this.refRhoBuffer[1]);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);

    const qDyn = Math.max(0.5 * this.inletSpeed * this.inletSpeed, 1e-5);
    const spanX = Math.max(1, x1 - x0);
    const targetCols = Math.min(rw, 40);
    const points: SurfaceCpPoint[] = [];
    const features: SurfaceFeaturePoint[] = [];
    let bestStag: SurfaceFeaturePoint | null = null;
    let prevUxUpper: number | null = null;
    let prevUxLower: number | null = null;
    let upperSeparated = false;
    let lowerSeparated = false;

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
        const idxU = ((uy - y0) * rw + (gx - x0)) * 4;
        const rhoU = patch[idxU + 1];
        const uxU = patch[idxU + 2];
        cpUpper = (rhoU - rhoRef) / 3 / qDyn;
        if (!bestStag || cpUpper > bestStag.cp) {
          bestStag = { xNorm, yNorm: uy / Math.max(height - 1, 1), gridX: gx, gridY: uy, cp: cpUpper, kind: 'stagnation' };
        }
        if (xNorm > 0.12 && xNorm < 0.96 && !upperSeparated && prevUxUpper !== null && prevUxUpper > 0 && uxU <= 0) {
          upperSeparated = true;
          features.push({ xNorm, yNorm: uy / Math.max(height - 1, 1), gridX: gx, gridY: uy, cp: cpUpper, kind: 'separation' });
        }
        prevUxUpper = uxU;
      }
      const ly = colMinY - 1;
      if (ly >= y0 && this.currMask[ly * width + gx] === 0) {
        const idxL = ((ly - y0) * rw + (gx - x0)) * 4;
        const rhoL = patch[idxL + 1];
        const uxL = patch[idxL + 2];
        cpLower = (rhoL - rhoRef) / 3 / qDyn;
        if (!bestStag || cpLower > bestStag.cp) {
          bestStag = { xNorm, yNorm: ly / Math.max(height - 1, 1), gridX: gx, gridY: ly, cp: cpLower, kind: 'stagnation' };
        }
        if (xNorm > 0.12 && xNorm < 0.96 && !lowerSeparated && prevUxLower !== null && prevUxLower > 0 && uxL <= 0) {
          lowerSeparated = true;
          features.push({ xNorm, yNorm: ly / Math.max(height - 1, 1), gridX: gx, gridY: ly, cp: cpLower, kind: 'separation' });
        }
        prevUxLower = uxL;
      }
      points.push({ xNorm, cpUpper, cpLower });
    }
    this.latestSurfaceFeatures = bestStag ? [bestStag, ...features] : features;
    return points;
  }

  private computeWakeRake(): WakeRakeProfile | null {
    if (!this.wakeRakeEnabled || this.maskStats.areaPx === 0) return null;
    const { width, height } = this.grid;
    const xCell = Math.max(1, Math.min(width - 20, Math.round(this.wakeRakeXNorm * (width - 1))));
    const gl = this.gl;
    const readFbo = this.readIsA ? this.res.fboA : this.res.fboB;
    if (this.wakeColumnBuffer.length < height * 4) {
      this.wakeColumnBuffer = new Float32Array(height * 4);
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT2);
    gl.readPixels(xCell, 0, 1, height, gl.RGBA, gl.FLOAT, this.wakeColumnBuffer);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);

    const u0 = Math.max(this.inletSpeed, 1e-5);
    const front = Math.max(this.maskStats.frontalHeight, 1);
    const samples: WakeRakeSample[] = [];
    const fluidRatios: number[] = [];
    const stride = height > 200 ? 2 : 1;

    for (let y = 0; y < height; y += stride) {
      const solid = this.currMask[y * width + xCell] !== 0;
      const uxRatio = solid ? 0 : this.wakeColumnBuffer[y * 4 + 2] / u0;
      samples.push({ yNorm: y / Math.max(height - 1, 1), uxRatio });
      if (!solid) fluidRatios.push(uxRatio);
    }

    // Outer potential-flow reference u_e cancels confined-wall blockage speedup (integral u_x dy = H*u0).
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
    gl.uniform1f(uniform(this.displayProgram, 'uInletSpeed'), this.inletSpeed);
    gl.uniform1i(
      uniform(this.displayProgram, 'uView'),
      this.viewMode === 'velocity-wake' ? 1 : this.viewMode === 'pressure-cp' ? 2 : 0,
    );
    gl.uniform1f(uniform(this.displayProgram, 'uShowGrid'), this.showGrid ? 1 : 0);
    gl.uniform1f(uniform(this.displayProgram, 'uHasVideo'), this.videoActive ? 1 : 0);

    drawFullscreen(gl, this.vao);
  }

  private syncMask(force = false): void {
    const catchUpPrev = !this.maskDirty && !force && this.prevMaskStale && !this.paused;
    if (!this.maskDirty && !force && !catchUpPrev) return;
    const gl = this.gl;
    const res = this.res;
    const { width, height } = this.grid;
    const safe = this.safe;

    this.prevMask.set(this.uploadedMask);

    if (catchUpPrev) {
      const rgba = this.maskRgba;
      for (let cell = 0; cell < width * height; cell += 1) {
        rgba[cell * 4 + 1] = this.currMask[cell] !== 0 ? 255 : 0;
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
      this.prevMaskStale = false;
      if (!this.lastStatsFromVision && this.maskStats.maskIoUDelta !== 0) {
        this.maskStats = { ...this.maskStats, maskIoUDelta: 0 };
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

    const ibb0 = this.ibbRgba0;
    const ibb1 = this.ibbRgba1;
    const srcIbb = this.currIbb;
    for (let cell = 0; cell < width * height; cell += 1) {
      const iOff = cell * 8;
      const tOff = cell * 4;
      ibb0[tOff] = srcIbb[iOff];
      ibb0[tOff + 1] = srcIbb[iOff + 1];
      ibb0[tOff + 2] = srcIbb[iOff + 2];
      ibb0[tOff + 3] = srcIbb[iOff + 3];
      ibb1[tOff] = srcIbb[iOff + 4];
      ibb1[tOff + 1] = srcIbb[iOff + 5];
      ibb1[tOff + 2] = srcIbb[iOff + 6];
      ibb1[tOff + 3] = srcIbb[iOff + 7];
    }
    gl.bindTexture(gl.TEXTURE_2D, res.ibbTex0);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, ibb0);
    gl.bindTexture(gl.TEXTURE_2D, res.ibbTex1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, ibb1);
    gl.bindTexture(gl.TEXTURE_2D, null);

    this.uploadedMask.set(this.currMask);
    this.maskDirty = false;
    this.prevMaskStale = intersection < union;
    this.solidBounds = area > 0 ? { minX, maxX, minY, maxY } : { minX: 0, maxX: -1, minY: 0, maxY: -1 };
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
    this.lastStatsFromVision = this.pendingStats !== null;
    this.maskStats = this.pendingStats ?? computedStats;
    this.pendingStats = null;

    if (this.resetSettlingOnMask) {
      this.settleSteps = 0;
      this.forceHistory = [];
      this.settledHistory = [];
      this.recentForces = [];
      this.forceTrace = [];
    }
    this.resetSettlingOnMask = true;

    // Now that maskStats describes the new body, size the startup kick to the
    // real chord instead of the previous geometry's.
    if (this.perturbArmPending) {
      this.perturbArmPending = false;
      this.armPerturbation();
    }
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
    if (this.surfaceCpEnabled && this.maskStats.areaPx > 0) {
      this.latestSurfaceCp = this.computeSurfaceCp();
    } else if (this.maskStats.areaPx === 0) {
      this.latestSurfaceCp = [];
      this.latestSurfaceFeatures = [];
    }
    if (this.wakeRakeEnabled && this.maskStats.areaPx > 0) {
      this.latestWakeRake = this.computeWakeRake();
    } else {
      this.latestWakeRake = null;
    }
    this.onTelemetry(this.getSnapshot());
  }

  capturePngBlob(): Promise<Blob | null> {
    if (this.destroyed) return Promise.resolve(null);
    this.renderDisplay();
    if (this.particlesEnabled) this.drawParticles();
    return new Promise((resolve) => {
      this.canvas.toBlob((blob) => resolve(blob), 'image/png');
    });
  }
}

export const WebGL2MrtBackend = LbmEngine;
