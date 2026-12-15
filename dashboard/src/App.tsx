import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { FlowOverlay } from './components/FlowOverlay';
import { ForceTraceChart, type AnalysisTab } from './components/ForceTraceChart';
import { Icon } from './components/Icons';
import { LeftPanel, type LabPresetId } from './components/LeftPanel';
import { RightPanel } from './components/RightPanel';
import { TopBar, type StatusInfo } from './components/TopBar';
import { Workspace3D, type ShareParams3D } from './components3d/Workspace3D';
import { bootGlContext, type GlCapabilities } from './engine/glContext';
import { WebGL2MrtBackend } from './engine/LbmEngine';
import type { ISolverBackend, WebGpuSupportInfo } from './engine/SolverBackend';
import { probeWebGpuSupport, WebGpuLbmBackend } from './engine/WebGpuLbmBackend';
import {
  buildPolygonGeometry,
  parseAirfoilDat,
  parseSvgContour,
  type Point2D,
} from './engine/geometryImport';
import { cylinderDiameterFor, safeZoneFor, type BodyPlacement } from './engine/presets';
import { MaskPipeline } from './vision/MaskPipeline';
import {
  smoothSilhouette,
  type SmoothedSilhouette,
} from './vision/SilhouetteSmoothing';
import {
  createClipSource,
  createSyntheticDeskSource,
  openWebcamSource,
  type SyntheticFeedMode,
  type VisionFrameSource,
  type VisionSourceKind,
} from './vision/VideoSource';
import {
  GRID_PRESETS,
  PHYSICS,
  type BaselineA,
  type EngineSnapshot,
  type FlowProbe,
  type ForceTrace,
  type GridPresetId,
  type LesMode,
  type MaskMode,
  type SolverBackendKind,
  type SweepPoint,
  type ViewMode,
  type VisionTrace,
  type VisionTraceSample,
  type WallMode,
} from './types/simulation';
import type { TunnelMode } from './types/simulation3d';

declare global {
  interface Window {
    /** Debug-only bridge installed when the page is loaded with `?trace=forces`. */
    __aervexelTrace?: {
      readonly exportForceTrace: () => ForceTrace;
      readonly getSnapshot: () => EngineSnapshot;
    };
    /** Debug-only bridge installed when `?trace=vision` is requested. */
    __aervexelVision?: {
      readonly exportVisionTrace: () => VisionTrace;
    };
  }
}

type SceneId = 'cylinder' | 'airfoil' | 'plate' | 'desk' | 'webcam' | 'draw';
type VisionSceneId = 'desk' | 'webcam';

interface UrlOptions {
  readonly tunnelMode: TunnelMode;
  readonly scene: SceneId;
  readonly grid: GridPresetId;
  readonly view: ViewMode;
  readonly lesMode: LesMode;
  readonly wallMode: WallMode;
  readonly backend: SolverBackendKind;
  readonly smagorinskyCs: number;
  readonly inletSpeed: number;
  readonly tau0: number;
  readonly nacaCode: string;
  readonly plateAngle: number;
  readonly labPreset: LabPresetId | null;
  readonly substeps: number | null;
  readonly rawMask: boolean;
  readonly clip: string | null;
  readonly forceTrace: boolean;
  /** Debug-only hostile synthetic feed for the Day 3 vision stress test. */
  readonly feed: SyntheticFeedMode;
  /** Debug-only vision-trace bridge (`?trace=vision`). */
  readonly visionTrace: boolean;
  /** Safe-zone crop invariant; false only for the explicit `?crop=off` failure capture. */
  readonly crop: boolean;
  /** Debug-only cylinder diameter override for the Day 3 blockage control. */
  readonly cylinderDiameter: number | null;
  readonly bodyPlacement: BodyPlacement | null;
}

function readUrlOptions(): UrlOptions {
  const params = new URLSearchParams(window.location.search);
  const tunnelMode: TunnelMode = params.get('mode') === '3d' ? '3d' : '2d';
  const presetParam = params.get('preset') as LabPresetId | null;
  const presetDefaults: {
    scene?: SceneId;
    d?: number;
    u0?: number;
    tau?: number;
    naca?: string;
    aoa?: number;
    les?: LesMode;
  } =
    presetParam === 're-30'
      ? { scene: 'cylinder', d: 24, u0: 0.05, tau: 0.615, les: 'auto' }
      : presetParam === 're-100'
        ? { scene: 'cylinder', d: 18, u0: 0.055, tau: 0.528, les: 'auto' }
        : presetParam === 're-150'
          ? { scene: 'cylinder', d: 32, u0: 0.08, tau: 0.55, les: 'auto' }
          : presetParam === 'blockage-high'
            ? { scene: 'cylinder', d: 44, u0: 0.07, tau: 0.545, les: 'auto' }
            : presetParam === 'naca-stall'
              ? { scene: 'airfoil', naca: '2412', aoa: 14, u0: 0.08, tau: 0.54, les: 'auto' }
              : presetParam === 'bluff-vs-foil'
                ? { scene: 'airfoil', naca: '0012', aoa: 0, u0: 0.08, tau: 0.54, les: 'auto' }
                : {};

  const sceneParam = params.get('scene');
  let scene: SceneId = presetDefaults.scene ?? 'desk';
  if (sceneParam === 'cylinder') scene = 'cylinder';
  else if (sceneParam === 'airfoil') scene = 'airfoil';
  else if (sceneParam === 'plate') scene = 'plate';
  else if (sceneParam === 'webcam') scene = 'webcam';
  else if (sceneParam === 'draw' || sceneParam === 'empty') scene = 'draw';
  else if (sceneParam === 'desk') scene = 'desk';

  const gridParam = params.get('grid');
  const grid: GridPresetId =
    gridParam === 'fast'
      ? 'fast'
      : gridParam === 'fine'
        ? 'fine'
        : gridParam === 'ultra'
          ? 'ultra'
          : 'standard';
  const backendParam = params.get('backend');
  // Camera compositing only exists on the WebGL2 path, so a vision scene must
  // not boot the WebGPU backend.
  const backend: SolverBackendKind =
    backendParam === 'webgpu' && scene !== 'desk' && scene !== 'webcam' ? 'webgpu-compute' : 'webgl2-mrt';
  const wallParam = params.get('wall');
  const wallMode: WallMode = wallParam === 'bb' || wallParam === 'halfway' ? 'halfway-bb' : 'curved-ibb';
  const viewParam = params.get('view');
  const view: ViewMode =
    viewParam === 'velocity'
      ? 'velocity-wake'
      : viewParam === 'pressure'
        ? 'pressure-cp'
        : 'smoke-vorticity';
  const lesParam = params.get('les');
  const smagParam = params.get('smag');
  const lesMode: LesMode =
    lesParam === 'on'
      ? 'on'
      : lesParam === 'off'
        ? 'off'
        : lesParam === 'auto'
          ? 'auto'
          : smagParam === '1'
            ? 'on'
            : smagParam === '0'
              ? 'off'
              : (presetDefaults.les ?? 'auto');

  const csRaw = params.get('cs') !== null ? Number(params.get('cs')) : NaN;
  const smagorinskyCs =
    Number.isFinite(csRaw) && csRaw >= 0.08 && csRaw <= 0.24 ? csRaw : PHYSICS.smagorinskyCs;

  const u0Param = params.get('u0');
  const u0Raw = u0Param !== null ? Number(u0Param) : NaN;
  const inletSpeed =
    Number.isFinite(u0Raw) && u0Raw >= 0.0 && u0Raw <= 0.22
      ? u0Raw
      : (presetDefaults.u0 ?? PHYSICS.inletSpeed);

  const tauParam = params.get('tau');
  const tauRaw = tauParam !== null ? Number(tauParam) : NaN;
  const tau0 =
    Number.isFinite(tauRaw) && tauRaw >= PHYSICS.tauFloor && tauRaw <= 0.85
      ? tauRaw
      : (presetDefaults.tau ?? PHYSICS.baseTau0);

  const aoaParam = params.get('aoa');
  const aoaRaw = aoaParam !== null ? Number(aoaParam) : NaN;
  const plateAngle =
    Number.isFinite(aoaRaw) && aoaRaw >= -20 && aoaRaw <= 25
      ? Math.round(aoaRaw)
      : (presetDefaults.aoa ?? (scene === 'airfoil' ? 6 : 12));

  const nacaRaw = params.get('naca');
  const nacaCode = nacaRaw && /^[0-9]{4}$/.test(nacaRaw) ? nacaRaw : (presetDefaults.naca ?? '2412');

  const subRaw = params.get('sub') !== null ? Number(params.get('sub')) : NaN;
  const substeps =
    Number.isFinite(subRaw) && subRaw >= 1 && subRaw <= 16 ? Math.round(subRaw) : null;
  const dRaw = params.get('d') !== null ? Number(params.get('d')) : NaN;
  const cylinderDiameter =
    Number.isFinite(dRaw) && dRaw >= 8 && dRaw <= 96 ? Math.round(dRaw) : (presetDefaults.d ?? null);

  const cxParam = params.get('cx');
  const cyParam = params.get('cy');
  const cxRaw = cxParam !== null ? Number(cxParam) : NaN;
  const cyRaw = cyParam !== null ? Number(cyParam) : NaN;
  const bodyPlacement =
    Number.isFinite(cxRaw) && Number.isFinite(cyRaw) ? { cx: cxRaw, cy: cyRaw } : null;

  const traceFlags = new Set(
    (params.get('trace') ?? '')
      .split(',')
      .map((flag) => flag.trim())
      .filter(Boolean),
  );
  return {
    tunnelMode,
    scene,
    grid,
    view,
    lesMode,
    wallMode,
    backend,
    smagorinskyCs,
    inletSpeed,
    tau0,
    nacaCode,
    plateAngle,
    labPreset: presetParam,
    substeps,
    rawMask: params.get('mask') === 'raw',
    clip: params.get('clip'),
    forceTrace: traceFlags.has('forces'),
    feed:
      params.get('feed') === 'hostile'
        ? 'hostile'
        : params.get('feed') === 'hostile-static'
          ? 'hostile-static'
          : 'standard',
    visionTrace: traceFlags.has('vision'),
    crop: params.get('crop') !== 'off',
    cylinderDiameter,
    bodyPlacement,
  };
}

const URL_OPTIONS = readUrlOptions();

const SCENES: readonly { readonly id: SceneId; readonly label: string; readonly hint: string }[] = [
  { id: 'cylinder', label: 'Cylinder', hint: '2D circular cylinder validation body' },
  { id: 'airfoil', label: 'NACA Airfoil', hint: 'Parametric 4-digit cambered airfoil' },
  { id: 'plate', label: 'Plate', hint: 'Thin sharp-edge flat plate' },
  {
    id: 'desk',
    label: 'Desk Feed',
    hint: 'Synthetic demo feed — load a real clip for physical capture',
  },
  { id: 'webcam', label: 'Webcam', hint: 'Live camera capture (permission required)' },
  { id: 'draw', label: 'Draw', hint: 'Paint your own shape' },
];

function isVisionScene(scene: SceneId): scene is VisionSceneId {
  return scene === 'desk' || scene === 'webcam';
}

function isDraggableBodyScene(scene: SceneId): boolean {
  return scene === 'cylinder' || scene === 'airfoil' || scene === 'plate';
}

function applyScene(
  engine: ISolverBackend,
  scene: SceneId,
  cylinderD?: number,
  plateDeg = 12,
  nacaCode = '2412',
  placement?: BodyPlacement | null,
  customPolygon?: readonly Point2D[] | null,
): void {
  if (customPolygon && scene === 'airfoil') {
    const geom = buildPolygonGeometry(engine.getGrid(), customPolygon, plateDeg, undefined, placement ?? undefined);
    engine.setMask(geom.mask, { ibb: geom.ibb });
    return;
  }
  if (scene === 'cylinder') {
    engine.loadCylinder(cylinderD ?? URL_OPTIONS.cylinderDiameter ?? undefined, placement ?? undefined);
  } else if (scene === 'airfoil') {
    engine.loadAirfoil(nacaCode, plateDeg, placement ?? undefined);
  } else if (scene === 'plate') {
    engine.loadPlate(plateDeg, placement ?? undefined);
  } else if (scene === 'draw') {
    engine.clearMask();
  }
}

type BootState =
  | { readonly status: 'probing' }
  | { readonly status: 'ready'; readonly caps: GlCapabilities }
  | { readonly status: 'blocked'; readonly failures: readonly string[] };

function formatSigned(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.abs(value).toFixed(2);
  return value < 0 ? `−${rounded}` : `+${rounded}`;
}

function formatDeltaPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const rounded = Math.abs(value).toFixed(0);
  if (value < -0.5) return `−${rounded}%`;
  if (value > 0.5) return `+${rounded}%`;
  return '0%';
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tunnelBoxRef = useRef<HTMLDivElement | null>(null);
  const pipRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<ISolverBackend | null>(null);
  const pipelineRef = useRef<MaskPipeline | null>(null);
  const drawingRef = useRef(false);
  const eraseRef = useRef(false);
  const frozenRef = useRef(false);
  const clipObjectUrlRef = useRef<string | null>(null);
  const clipInputRef = useRef<HTMLInputElement | null>(null);
  const geomInputRef = useRef<HTMLInputElement | null>(null);
  const customPolygonRef = useRef<Point2D[] | null>(null);
  const smoothedSilhouetteRef = useRef<SmoothedSilhouette | null>(null);
  const lastSilhouetteAtRef = useRef(0);
  const lastProbeAtRef = useRef(0);
  const bodyPlacementRef = useRef<BodyPlacement | null>(URL_OPTIONS.bodyPlacement);
  const sweepPlanRef = useRef<{
    readonly kind: 'airfoil-polar' | 're-sweep';
    readonly values: readonly number[];
    index: number;
    pointStartedAt: number;
  } | null>(null);
  const dragBodyRef = useRef<{
    readonly mode: 'move' | 'rotate';
    readonly offsetX: number;
    readonly offsetY: number;
    readonly startClientY: number;
    readonly startAngle: number;
  } | null>(null);
  const lastDragUploadAtRef = useRef(0);
  const share3DRef = useRef<ShareParams3D | null>(null);

  const [boot, setBoot] = useState<BootState>({ status: 'probing' });
  const [tunnelMode, setTunnelMode] = useState<TunnelMode>(URL_OPTIONS.tunnelMode);
  const [flushNonce3D, setFlushNonce3D] = useState(0);
  const [sync3DTopBar, setSync3DTopBar] = useState<{
    readonly status: StatusInfo;
    readonly fps: number | null;
    readonly mcellsPerSec: number | null;
  }>({
    status: {
      label: 'Initializing WebGPU…',
      toneClass: 'text-[var(--accent-cobalt-hi)]',
      dotClass: 'bg-[var(--accent-cobalt-hi)]',
    },
    fps: null,
    mcellsPerSec: null,
  });
  const [backendKind, setBackendKind] = useState<SolverBackendKind>(URL_OPTIONS.backend);
  const [webGpuInfo, setWebGpuInfo] = useState<WebGpuSupportInfo | null>(null);
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [probe, setProbe] = useState<FlowProbe | null>(null);
  const [hoveringBody, setHoveringBody] = useState(false);
  const [displaySilhouette, setDisplaySilhouette] = useState<SmoothedSilhouette | null>(null);
  const [scene, setScene] = useState<SceneId>(URL_OPTIONS.scene);
  const [activeLabPreset, setActiveLabPreset] = useState<LabPresetId | null>(URL_OPTIONS.labPreset);
  const [nacaCode, setNacaCode] = useState<string>(URL_OPTIONS.nacaCode);
  const [plateAngle, setPlateAngle] = useState(URL_OPTIONS.plateAngle);
  const [cylinderDiameter, setCylinderDiameter] = useState(
    URL_OPTIONS.cylinderDiameter ?? cylinderDiameterFor(GRID_PRESETS[URL_OPTIONS.grid]),
  );
  const [inletSpeed, setInletSpeed] = useState<number>(URL_OPTIONS.inletSpeed);
  const [tau0, setTau0] = useState<number>(URL_OPTIONS.tau0);
  const [lesMode, setLesMode] = useState<LesMode>(URL_OPTIONS.lesMode);
  const [wallMode, setWallMode] = useState<WallMode>(URL_OPTIONS.wallMode);
  const [smagorinskyCs, setSmagorinskyCs] = useState<number>(URL_OPTIONS.smagorinskyCs);
  const [mrtEnabled, setMrtEnabled] = useState(true);
  const [particlesEnabled, setParticlesEnabled] = useState(true);
  const [wakeRakeEnabled, setWakeRakeEnabled] = useState(false);
  const [wakeRakeXNorm, setWakeRakeXNorm] = useState(0.55);
  const [sweepKind, setSweepKind] = useState<'airfoil-polar' | 're-sweep' | null>(null);
  const [lastSweepKind, setLastSweepKind] = useState<'airfoil-polar' | 're-sweep' | null>(null);
  const [sweepPoints, setSweepPoints] = useState<SweepPoint[]>([]);
  const [sweepProgressLabel, setSweepProgressLabel] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [analysisTab, setAnalysisTab] = useState<AnalysisTab>('trace');
  const [gridId, setGridId] = useState<GridPresetId>(URL_OPTIONS.grid);
  const [viewMode, setViewMode] = useState<ViewMode>(URL_OPTIONS.view);
  const [paused, setPaused] = useState(false);
  const [gridVisible, setGridVisible] = useState(true);
  const [brush, setBrush] = useState(5);

  const [snapFrozen, setSnapFrozen] = useState(false);
  const [baseline, setBaseline] = useState<BaselineA | null>(null);
  const [baselineNote, setBaselineNote] = useState<string | null>(null);
  const [trimBrush, setTrimBrush] = useState(6);
  const [leftOpen, setLeftOpen] = useState(false);
  const [rightOpen, setRightOpen] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreen3D, setFullscreen3D] = useState(false);

  const [maskMode, setMaskMode] = useState<MaskMode>('empty-desk');
  const [sensitivity, setSensitivity] = useState(60);
  const [lumaThreshold, setLumaThreshold] = useState(128);
  const [invert, setInvert] = useState(false);
  const [multiElement, setMultiElement] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [calibrationProgress, setCalibrationProgress] = useState(0);
  const [clipUrl, setClipUrl] = useState<string | null>(URL_OPTIONS.clip);
  const [clipName, setClipName] = useState<string | null>(null);
  const [visionNonce, setVisionNonce] = useState(0);
  const [visionError, setVisionError] = useState<string | null>(null);
  const [sourceInfo, setSourceInfo] = useState<{
    readonly kind: VisionSourceKind;
    readonly label: string;
  } | null>(null);

  useEffect(() => {
    if (isVisionScene(scene) && backendKind === 'webgpu-compute') {
      setBackendKind('webgl2-mrt');
      setVisionError(
        'The WebGPU backend does not composite camera frames. Switched to WebGL2 to keep Desk/Webcam capture working.',
      );
    }
  }, [backendKind, scene]);

  useEffect(() => {
    if (tunnelMode !== '2d') return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const grid = GRID_PRESETS[gridId];
    let engine: ISolverBackend | null = null;
    let cancelled = false;
    void probeWebGpuSupport().then(setWebGpuInfo);

    const configureEngine = (active: ISolverBackend) => {
      active.setInletSpeed(inletSpeed);
      active.setTau0(tau0);
      active.setSmagorinskyCs(smagorinskyCs);
      active.setWallMode(wallMode);
      active.setMrtEnabled(mrtEnabled);
      active.setParticlesEnabled(particlesEnabled);
      active.setViewMode(viewMode);
      active.setBrushRadius(brush);
      active.setGridVisible(gridVisible);
      active.setSurfaceCpEnabled(analysisTab === 'surface-cp');
      active.setWakeRake(wakeRakeEnabled, wakeRakeXNorm);
      if (!isVisionScene(scene)) {
        applyScene(
          active,
          scene,
          cylinderDiameter,
          plateAngle,
          nacaCode,
          bodyPlacementRef.current,
          customPolygonRef.current,
        );
      } else {
        active.clearMask();
      }
      if (URL_OPTIONS.forceTrace) {
        active.enableForceTrace(true);
        window.__aervexelTrace = {
          exportForceTrace: () => active.exportForceTrace(),
          getSnapshot: () => active.getSnapshot(),
        };
      }
      active.start();
    };

    const onContextLost = (event: Event) => {
      event.preventDefault();
      setBoot({
        status: 'blocked',
        failures: ['The graphics context was lost. Reload the page to rebuild the tunnel.'],
      });
    };
    canvas.addEventListener('webglcontextlost', onContextLost);

    if (backendKind === 'webgpu-compute') {
      void WebGpuLbmBackend.create({
        canvas,
        grid,
        lesMode,
        fixedSubsteps: URL_OPTIONS.substeps,
        onTelemetry: setSnapshot,
        onDeviceLost: (reason) => {
          if (cancelled) return;
          setVisionError(
            `WebGPU device lost (${reason}). Switched to the WebGL2 backend to keep the tunnel running.`,
          );
          setGridId((prev) => (prev === 'ultra' ? 'fine' : prev));
          setBackendKind('webgl2-mrt');
        },
      })
        .then((gpuEngine) => {
          if (cancelled) {
            gpuEngine.destroy();
            return;
          }
          engine = gpuEngine;
          engineRef.current = gpuEngine;
          setBoot({
            status: 'ready',
            caps: {
              vendor: 'WebGPU',
              renderer: webGpuInfo?.adapterName ?? 'WebGPU Compute Adapter',
              glVersion: 'WebGPU 1.0',
              glslVersion: 'WGSL',
              maxTextureSize: 8192,
              maxDrawBuffers: 4,
              maxColorAttachments: 4,
              maxViewportDims: [8192, 8192],
              supportsColorBufferFloat: true,
              supportsFloatLinear: true,
              supportsFloatBlend: true,
            },
          });
          configureEngine(gpuEngine);
        })
        .catch(() => {
          if (!cancelled) {
            setGridId((prev) => (prev === 'ultra' ? 'fine' : prev));
            setBackendKind('webgl2-mrt');
          }
        });
    } else {
      const result = bootGlContext({ grid, canvas });
      if (!result.ok) {
        setBoot({ status: 'blocked', failures: result.failures });
        return () => canvas.removeEventListener('webglcontextlost', onContextLost);
      }
      setBoot({ status: 'ready', caps: result.caps });

      try {
        engine = new WebGL2MrtBackend({
          gl: result.gl,
          canvas,
          grid,
          lesMode,
          fixedSubsteps: URL_OPTIONS.substeps,
          onTelemetry: setSnapshot,
        });
        engineRef.current = engine;
        configureEngine(engine);
      } catch (error) {
        setBoot({
          status: 'blocked',
          failures: [error instanceof Error ? error.message : String(error)],
        });
      }
    }

    return () => {
      cancelled = true;
      canvas.removeEventListener('webglcontextlost', onContextLost);
      engine?.destroy();
      engineRef.current = null;
      delete window.__aervexelTrace;
      delete window.__aervexelVision;
      setSnapshot(null);
    };
    // Recreates backend only when switching WebGL2 <-> WebGPU (which remounts <canvas key={backendKind}>) or 2D <-> 3D.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendKind, tunnelMode]);

  // ------------------------------------------------ display-only silhouette
  // The mask and every pin/settle gate stay raw. This short wall-clock EMA only
  // steadies the HUD's area/centroid readout so a moving hand does not flicker.
  useEffect(() => {
    smoothedSilhouetteRef.current = null;
    lastSilhouetteAtRef.current = 0;
    setDisplaySilhouette(null);
  }, [scene, gridId]);

  useEffect(() => {
    if (!snapshot) {
      smoothedSilhouetteRef.current = null;
      lastSilhouetteAtRef.current = 0;
      setDisplaySilhouette(null);
      return;
    }
    const now = performance.now();
    const dt = lastSilhouetteAtRef.current > 0 ? now - lastSilhouetteAtRef.current : 0;
    lastSilhouetteAtRef.current = now;
    const next = smoothSilhouette(smoothedSilhouetteRef.current, snapshot.mask, dt);
    smoothedSilhouetteRef.current = next;
    setDisplaySilhouette(next);
  }, [snapshot]);

  // ------------------------------------------------------------- vision loop
  useEffect(() => {
    if (tunnelMode !== '2d' || boot.status !== 'ready') return;
    const engine = engineRef.current;
    if (!engine) return;

    if (!isVisionScene(scene)) {
      engine.setVideoActive(false);
      return;
    }

    let cancelled = false;
    let source: VisionFrameSource | null = null;
    let pipeline: MaskPipeline | null = null;
    let timer: number | null = null;
    let readyDeadline = performance.now() + 6000;
    const traceStartMs = performance.now();
    const visionSamples: VisionTraceSample[] = [];
    const visionTraceEnabled = URL_OPTIONS.visionTrace;

    const paintPip = (active: MaskPipeline) => {
      const canvas = pipRef.current;
      const engineNow = engineRef.current;
      if (!canvas || !engineNow) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(active.getFrameCanvas(), 0, 0, canvas.width, canvas.height);

      const grid = engineNow.getGrid();
      const safe = safeZoneFor(grid);
      const sx = canvas.width / grid.width;
      const sy = canvas.height / grid.height;
      const left = safe.minX * sx;
      const right = (safe.maxX + 1) * sx;
      const top = (grid.height - 1 - safe.maxY) * sy;
      const bottom = (grid.height - safe.minY) * sy;

      ctx.fillStyle = 'rgba(5, 7, 11, 0.45)';
      ctx.fillRect(0, 0, canvas.width, top);
      ctx.fillRect(0, bottom, canvas.width, canvas.height - bottom);
      ctx.fillRect(0, top, left, bottom - top);
      ctx.fillRect(right, top, canvas.width - right, bottom - top);

      ctx.strokeStyle = 'rgba(59, 130, 246, 0.9)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(left + 0.5, top + 0.5, right - left - 1, bottom - top - 1);
      ctx.setLineDash([]);
    };

    const tick = () => {
      const active = pipeline;
      const engineNow = engineRef.current;
      if (cancelled || !active || !engineNow) return;

      if (!active.getSource().ready) {
        if (performance.now() > readyDeadline) {
          readyDeadline = Number.POSITIVE_INFINITY;
          setVisionError(
            'No camera frames after 6 s. The clip may be unsupported or still buffering; try another file or switch to the demo feed.',
          );
        }
        return;
      }

      const result = active.process();

      if (visionTraceEnabled) {
        const snapshotNow = engineNow.getSnapshot();
        const nowMs = performance.now();
        visionSamples.push({
          atMs: nowMs,
          scenarioMs: nowMs - traceStartMs,
          raw: URL_OPTIONS.rawMask,
          calibrating: active.isCalibrating(),
          areaPx: result.stats.areaPx,
          centroidX: result.stats.centroidX,
          centroidY: result.stats.centroidY,
          frontalHeight: result.stats.frontalHeight,
          chordLength: result.stats.chordLength,
          blockagePct: result.stats.blockagePct,
          touchesBorder: result.stats.touchesBorder,
          outsideSafePx: active.getOutsideSafePx(),
          borderLeakPx: active.getBorderLeakPx(),
          borderCandidatePx: active.getBorderCandidatePx(),
          maskIoUDelta: result.stats.maskIoUDelta,
          componentCount: result.stats.componentCount,
          cd: snapshotNow.cd,
          cl: snapshotNow.cl,
          settled: snapshotNow.settled,
          wakeUnsteadiness: snapshotNow.wakeUnsteadiness,
          steps: snapshotNow.steps,
        });
      }

      // Keep the PiP and calibration progress live while frozen, but do not
      // overwrite the frozen mask or the AR video frame. Trim edits survive.
      setCalibrating(active.isCalibrating());
      setCalibrationProgress(active.calibrationProgress());
      paintPip(active);
      if (frozenRef.current || engineNow.isPaused()) return;

      const grid = engineNow.getGrid();
      const frame = active.getFrameCanvas();
      // A grid swap can race the old interval by one tick; never upload a
      // mismatched mask/frame into the freshly allocated textures.
      if (result.mask.length !== grid.width * grid.height) return;
      if (frame.width !== grid.width || frame.height !== grid.height) return;

      engineNow.setMask(result.mask, {
        stats: result.stats,
        resetSettling: result.stats.maskIoUDelta > PHYSICS.maskMotionThreshold,
      });
      engineNow.uploadVideoFrame(frame);
    };

    const start = async () => {
      try {
        if (scene === 'webcam') {
          setSourceInfo({ kind: 'webcam', label: 'Live Webcam' });
          source = await openWebcamSource();
        } else if (clipUrl) {
          source = createClipSource(clipUrl, clipName ?? 'Desk clip');
        } else {
          source = createSyntheticDeskSource(URL_OPTIONS.feed);
        }
        if (cancelled) {
          source.dispose();
          return;
        }
        if (scene === 'desk') {
          setSourceInfo({ kind: source.kind, label: source.label });
        }

        pipeline = new MaskPipeline({
          grid: engine.getGrid(),
          safe: safeZoneFor(engine.getGrid()),
          source,
          mode: maskMode,
          sensitivity,
          lumaThreshold,
          invert,
          multiElement,
          raw: URL_OPTIONS.rawMask,
          crop: URL_OPTIONS.crop,
        });
        pipelineRef.current = pipeline;

        if (visionTraceEnabled) {
          const traceFeed = source.kind === 'synthetic' ? URL_OPTIONS.feed : source.kind;
          window.__aervexelVision = {
            exportVisionTrace: (): VisionTrace => ({
              meta: {
                scene,
                feed: traceFeed,
                raw: URL_OPTIONS.rawMask,
                crop: URL_OPTIONS.crop,
                grid: engine.getGrid(),
                startedAtMs: traceStartMs,
                sampleCount: visionSamples.length,
                calibrationFrameTarget: 8,
              },
              samples: visionSamples.map((sample) => ({ ...sample })),
            }),
          };
        }
        engine.clearMask();
        engine.setVideoActive(true);
        setCalibrating(true);
        setCalibrationProgress(0);

        timer = window.setInterval(tick, 66);
        tick();
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        setVisionError(
          `${message} — fell back to the synthetic demo feed. For real physical capture, allow the camera or load a clip.`,
        );
        // A failed source must not leave the demo feed frozen behind the old
        // mask. Drop freeze/baseline state so live uploads resume.
        frozenRef.current = false;
        setSnapFrozen(false);
        setBaseline(null);
        setBaselineNote(null);
        engine.clearBaselineA();
        setScene('desk');
      }
    };

    void start();

    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
      pipeline?.dispose();
      if (pipelineRef.current === pipeline) pipelineRef.current = null;
      source?.dispose();
      if (visionTraceEnabled) delete window.__aervexelVision;
      engine.setVideoActive(false);
      setCalibrating(false);
      setCalibrationProgress(0);
    };
    // maskMode/sensitivity/invert are applied live by the tuning effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, boot.status, gridId, clipUrl, visionNonce]);

  useEffect(() => {
    pipelineRef.current?.setOptions({
      mode: maskMode,
      sensitivity,
      lumaThreshold,
      invert,
      multiElement,
    });
  }, [maskMode, sensitivity, lumaThreshold, invert, multiElement]);

  useEffect(
    () => () => {
      if (clipObjectUrlRef.current) URL.revokeObjectURL(clipObjectUrlRef.current);
    },
    [],
  );

  const resetCaptureState = useCallback((options?: { readonly keepBaseline?: boolean }) => {
    frozenRef.current = false;
    setSnapFrozen(false);
    if (!options?.keepBaseline) {
      setBaseline(null);
      setBaselineNote(null);
      engineRef.current?.clearBaselineA();
    }
    smoothedSilhouetteRef.current = null;
    lastSilhouetteAtRef.current = 0;
    setDisplaySilhouette(null);
  }, []);

  const handleScene = useCallback(
    (next: SceneId) => {
      // Baseline A is the A/B reference body: it must survive a comparison
      // between two different shapes (that is the whole `bluff-vs-foil` flow),
      // but not a switch into a camera/vision scene.
      const keepBaseline = isDraggableBodyScene(scene) && isDraggableBodyScene(next);
      resetCaptureState({ keepBaseline });
      setVisionError(null);
      setActiveLabPreset(null);
      customPolygonRef.current = null;
      bodyPlacementRef.current = null;
      setScene(next);
      const engine = engineRef.current;
      if (next === scene && isVisionScene(next)) {
        setVisionNonce((value) => value + 1);
        return;
      }
      if (!engine) return;
      if (next === 'cylinder' || next === 'airfoil' || next === 'plate' || next === 'draw') {
        engine.setVideoActive(false);
        applyScene(engine, next, cylinderDiameter, plateAngle, nacaCode, null, null);
        // New solid in the same fluid: restart the field so the previous wake
        // is not credited to the new body.
        engine.flush();
      } else {
        engine.clearMask();
        engine.flush();
      }
    },
    [cylinderDiameter, nacaCode, plateAngle, resetCaptureState, scene],
  );

  const handleGrid = useCallback(
    (next: GridPresetId) => {
      resetCaptureState();
      bodyPlacementRef.current = null;
      const nextGrid = GRID_PRESETS[next];
      const nextDiameter = cylinderDiameterFor(nextGrid);
      setGridId(next);
      setCylinderDiameter(nextDiameter);
      const engine = engineRef.current;
      if (!engine) return;
      engine.setGrid(nextGrid);
      if (isVisionScene(scene)) {
        engine.clearMask();
        setVisionNonce((value) => value + 1);
      } else if (scene !== 'draw') {
        applyScene(
          engine,
          scene,
          nextDiameter,
          plateAngle,
          nacaCode,
          null,
          customPolygonRef.current,
        );
      }
    },
    [nacaCode, plateAngle, resetCaptureState, scene],
  );

  const handleApplyLabPreset = useCallback(
    (preset: LabPresetId) => {
      const engine = engineRef.current;
      resetCaptureState();
      setVisionError(null);
      setActiveLabPreset(preset);
      customPolygonRef.current = null;
      bodyPlacementRef.current = null;
      engine?.setVideoActive(false);
      engine?.setPaused(false);
      setPaused(false);

      if (preset === 're-30') {
        setScene('cylinder');
        setGridId('standard');
        setCylinderDiameter(24);
        setInletSpeed(0.05);
        setTau0(0.615);
        setLesMode('auto');
        if (engine) {
          engine.setGrid(GRID_PRESETS.standard);
          engine.setLesMode('auto');
          engine.setInletSpeed(0.05);
          engine.setTau0(0.615);
          engine.loadCylinder(24);
          engine.flush();
        }
      } else if (preset === 're-100') {
        // Low-blockage Cylinder Benchmark (D/H = 9.4% <= 10%, Ma = 0.095 <= 0.10, Re = 100)
        setScene('cylinder');
        setGridId('standard');
        setCylinderDiameter(18);
        setInletSpeed(0.055);
        setTau0(0.528);
        setLesMode('auto');
        if (engine) {
          engine.setGrid(GRID_PRESETS.standard);
          engine.setLesMode('auto');
          engine.setInletSpeed(0.055);
          engine.setTau0(0.528);
          engine.loadCylinder(18);
          engine.flush();
        }
      } else if (preset === 're-150') {
        setScene('cylinder');
        setGridId('standard');
        setCylinderDiameter(32);
        setInletSpeed(0.08);
        setTau0(0.55);
        setLesMode('auto');
        if (engine) {
          engine.setGrid(GRID_PRESETS.standard);
          engine.setLesMode('auto');
          engine.setInletSpeed(0.08);
          engine.setTau0(0.55);
          engine.loadCylinder(32);
          engine.flush();
        }
      } else if (preset === 'blockage-high') {
        setScene('cylinder');
        setGridId('standard');
        setCylinderDiameter(44);
        setInletSpeed(0.07);
        setTau0(0.545);
        setLesMode('auto');
        if (engine) {
          engine.setGrid(GRID_PRESETS.standard);
          engine.setLesMode('auto');
          engine.setInletSpeed(0.07);
          engine.setTau0(0.545);
          engine.loadCylinder(44);
          engine.flush();
        }
      } else if (preset === 'naca-stall') {
        setScene('airfoil');
        setGridId('standard');
        setNacaCode('2412');
        setPlateAngle(14);
        setInletSpeed(0.08);
        setTau0(0.54);
        setLesMode('auto');
        if (engine) {
          engine.setGrid(GRID_PRESETS.standard);
          engine.setLesMode('auto');
          engine.setInletSpeed(0.08);
          engine.setTau0(0.54);
          engine.loadAirfoil('2412', 14);
          engine.flush();
        }
      } else if (preset === 'bluff-vs-foil') {
        setScene('airfoil');
        setGridId('standard');
        setNacaCode('0012');
        setPlateAngle(0);
        setInletSpeed(0.08);
        setTau0(0.54);
        setLesMode('auto');
        setBaselineNote('Pin streamlined NACA 0012 (Space → B), then switch to Cylinder to measure drag delta.');
        if (engine) {
          engine.setGrid(GRID_PRESETS.standard);
          engine.setLesMode('auto');
          engine.setInletSpeed(0.08);
          engine.setTau0(0.54);
          engine.loadAirfoil('0012', 0);
          engine.flush();
        }
      }
    },
    [resetCaptureState],
  );

  const handleView = useCallback((next: ViewMode) => {
    setViewMode(next);
    engineRef.current?.setViewMode(next);
  }, []);

  const togglePause = useCallback(() => {
    const next = !paused;
    setPaused(next);
    engineRef.current?.setPaused(next);
  }, [paused]);

  const toggleSnap = useCallback(() => {
    const next = !frozenRef.current;
    frozenRef.current = next;
    setSnapFrozen(next);
    setBaselineNote(null);
  }, []);

  const pinBaseline = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (!frozenRef.current) {
      setBaselineNote('Snap & freeze the contour first (Space).');
      return;
    }
    const pinned = engine.pinBaselineA();
    if (!pinned) {
      setBaselineNote(
        'Pin unlocks once the frozen contour is Settled (t* ≥ 2, rolling window full) and clear of the safe-zone edge.',
      );
      return;
    }
    setBaseline(pinned);
    setBaselineNote(null);
  }, []);

  const clearBaseline = useCallback(() => {
    engineRef.current?.clearBaselineA();
    setBaseline(null);
    setBaselineNote(null);
  }, []);

  const flush = useCallback(() => {
    engineRef.current?.flush();
    setPaused(false);
    engineRef.current?.setPaused(false);
  }, []);

  const toggleGrid = useCallback(() => {
    const next = !gridVisible;
    setGridVisible(next);
    engineRef.current?.setGridVisible(next);
  }, [gridVisible]);

  const toggleParticles = useCallback(() => {
    const next = !particlesEnabled;
    setParticlesEnabled(next);
    engineRef.current?.setParticlesEnabled(next);
  }, [particlesEnabled]);

  const handleShare3DParams = useCallback((params: ShareParams3D) => {
    share3DRef.current = params;
  }, []);

  const toggleFullscreen = useCallback(() => {
    // The CSS `fixed inset-0` class is the source of truth for the immersive
    // layout; the Fullscreen API only hides the browser chrome. Keep the two
    // decoupled so a rejected request can never leave the UI stranded.
    const next = !isFullscreen;
    setIsFullscreen(next);
    if (next) {
      const box = tunnelBoxRef.current;
      if (box?.requestFullscreen) {
        void box.requestFullscreen().catch(() => undefined);
      }
    } else if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    }
  }, [isFullscreen]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const calibrate = useCallback(() => {
    const pipeline = pipelineRef.current;
    if (!pipeline) return;
    frozenRef.current = false;
    setSnapFrozen(false);
    const element = pipeline.getSource().element;
    if (element instanceof HTMLVideoElement) {
      void element.play().catch(() => undefined);
    }
    pipeline.calibrate();
    setCalibrating(true);
    setCalibrationProgress(0);
  }, []);

  const runOtsu = useCallback(() => {
    const pipeline = pipelineRef.current;
    if (!pipeline) return;
    const threshold = pipeline.applyOtsu();
    setLumaThreshold(threshold);
    setMaskMode('silhouette');
  }, []);

  const handleClipFile = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;
      resetCaptureState();
      if (clipObjectUrlRef.current) URL.revokeObjectURL(clipObjectUrlRef.current);
      const url = URL.createObjectURL(file);
      clipObjectUrlRef.current = url;
      setClipName(file.name);
      setClipUrl(url);
      setVisionError(null);
      setScene('desk');
      setVisionNonce((value) => value + 1);
      event.target.value = '';
    },
    [resetCaptureState],
  );

  useEffect(() => {
    engineRef.current?.setBrushRadius(brush);
  }, [brush]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        // Never steal keys from form controls or editable regions — a focused
        // <select> must keep Space/Enter for itself.
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'OPTION' ||
          target.isContentEditable
        ) {
          return;
        }
      }
      // Leave browser/OS chords (Ctrl+R reload, Ctrl+P print, …) alone.
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      const in3D = tunnelMode === '3d';

      if (event.code === 'Space') {
        if (in3D) return;
        event.preventDefault();
        toggleSnap();
      } else if (event.key === 'p' || event.key === 'P') {
        if (in3D) {
          setPaused((previous) => !previous);
        } else {
          togglePause();
        }
      } else if (event.key === 'r' || event.key === 'R') {
        if (in3D) {
          setFlushNonce3D((n) => n + 1);
          setPaused(false);
        } else {
          flush();
        }
      } else if (event.key === 'f' || event.key === 'F') {
        if (in3D) {
          setFullscreen3D((previous) => !previous);
        } else {
          toggleFullscreen();
        }
      } else if (event.key === 'Escape' && !document.fullscreenElement) {
        setIsFullscreen(false);
        setFullscreen3D(false);
        setLeftOpen(false);
        setRightOpen(false);
      } else if (in3D) {
        // Remaining shortcuts are 2D-only (view presets, baseline pinning,
        // grid/particle toggles, calibration).
        return;
      } else if (event.key === 'b' || event.key === 'B') {
        pinBaseline();
      } else if (event.key === '1') {
        handleView('smoke-vorticity');
      } else if (event.key === '2') {
        handleView('velocity-wake');
      } else if (event.key === '3') {
        handleView('pressure-cp');
      } else if (event.key === 'g' || event.key === 'G') {
        toggleGrid();
      } else if (event.key === 't' || event.key === 'T') {
        toggleParticles();
      } else if (event.key === 'c' || event.key === 'C') {
        calibrate();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    calibrate,
    flush,
    handleView,
    pinBaseline,
    toggleFullscreen,
    toggleGrid,
    toggleParticles,
    togglePause,
    toggleSnap,
    tunnelMode,
  ]);

  const clientToLattice = useCallback(
    (clientX: number, clientY: number): { readonly gx: number; readonly gy: number } | null => {
      const canvas = canvasRef.current;
      const engine = engineRef.current;
      if (!canvas || !engine) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const nx = (clientX - rect.left) / rect.width;
      const ny = (clientY - rect.top) / rect.height;
      const grid = engine.getGrid();
      const viewAspect = rect.width / rect.height;
      const gridAspect = grid.width / grid.height;
      const scaleX = viewAspect < gridAspect ? 1 : gridAspect / viewAspect;
      const scaleY = viewAspect < gridAspect ? viewAspect / gridAspect : 1;
      const tx = (nx - 0.5) / scaleX + 0.5;
      const ty = (ny - 0.5) / scaleY + 0.5;
      if (tx < 0 || tx > 1 || ty < 0 || ty > 1) return null;
      return {
        gx: tx * (grid.width - 1),
        gy: (1 - ty) * (grid.height - 1),
      };
    },
    [],
  );

  const isNearActiveBody = useCallback(
    (gx: number, gy: number): boolean => {
      const m = snapshot?.mask;
      if (!m || m.areaPx <= 0 || !isDraggableBodyScene(scene)) return false;
      const rx = Math.max(10, m.chordLength * 0.6);
      const ry = Math.max(10, m.frontalHeight * 0.65);
      return Math.abs(gx - m.centroidX) <= rx && Math.abs(gy - m.centroidY) <= ry;
    },
    [scene, snapshot?.mask],
  );

  const handleCanvasPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const engine = engineRef.current;
      if (!engine) return;
      const trimming = scene !== 'draw' && frozenRef.current;
      if (scene === 'draw' || trimming) {
        eraseRef.current = trimming ? !event.shiftKey : event.shiftKey || event.button === 2;
        drawingRef.current = true;
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Pointer capture can fail if the pointer was already released.
        }
        engine.setBrushRadius(scene === 'draw' ? brush : trimBrush);
        engine.paintAt(event.clientX, event.clientY, eraseRef.current);
        return;
      }

      if (isDraggableBodyScene(scene) && event.button === 0) {
        const pt = clientToLattice(event.clientX, event.clientY);
        if (pt && isNearActiveBody(pt.gx, pt.gy)) {
          const currentCx = bodyPlacementRef.current?.cx ?? snapshot?.mask.centroidX ?? pt.gx;
          const currentCy = bodyPlacementRef.current?.cy ?? snapshot?.mask.centroidY ?? pt.gy;
          dragBodyRef.current = {
            mode: event.altKey && (scene === 'plate' || scene === 'airfoil') ? 'rotate' : 'move',
            offsetX: pt.gx - currentCx,
            offsetY: pt.gy - currentCy,
            startClientY: event.clientY,
            startAngle: plateAngle,
          };
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Pointer capture can fail if the pointer was already released.
          }
        }
      }
    },
    [brush, clientToLattice, isNearActiveBody, plateAngle, scene, snapshot?.mask.centroidX, snapshot?.mask.centroidY, trimBrush],
  );

  const handleCanvasPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const engine = engineRef.current;
      if (drawingRef.current && engine) {
        engine.setBrushRadius(scene === 'draw' ? brush : trimBrush);
        engine.paintAt(event.clientX, event.clientY, eraseRef.current);
      } else if (dragBodyRef.current && engine) {
        const now = performance.now();
        if (now - lastDragUploadAtRef.current >= 32) {
          lastDragUploadAtRef.current = now;
          const drag = dragBodyRef.current;
          if (drag.mode === 'rotate') {
            const deltaDeg = Math.round((drag.startClientY - event.clientY) / 4);
            const nextAngle = Math.max(-15, Math.min(25, drag.startAngle + deltaDeg));
            setPlateAngle(nextAngle);
            resetCaptureState();
            applyScene(
              engine,
              scene,
              cylinderDiameter,
              nextAngle,
              nacaCode,
              bodyPlacementRef.current,
              customPolygonRef.current,
            );
          } else {
            const pt = clientToLattice(event.clientX, event.clientY);
            if (pt) {
              const nextPlacement = { cx: pt.gx - drag.offsetX, cy: pt.gy - drag.offsetY };
              bodyPlacementRef.current = nextPlacement;
              resetCaptureState();
              applyScene(
                engine,
                scene,
                cylinderDiameter,
                plateAngle,
                nacaCode,
                nextPlacement,
                customPolygonRef.current,
              );
            }
          }
        }
      } else if (isDraggableBodyScene(scene) && !frozenRef.current) {
        const pt = clientToLattice(event.clientX, event.clientY);
        setHoveringBody(pt ? isNearActiveBody(pt.gx, pt.gy) : false);
      } else if (hoveringBody) {
        setHoveringBody(false);
      }
      handleProbeMove(event.clientX, event.clientY);
    },
    [
      brush,
      clientToLattice,
      cylinderDiameter,
      hoveringBody,
      isNearActiveBody,
      nacaCode,
      plateAngle,
      resetCaptureState,
      scene,
      trimBrush,
    ],
  );

  const handleNacaCode = useCallback(
    (code: string) => {
      setNacaCode(code);
      setActiveLabPreset(null);
      customPolygonRef.current = null;
      if (scene === 'airfoil') {
        resetCaptureState();
        engineRef.current?.loadAirfoil(code, plateAngle, bodyPlacementRef.current ?? undefined);
      }
    },
    [plateAngle, resetCaptureState, scene],
  );

  const handlePlateAngle = useCallback(
    (deg: number) => {
      setPlateAngle(deg);
      setActiveLabPreset(null);
      if (scene === 'plate') {
        resetCaptureState();
        engineRef.current?.loadPlate(deg, bodyPlacementRef.current ?? undefined);
      } else if (scene === 'airfoil') {
        resetCaptureState();
        if (customPolygonRef.current && engineRef.current) {
          const geom = buildPolygonGeometry(
            engineRef.current.getGrid(),
            customPolygonRef.current,
            deg,
            undefined,
            bodyPlacementRef.current ?? undefined,
          );
          engineRef.current.setMask(geom.mask, { ibb: geom.ibb });
        } else {
          engineRef.current?.loadAirfoil(nacaCode, deg, bodyPlacementRef.current ?? undefined);
        }
      }
    },
    [nacaCode, resetCaptureState, scene],
  );

  const handleCylinderDiameter = useCallback(
    (d: number) => {
      setCylinderDiameter(d);
      setActiveLabPreset(null);
      if (scene === 'cylinder') {
        resetCaptureState();
        engineRef.current?.loadCylinder(d, bodyPlacementRef.current ?? undefined);
      }
    },
    [resetCaptureState, scene],
  );

  const handleInletSpeed = useCallback((u0: number) => {
    setInletSpeed(u0);
    setActiveLabPreset(null);
    engineRef.current?.setInletSpeed(u0);
  }, []);

  const handleTau0 = useCallback((tau: number) => {
    setTau0(tau);
    setActiveLabPreset(null);
    engineRef.current?.setTau0(tau);
  }, []);

  const handleCycleLesMode = useCallback(() => {
    const next: LesMode = lesMode === 'auto' ? 'on' : lesMode === 'on' ? 'off' : 'auto';
    setLesMode(next);
    engineRef.current?.setLesMode(next);
  }, [lesMode]);

  const handleSmagorinskyCs = useCallback((cs: number) => {
    setSmagorinskyCs(cs);
    engineRef.current?.setSmagorinskyCs(cs);
  }, []);

  const handlePerturbWake = useCallback(() => {
    engineRef.current?.perturbWake();
  }, []);

  const handleToggleMrt = useCallback(() => {
    const next = !mrtEnabled;
    setMrtEnabled(next);
    engineRef.current?.setMrtEnabled(next);
  }, [mrtEnabled]);

  const handleToggleWallMode = useCallback(() => {
    const next: WallMode = wallMode === 'curved-ibb' ? 'halfway-bb' : 'curved-ibb';
    setWallMode(next);
    engineRef.current?.setWallMode(next);
  }, [wallMode]);

  const handleToggleBackend = useCallback(() => {
    const next: SolverBackendKind =
      backendKind === 'webgpu-compute' ? 'webgl2-mrt' : 'webgpu-compute';
    if (next === 'webgpu-compute') {
      if (webGpuInfo && !webGpuInfo.supported) return;
      if (isVisionScene(scene)) {
        setVisionError(
          'Desk/Webcam capture composites the camera frame into the lattice, which only the WebGL2 backend does. Stay on WebGL2 for vision scenes.',
        );
        return;
      }
    } else if (gridId === 'ultra') {
      setGridId('fine');
    }
    setBackendKind(next);
  }, [backendKind, gridId, scene, webGpuInfo]);

  const handleToggleWakeRake = useCallback(() => {
    const next = !wakeRakeEnabled;
    setWakeRakeEnabled(next);
    engineRef.current?.setWakeRake(next, wakeRakeXNorm);
    if (next) {
      setAnalysisTab('wake');
      engineRef.current?.setSurfaceCpEnabled(false);
    }
  }, [wakeRakeEnabled, wakeRakeXNorm]);

  const handleWakeRakeXChange = useCallback(
    (xNorm: number) => {
      // Same bounds the solver clamps to, so the handle never lies about
      // where the rake actually sits.
      const clamped = Math.max(0.15, Math.min(0.92, xNorm));
      setWakeRakeXNorm(clamped);
      if (!wakeRakeEnabled) {
        setWakeRakeEnabled(true);
        setAnalysisTab('wake');
        engineRef.current?.setSurfaceCpEnabled(false);
      }
      engineRef.current?.setWakeRake(true, clamped);
    },
    [wakeRakeEnabled],
  );

  const applyImportedGeometryText = useCallback(
    (fileName: string, text: string) => {
      const lower = fileName.toLowerCase();
      let points: Point2D[] = [];
      try {
        if (lower.endsWith('.svg') || text.includes('<svg')) {
          points = parseSvgContour(text);
        } else {
          points = parseAirfoilDat(text);
        }
      } catch (error) {
        setVisionError(
          `Geometry import failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }
      if (points.length < 3) {
        setVisionError(
          `Could not extract a closed contour from "${fileName}". Drop a Selig/Lednicer .dat airfoil or clean single-path .svg.`,
        );
        return;
      }

      const engine = engineRef.current;
      resetCaptureState();
      setVisionError(null);
      setActiveLabPreset(null);
      sweepPlanRef.current = null;
      setSweepKind(null);
      setSweepProgressLabel(null);
      customPolygonRef.current = points;
      bodyPlacementRef.current = null;
      setScene('airfoil');
      setNacaCode(fileName.replace(/\.(dat|svg|txt)$/i, '').slice(0, 12) || 'CUSTOM');
      if (engine) {
        engine.setVideoActive(false);
        engine.setPaused(false);
        setPaused(false);
        const geom = buildPolygonGeometry(engine.getGrid(), points, plateAngle);
        engine.setMask(geom.mask, { ibb: geom.ibb });
        engine.flush();
      }
    },
    [plateAngle, resetCaptureState],
  );

  const handleImportGeometryFile = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;
      void file.text().then((text) => applyImportedGeometryText(file.name, text));
      event.target.value = '';
    },
    [applyImportedGeometryText],
  );

  const handleCanvasDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes('Files')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }
  }, []);

  const handleCanvasDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      const file = event.dataTransfer.files?.[0];
      if (!file) return;
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.dat') || lower.endsWith('.txt') || lower.endsWith('.svg')) {
        event.preventDefault();
        void file.text().then((text) => applyImportedGeometryText(file.name, text));
      }
    },
    [applyImportedGeometryText],
  );

  const applySweepStep = useCallback(
    (kind: 'airfoil-polar' | 're-sweep', value: number, idx: number, total: number) => {
      const engine = engineRef.current;
      if (!engine) return;
      resetCaptureState();
      setActiveLabPreset(null);
      engine.setVideoActive(false);
      engine.setPaused(false);
      setPaused(false);

      if (kind === 'airfoil-polar') {
        setScene('airfoil');
        setPlateAngle(value);
        if (inletSpeed < 0.05) {
          setInletSpeed(0.08);
          setTau0(0.54);
          engine.setInletSpeed(0.08);
          engine.setTau0(0.54);
        }
        engine.setLesMode('auto');
        setLesMode('auto');
        if (customPolygonRef.current) {
          const geom = buildPolygonGeometry(
            engine.getGrid(),
            customPolygonRef.current,
            value,
            undefined,
            bodyPlacementRef.current ?? undefined,
          );
          engine.setMask(geom.mask, { ibb: geom.ibb });
        } else {
          engine.loadAirfoil(nacaCode, value, bodyPlacementRef.current ?? undefined);
        }
        engine.flush();
        setSweepProgressLabel(`${idx + 1}/${total} (${value}°)`);
      } else {
        const spec =
          value <= 30
            ? { d: 18, u0: 0.055, tau: 0.599 }
            : value <= 60
              ? { d: 18, u0: 0.065, tau: 0.5585 }
              : value <= 100
                ? { d: 18, u0: 0.055, tau: 0.5297 }
                : { d: 24, u0: 0.075, tau: 0.536 };
        customPolygonRef.current = null;
        bodyPlacementRef.current = null;
        setScene('cylinder');
        setCylinderDiameter(spec.d);
        setInletSpeed(spec.u0);
        setTau0(spec.tau);
        setLesMode('auto');
        engine.setLesMode('auto');
        engine.setInletSpeed(spec.u0);
        engine.setTau0(spec.tau);
        engine.loadCylinder(spec.d);
        engine.flush();
        setSweepProgressLabel(`${idx + 1}/${total} (Re ${value})`);
      }
    },
    [inletSpeed, nacaCode, resetCaptureState],
  );

  const handleStartSweep = useCallback(
    (kind: 'airfoil-polar' | 're-sweep') => {
      if (!engineRef.current) return;
      const values = kind === 'airfoil-polar' ? [-4, 0, 4, 8, 12, 16] : [30, 60, 100, 150];
      setSweepPoints([]);
      setSweepKind(kind);
      setLastSweepKind(kind);
      setAnalysisTab('polar');
      engineRef.current.setSurfaceCpEnabled(false);
      sweepPlanRef.current = {
        kind,
        values,
        index: 0,
        pointStartedAt: Date.now(),
      };
      applySweepStep(kind, values[0], 0, values.length);
    },
    [applySweepStep],
  );

  const handleStopSweep = useCallback(() => {
    sweepPlanRef.current = null;
    setSweepKind(null);
    setSweepProgressLabel(null);
  }, []);

  useEffect(() => {
    const plan = sweepPlanRef.current;
    if (paused || !sweepKind || !plan || !snapshot) return;

    const elapsedMs = Date.now() - plan.pointStartedAt;
    // Wait long enough after flush() that stale telemetry from the prior step is cleared.
    if (elapsedMs < 1500) return;

    const settledReady = snapshot.settled && snapshot.convectiveTime >= 4;
    const timedOut = elapsedMs >= 38000;
    if (!settledReady && !timedOut) return;

    const paramVal = plan.values[plan.index];
    const cd = snapshot.settled ? snapshot.settledCd : snapshot.cd;
    const cl = snapshot.settled ? snapshot.settledCl : snapshot.cl;
    const point: SweepPoint = {
      param: paramVal,
      label: plan.kind === 'airfoil-polar' ? `${paramVal}°` : `Re ${paramVal}`,
      reynolds: snapshot.reynolds,
      cd,
      cl,
      clRms: snapshot.wakeUnsteadiness,
      ld: Math.abs(cd) > 1e-4 ? cl / cd : 0,
      st: snapshot.strouhal,
      roshkoSt: plan.kind === 're-sweep' && paramVal > 47 ? 0.212 * (1 - 21.2 / paramVal) : null,
      settled: snapshot.settled,
    };

    setSweepPoints((prev) => [...prev, point]);

    const nextIdx = plan.index + 1;
    if (nextIdx < plan.values.length) {
      plan.index = nextIdx;
      plan.pointStartedAt = Date.now();
      applySweepStep(plan.kind, plan.values[nextIdx], nextIdx, plan.values.length);
    } else {
      sweepPlanRef.current = null;
      setSweepKind(null);
      setSweepProgressLabel(null);
    }
  }, [applySweepStep, paused, snapshot, sweepKind]);

  const handleExportSweepCsv = useCallback(() => {
    const effectiveKind = sweepKind ?? lastSweepKind;
    if (sweepPoints.length === 0) return;
    const header =
      effectiveKind === 're-sweep'
        ? 'target_re,reynolds,cd,cl_mean,cl_rms,strouhal,roshko_st,settled'
        : 'aoa_deg,reynolds,cd,cl_mean,cl_rms,l_over_d,settled';
    const rows = sweepPoints.map((pt) =>
      effectiveKind === 're-sweep'
        ? `${pt.param},${pt.reynolds.toFixed(1)},${pt.cd.toFixed(5)},${pt.cl.toFixed(5)},${pt.clRms.toFixed(5)},${pt.st !== null ? pt.st.toFixed(5) : ''},${pt.roshkoSt !== null ? pt.roshkoSt.toFixed(5) : ''},${pt.settled}`
        : `${pt.param},${pt.reynolds.toFixed(1)},${pt.cd.toFixed(5)},${pt.cl.toFixed(5)},${pt.clRms.toFixed(5)},${pt.ld.toFixed(4)},${pt.settled}`,
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `aervexel-${effectiveKind ?? 'sweep'}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }, [lastSweepKind, sweepKind, sweepPoints]);

  const handleAnalysisTab = useCallback((next: AnalysisTab) => {
    setAnalysisTab(next);
    engineRef.current?.setSurfaceCpEnabled(next === 'surface-cp');
  }, []);

  const handleProbeMove = useCallback((clientX: number, clientY: number) => {
    const now = performance.now();
    if (now - lastProbeAtRef.current < 80) return;
    lastProbeAtRef.current = now;
    const sample = engineRef.current?.probeAt(clientX, clientY) ?? null;
    setProbe(sample);
  }, []);

  const handleCopyLabLink = useCallback(() => {
    const params = new URLSearchParams();
    if (tunnelMode === '3d') {
      const share = share3DRef.current;
      params.set('mode', '3d');
      if (share) {
        if (share.cadPreset) params.set('cad', share.cadPreset);
        params.set('grid3d', share.gridId);
        params.set('u0', share.inletSpeed.toFixed(3));
        params.set('tau', share.tau0.toFixed(3));
        params.set('les', share.lesMode);
        params.set(
          'aoa',
          (Math.round(share.transform.pitchDeg * 10) / 10).toString(),
        );
        params.set('yaw', (Math.round(share.transform.yawDeg * 10) / 10).toString());
        params.set('roll', (Math.round(share.transform.rollDeg * 10) / 10).toString());
        params.set('scale', share.transform.modelScale.toFixed(3));
        params.set('clearance', share.transform.groundClearance.toFixed(2));
        params.set('ground', share.groundMode);
        params.set('refarea', share.refAreaMode);
        params.set('wall3d', share.wallMode);
      }
    } else {
      params.set('scene', scene);
      params.set('grid', gridId);
      params.set(
        'view',
        viewMode === 'velocity-wake'
          ? 'velocity'
          : viewMode === 'pressure-cp'
            ? 'pressure'
            : 'smoke',
      );
      params.set('les', lesMode);
      params.set('wall', wallMode === 'halfway-bb' ? 'bb' : 'ibb');
      params.set('backend', backendKind === 'webgpu-compute' ? 'webgpu' : 'webgl2');
      params.set('cs', smagorinskyCs.toFixed(2));
      params.set('u0', inletSpeed.toFixed(3));
      params.set('tau', tau0.toFixed(3));
      if (scene === 'cylinder') params.set('d', String(cylinderDiameter));
      if (scene === 'plate' || scene === 'airfoil') params.set('aoa', String(plateAngle));
      if (scene === 'airfoil') params.set('naca', nacaCode);
      if (bodyPlacementRef.current?.cx !== undefined && bodyPlacementRef.current?.cy !== undefined) {
        params.set('cx', Math.round(bodyPlacementRef.current.cx).toString());
        params.set('cy', Math.round(bodyPlacementRef.current.cy).toString());
      }
      if (activeLabPreset) params.set('preset', activeLabPreset);
    }
    const nextUrl = `${window.location.origin}${window.location.pathname}?${params.toString()}`;
    window.history.replaceState(null, '', `?${params.toString()}`);
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(nextUrl).catch(() => undefined);
    }
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 1800);
  }, [
    activeLabPreset,
    backendKind,
    cylinderDiameter,
    gridId,
    inletSpeed,
    lesMode,
    nacaCode,
    plateAngle,
    scene,
    smagorinskyCs,
    tau0,
    tunnelMode,
    viewMode,
    wallMode,
  ]);

  const handleExportCsv = useCallback(() => {
    const series = snapshot?.forceSeries ?? [];
    if (series.length === 0) return;
    const mach = inletSpeed * Math.sqrt(3);
    const metaLines = [
      `# Aervexel 2D LBM Telemetry Export`,
      `# timestamp=${new Date().toISOString()}`,
      `# scene=${scene},backend=${snapshot?.backendKind ?? 'webgl2-mrt'},grid=${gridId} (${GRID_PRESETS[gridId].width}x${GRID_PRESETS[gridId].height})`,
      `# reynolds=${(snapshot?.reynolds ?? 0).toFixed(2)},mach=${mach.toFixed(4)},u0=${inletSpeed.toFixed(4)},tau0=${tau0.toFixed(4)}`,
      `# blockage_pct=${(snapshot?.mask.blockagePct ?? 0).toFixed(2)},wall=${wallMode},les_mode=${lesMode},les_active=${snapshot?.smagorinskyEnabled ?? false},solver=${mrtEnabled ? 'MRT' : 'BGK'}`,
      `# regime=${snapshot?.regimeState ?? 'developing'},cd_mean=${(snapshot?.settledCd ?? 0).toFixed(6)},cl_mean=${(snapshot?.settledCl ?? 0).toFixed(6)},cl_rms=${(snapshot?.wakeUnsteadiness ?? 0).toFixed(6)},strouhal=${snapshot?.strouhal !== null && snapshot?.strouhal !== undefined ? snapshot.strouhal.toFixed(5) : 'steady_or_none'}`,
      'steps,convective_t_star,cd,cl',
    ];
    const rows = series.map(
      (pt) =>
        `${pt.steps},${pt.convectiveTime.toFixed(4)},${pt.cd.toFixed(6)},${pt.cl.toFixed(6)}`,
    );
    const blob = new Blob([[...metaLines, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `aervexel-${scene}-${snapshot?.steps ?? 0}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }, [gridId, inletSpeed, lesMode, mrtEnabled, scene, snapshot, tau0, wallMode]);

  const handleExportReport = useCallback(() => {
    const engine = engineRef.current;
    const snap = snapshot ?? engine?.getSnapshot() ?? null;
    if (!snap) return;
    const stepStamp = snap.steps;
    const mach = inletSpeed * Math.sqrt(3);
    const report = {
      exportedAt: new Date().toISOString(),
      version: 'aervexel-lab-v2',
      parameters: {
        scene,
        labPreset: activeLabPreset,
        grid: snap.grid,
        backend: snap.backendKind,
        wallMode: snap.wallMode,
        solver: snap.mrtEnabled ? 'D2Q9-MRT' : 'D2Q9-BGK',
        lesMode: snap.lesMode,
        lesActive: snap.smagorinskyEnabled,
        smagorinskyCs: snap.smagorinskyCs,
        inletSpeed: snap.inletSpeed,
        tau0: snap.tau0,
        mach,
        cylinderDiameter: scene === 'cylinder' ? cylinderDiameter : undefined,
        nacaCode: scene === 'airfoil' ? nacaCode : undefined,
        angleDeg: scene === 'airfoil' || scene === 'plate' ? plateAngle : undefined,
      },
      telemetry: {
        steps: snap.steps,
        convectiveTime: snap.convectiveTime,
        regimeState: snap.regimeState,
        settled: snap.settled,
        reynolds: snap.reynolds,
        blockagePct: snap.mask.blockagePct,
        cdMean: snap.settledCd,
        cdInst: snap.cd,
        clMean: snap.settledCl,
        clRms: snap.wakeUnsteadiness,
        clPeakToPeak: snap.clPeakToPeak,
        clInst: snap.cl,
        strouhal: snap.strouhal,
        observedPeriods: snap.observedPeriods,
        nu0: snap.nu0,
        nuTurbMax: snap.nuTurbMax,
      },
      baselineComparison: baseline
        ? {
            baselineA: baseline.metrics,
            dragDeltaPct:
              Math.abs(baseline.metrics.cd) > 0.01
                ? ((snap.settledCd - baseline.metrics.cd) / Math.abs(baseline.metrics.cd)) * 100
                : null,
            liftDeltaPct:
              Math.abs(baseline.metrics.cl) > 0.02
                ? ((snap.settledCl - baseline.metrics.cl) / Math.abs(baseline.metrics.cl)) * 100
                : null,
          }
        : null,
    };

    const jsonBlob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const jsonUrl = URL.createObjectURL(jsonBlob);
    const aJson = document.createElement('a');
    aJson.href = jsonUrl;
    aJson.download = `aervexel-report-${scene}-${stepStamp}.json`;
    aJson.click();
    URL.revokeObjectURL(jsonUrl);

    if (engine) {
      void engine.capturePngBlob().then((pngBlob) => {
        if (!pngBlob) return;
        const pngUrl = URL.createObjectURL(pngBlob);
        const aPng = document.createElement('a');
        aPng.href = pngUrl;
        aPng.download = `aervexel-tunnel-${scene}-${stepStamp}.png`;
        aPng.click();
        URL.revokeObjectURL(pngUrl);
      });
    }
  }, [activeLabPreset, baseline, cylinderDiameter, inletSpeed, nacaCode, plateAngle, scene, snapshot]);

  const stats = snapshot?.mask;
  const regimeState = snapshot?.regimeState ?? 'developing';
  const settling = snapshot ? !snapshot.settled : true;
  const blockage = stats?.blockagePct ?? 0;
  const visionScene = isVisionScene(scene);
  const isDemoFeed = visionScene && !clipUrl && scene === 'desk';
  const sourceBadge = sourceInfo
    ? sourceInfo.kind === 'webcam'
      ? 'LIVE'
      : sourceInfo.kind === 'clip'
        ? 'CLIP'
        : 'DEMO'
    : 'DEMO';

  const status: StatusInfo = paused
    ? {
        label: 'Paused',
        toneClass: 'text-[var(--text-secondary)]',
        dotClass: 'bg-[var(--text-muted)]',
      }
    : snapFrozen
      ? snapshot?.settled
        ? {
            label: regimeState === 'shedding' ? 'Frozen · Shedding' : 'Frozen · Steady',
            toneClass: 'text-[var(--accent-cobalt-hi)]',
            dotClass: 'bg-[var(--accent-cobalt-hi)]',
          }
        : {
            label: 'Frozen · Developing',
            toneClass: 'text-[var(--accent-cobalt-hi)]',
            dotClass: 'bg-[var(--accent-cobalt-hi)] animate-pulse',
          }
      : calibrating
        ? {
            label: 'Calibrating',
            toneClass: 'text-[var(--accent-cobalt-hi)]',
            dotClass: 'bg-[var(--accent-cobalt-hi)] animate-pulse',
          }
        : !stats || stats.areaPx === 0
          ? {
              label: visionScene ? 'Show cutout' : 'Draw a shape',
              toneClass: 'text-[var(--text-secondary)]',
              dotClass: 'bg-[var(--text-muted)]',
            }
          : stats.touchesBorder
            ? {
                label: 'Open contour',
                toneClass: 'text-[var(--status-danger)]',
                dotClass: 'bg-[var(--status-danger)]',
              }
            : settling
              ? {
                  label: 'Developing',
                  toneClass: 'text-[var(--accent-cobalt-hi)]',
                  dotClass: 'bg-[var(--accent-cobalt-hi)] animate-pulse',
                }
              : regimeState === 'shedding'
                ? {
                    label: 'Settled · Shedding',
                    toneClass: 'text-[var(--status-settled)]',
                    dotClass: 'bg-[var(--status-settled)]',
                  }
                : {
                    label: 'Settled · Steady',
                    toneClass: 'text-[var(--status-settled)]',
                    dotClass: 'bg-[var(--status-settled)]',
                  };

  const cdValue = snapshot && snapshot.settled ? snapshot.settledCd.toFixed(2) : '—';
  const instCdValue =
    snapshot && stats && stats.areaPx > 0 ? snapshot.cd.toFixed(2) : '—';
  const clValue = snapshot && snapshot.settled ? formatSigned(snapshot.settledCl) : '—';
  const instClValue =
    snapshot && stats && stats.areaPx > 0 ? formatSigned(snapshot.cl) : '—';
  const wakeValue = snapshot && snapshot.settled ? snapshot.wakeUnsteadiness.toFixed(3) : '—';
  const strouhalValue =
    snapshot && snapshot.strouhal !== null
      ? snapshot.strouhal.toFixed(3)
      : regimeState === 'steady' && snapshot?.settled
        ? 'steady'
        : '—';
  const ldValue =
    snapshot && snapshot.settled && Math.abs(snapshot.settledCd) > 0.02
      ? (snapshot.settledCl / snapshot.settledCd).toFixed(2)
      : '—';
  const forceValue = snapshot ? snapshot.forceX.toFixed(3) : '—';
  const forceYValue = snapshot ? formatSigned(snapshot.forceY) : '—';
  const reValue =
    snapshot && stats && stats.areaPx > 0 ? Math.round(snapshot.reynolds).toString() : '—';
  const iouPct = stats ? (stats.maskIoUDelta * 100).toFixed(1) : '—';
  const calibrationPct = Math.round(calibrationProgress * 100);
  const settledWindow = snapshot
    ? `${snapshot.settledSamples} pts · ${snapshot.settledWindowSeconds.toFixed(1)} s`
    : '—';

  const baselineMetrics = baseline?.metrics ?? null;
  const compareReady = baselineMetrics !== null && snapshot !== null && snapshot.settled;
  const dragDeltaPct =
    baselineMetrics !== null &&
    snapshot !== null &&
    snapshot.settled &&
    Math.abs(baselineMetrics.cd) > 0.01
      ? ((snapshot.settledCd - baselineMetrics.cd) / Math.abs(baselineMetrics.cd)) * 100
      : null;
  const liftDeltaPct =
    baselineMetrics !== null &&
    snapshot !== null &&
    snapshot.settled &&
    Math.abs(baselineMetrics.cl) > 0.02
      ? ((snapshot.settledCl - baselineMetrics.cl) / Math.abs(baselineMetrics.cl)) * 100
      : null;
  const matchedScale =
    baselineMetrics !== null &&
    snapshot !== null &&
    snapshot.settled &&
    Math.abs(blockage - baselineMetrics.blockagePct) <= PHYSICS.matchedScaleTolerancePct;
  const scaleDeltaPct =
    compareReady && baselineMetrics !== null ? blockage - baselineMetrics.blockagePct : 0;
  const pinReady = snapFrozen && snapshot?.settled === true && !stats?.touchesBorder;
  const activeScene = SCENES.find((entry) => entry.id === scene) ?? SCENES[2];
  const gridSpec = GRID_PRESETS[gridId];
  const mcellsPerSec =
    snapshot && snapshot.fps > 0
      ? (gridSpec.width * gridSpec.height * snapshot.substeps * snapshot.fps) / 1_000_000
      : null;
  const glCaps = boot.status === 'ready' ? boot.caps : null;
  const timelineMax = snapshot?.requiredConvectiveTime ?? PHYSICS.convectiveSettleTime;
  const timelineT = Math.min(timelineMax, snapshot?.convectiveTime ?? 0);
  const timelinePct = timelineMax > 0 ? (timelineT / timelineMax) * 100 : 0;
  const stepsLabel = snapshot ? snapshot.settleSteps.toLocaleString('en-US') : '—';

  return (
    <main className="relative flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-viewport)] text-[var(--text-primary)]">
      {visionError ? (
        <div className="liquid-glass pointer-events-auto absolute left-1/2 top-20 z-50 w-[min(92vw,34rem)] -translate-x-1/2 rounded-2xl border border-[#DC2626]/40 px-4 py-2.5 text-[12px] leading-5 text-[var(--text-primary)] shadow-2xl">
          <div className="flex items-start justify-between gap-3">
            <p className="text-[var(--status-danger)]">{visionError}</p>
            <button
              type="button"
              onClick={() => setVisionError(null)}
              className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      <TopBar
        tunnelMode={tunnelMode}
        onTunnelModeChange={(next) => {
          setTunnelMode(next);
          setPaused(false);
        }}
        viewMode={viewMode}
        gridId={gridId}
        backendKind={snapshot?.backendKind ?? backendKind}
        gridVisible={gridVisible}
        particlesEnabled={particlesEnabled}
        status={tunnelMode === '3d' ? sync3DTopBar.status : status}
        fps={tunnelMode === '3d' ? sync3DTopBar.fps : snapshot ? snapshot.fps : null}
        mcellsPerSec={tunnelMode === '3d' ? sync3DTopBar.mcellsPerSec : mcellsPerSec}
        paused={paused}
        scopeOpen={scopeOpen}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        onToggleLeft={() => {
          setLeftOpen((prev) => {
            const next = !prev;
            if (next) setRightOpen(false);
            return next;
          });
        }}
        onToggleRight={() => {
          setRightOpen((prev) => {
            const next = !prev;
            if (next) setLeftOpen(false);
            return next;
          });
        }}
        onViewChange={handleView}
        onGridChange={handleGrid}
        onToggleGrid={toggleGrid}
        onToggleParticles={toggleParticles}
        onTogglePause={() => {
          if (tunnelMode === '3d') {
            setPaused((p) => !p);
          } else {
            togglePause();
          }
        }}
        onFlush={() => {
          if (tunnelMode === '3d') {
            setFlushNonce3D((n) => n + 1);
            setPaused(false);
          } else {
            flush();
          }
        }}
        onToggleScope={setScopeOpen}
        copiedLink={copiedLink}
        onCopyLabLink={handleCopyLabLink}
      />

      {tunnelMode === '3d' ? (
        <Workspace3D
          leftOpen={leftOpen}
          rightOpen={rightOpen}
          onCloseLeft={() => setLeftOpen(false)}
          onCloseRight={() => setRightOpen(false)}
          onSwitchTo2D={() => {
            setTunnelMode('2d');
            setPaused(false);
          }}
          paused={paused}
          onResume={() => setPaused(false)}
          flushNonce={flushNonce3D}
          fullscreen={fullscreen3D}
          onToggleFullscreen={() => setFullscreen3D((previous) => !previous)}
          onShareParams={handleShare3DParams}
          onTopBarSync={setSync3DTopBar}
        />
      ) : (
        /* Workbench 3-Zone Body: Left Controls Rail | Center Rectangular Tunnel Box | Right Telemetry Rail */
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {leftOpen || rightOpen ? (
            <button
              type="button"
              aria-label="Close open side panel"
              onClick={() => {
                setLeftOpen(false);
                setRightOpen(false);
              }}
              className="fixed inset-0 top-14 z-30 bg-black/55 backdrop-blur-[1px] lg:hidden"
            />
          ) : null}
        <LeftPanel
          open={leftOpen}
          onClose={() => setLeftOpen(false)}
          scene={scene}
          scenes={SCENES}
          activeSceneHint={activeScene.hint}
          onSceneChange={handleScene}
          activeLabPreset={activeLabPreset}
          onApplyLabPreset={handleApplyLabPreset}
          nacaCode={nacaCode}
          onNacaCodeChange={handleNacaCode}
          plateAngle={plateAngle}
          onPlateAngleChange={handlePlateAngle}
          cylinderDiameter={cylinderDiameter}
          onCylinderDiameterChange={handleCylinderDiameter}
          inletSpeed={inletSpeed}
          onInletSpeedChange={handleInletSpeed}
          tau0={tau0}
          onTau0Change={handleTau0}
          lesMode={lesMode}
          wallMode={wallMode}
          effectiveLes={snapshot?.smagorinskyEnabled ?? false}
          smagorinskyCs={smagorinskyCs}
          nuTurbMax={snapshot?.nuTurbMax ?? 0}
          reynolds={snapshot?.reynolds ?? 0}
          onCycleLesMode={handleCycleLesMode}
          onToggleWallMode={handleToggleWallMode}
          onSmagorinskyCsChange={handleSmagorinskyCs}
          mrtEnabled={mrtEnabled}
          onToggleMrt={handleToggleMrt}
          onPerturbWake={handlePerturbWake}
          sweepKind={sweepKind}
          sweepProgressLabel={sweepProgressLabel}
          onStartSweep={handleStartSweep}
          onStopSweep={handleStopSweep}
          wakeRakeEnabled={wakeRakeEnabled}
          wakeRakeXNorm={wakeRakeXNorm}
          onToggleWakeRake={handleToggleWakeRake}
          onWakeRakeXChange={handleWakeRakeXChange}
          geomInputRef={geomInputRef}
          onImportGeometryFile={handleImportGeometryFile}
          pboAsync={snapshot?.pboAsync ?? true}
          backendKind={snapshot?.backendKind ?? backendKind}
          onToggleBackend={handleToggleBackend}
          webGpuInfo={webGpuInfo}
          substeps={snapshot ? snapshot.substeps : null}
          glCaps={glCaps}
          gridId={gridId}
          onGridChange={handleGrid}
          viewMode={viewMode}
          onViewChange={handleView}
          gridVisible={gridVisible}
          particlesEnabled={particlesEnabled}
          onToggleGrid={toggleGrid}
          onToggleParticles={toggleParticles}
          visionScene={visionScene}
          maskMode={maskMode}
          onMaskModeChange={setMaskMode}
          sensitivity={sensitivity}
          onSensitivityChange={setSensitivity}
          lumaThreshold={lumaThreshold}
          onLumaThresholdChange={setLumaThreshold}
          invert={invert}
          onToggleInvert={() => setInvert((value) => !value)}
          multiElement={multiElement}
          onToggleMultiElement={() => setMultiElement((value) => !value)}
          onRunOtsu={runOtsu}
          rawMask={URL_OPTIONS.rawMask}
          brush={brush}
          onBrushChange={(next) => {
            setBrush(next);
            engineRef.current?.setBrushRadius(next);
          }}
          stats={stats}
          pipRef={pipRef}
          snapFrozen={snapFrozen}
          sourceBadge={sourceBadge}
          sourceLabel={sourceInfo?.label}
          calibrating={calibrating}
          calibrationPct={calibrationPct}
          onPrimaryAction={visionScene ? calibrate : flush}
          clipInputRef={clipInputRef}
          onClipFile={handleClipFile}
        />

        {/* Center Workbench Stage */}
        <section className="flex min-w-0 flex-1 flex-col bg-[var(--bg-viewport)] p-3 sm:p-4 lg:p-5">
          <div
            ref={tunnelBoxRef}
            onDragOver={handleCanvasDragOver}
            onDrop={handleCanvasDrop}
            className={
              isFullscreen
                ? 'fixed inset-0 z-50 flex flex-col bg-[var(--bg-tunnel)]'
                : 'relative min-h-0 w-full flex-1 overflow-hidden rounded-[22px] border border-white/80 bg-[var(--bg-tunnel)] ring-4 ring-white/35 shadow-[0_28px_72px_rgba(10,32,72,0.32),inset_0_1px_0_rgba(255,255,255,0.45)]'
            }
          >
              {/* Solver Wind Tunnel Canvas (remounts cleanly when toggling WebGL2 <-> WebGPU) */}
              <canvas
                key={backendKind}
                ref={canvasRef}
                aria-label="Aervexel simulation viewport"
                className={`block h-full w-full ${
                  scene === 'draw' || snapFrozen
                    ? 'cursor-crosshair'
                    : dragBodyRef.current
                      ? 'cursor-grabbing'
                      : hoveringBody
                        ? 'cursor-grab'
                        : 'cursor-default'
                }`}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={(event) => {
                  drawingRef.current = false;
                  dragBodyRef.current = null;
                  try {
                    event.currentTarget.releasePointerCapture(event.pointerId);
                  } catch {
                    // Ignore releases for pointers that were never captured.
                  }
                }}
                onPointerLeave={() => {
                  drawingRef.current = false;
                  dragBodyRef.current = null;
                  setHoveringBody(false);
                  setProbe(null);
                }}
                onContextMenu={(event) => {
                  if (scene === 'draw' || snapFrozen) event.preventDefault();
                }}
              />

              {/* Wake Rake vertical line + Surface Stagnation/Separation markers (matched to 2:1 tunnel channel) */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 m-auto aspect-[2/1] max-h-full max-w-full"
              >
                {wakeRakeEnabled ? (
                  <div
                    className="pointer-events-none absolute inset-y-0 w-px border-l border-dashed border-[#3B82F6]/85 shadow-[0_0_8px_rgba(59,130,246,0.45)]"
                    style={{ left: `${wakeRakeXNorm * 100}%` }}
                  >
                    <span className="telemetry-num absolute right-1.5 top-10 rounded-md border border-white/70 bg-white/80 px-1.5 py-0.5 text-[9px] font-medium text-[var(--accent-cobalt)] backdrop-blur-xl shadow-sm">
                      RAKE {snapshot?.wakeRake ? `x=${snapshot.wakeRake.xCell}` : `${Math.round(wakeRakeXNorm * 100)}%`}
                    </span>
                  </div>
                ) : null}

                {analysisTab === 'surface-cp' && snapshot && snapshot.surfaceFeatures.length > 0 ? (
                  <div className="pointer-events-none absolute inset-0">
                    {snapshot.surfaceFeatures.map((feat, idx) => (
                      <span
                        key={`${feat.kind}-${idx}`}
                        className={`absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--text-primary)] ${
                          feat.kind === 'stagnation'
                            ? 'bg-[var(--status-warn)] shadow-[0_0_8px_rgba(245,158,11,0.9)]'
                            : 'bg-[var(--status-danger)] shadow-[0_0_8px_rgba(239,68,68,0.9)]'
                        }`}
                        style={{
                          left: `${(feat.gridX / Math.max(gridSpec.width - 1, 1)) * 100}%`,
                          top: `${(1 - feat.gridY / Math.max(gridSpec.height - 1, 1)) * 100}%`,
                        }}
                      />
                    ))}
                  </div>
                ) : null}
              </div>

              {/* Top-left subtle tunnel coordinate/border tag */}
              <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2">
                {isFullscreen ? (
                  <span className="flex items-center gap-2 rounded-xl border border-white/75 bg-white/80 px-2.5 py-1 backdrop-blur-xl shadow-sm">
                    <img
                      src="/logo.png"
                      alt=""
                      width={16}
                      height={16}
                      className="h-4 w-4 rounded-sm object-cover"
                    />
                    <span className="font-display text-[13px] font-semibold text-[var(--text-primary)]">
                      Aervexel
                    </span>
                    <span className="h-3 w-px bg-[var(--border-default)]" />
                    <span className="telemetry-num text-[10px] text-[var(--text-secondary)]">
                      D2Q9 · {gridSpec.width}×{gridSpec.height}
                    </span>
                  </span>
                ) : (
                  <span className="telemetry-num rounded-xl border border-white/75 bg-white/80 px-2.5 py-1 text-[10px] font-medium text-[var(--text-primary)] backdrop-blur-xl shadow-sm">
                    D2Q9 · {gridSpec.width}×{gridSpec.height}
                  </span>
                )}
                {stats?.touchesBorder ? (
                  <span className="flex items-center gap-1 rounded-xl border border-[#DC2626]/40 bg-white/85 px-2.5 py-1 text-[10px] font-medium text-[var(--status-danger)] backdrop-blur-xl shadow-sm">
                    <Icon name="alert" className="h-3 w-3 shrink-0" />
                    Open contour — keep inside safe zone
                  </span>
                ) : null}
              </div>

              {/* Top-right tunnel controls: live c_d/c_l in fullscreen + Fullscreen Mode icon button */}
              <div className="absolute right-3 top-3 flex items-center gap-1.5">
                {isFullscreen ? (
                  <>
                    <div className="hidden items-center gap-2.5 rounded-xl border border-white/75 bg-white/80 px-2.5 py-1 font-mono text-[11px] backdrop-blur-xl shadow-sm sm:flex">
                      <span className={`flex items-center gap-1.5 font-sans font-medium ${status.toneClass}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`} />
                        {status.label}
                      </span>
                      <span className="h-3 w-px bg-[var(--border-default)]" />
                      <span className="telemetry-num text-[var(--text-secondary)]">
                        c<sub>d</sub> <strong className="font-medium text-[var(--text-primary)]">{cdValue}</strong>
                      </span>
                      <span className="telemetry-num text-[var(--text-secondary)]">
                        c<sub>l</sub> <strong className="font-medium text-[var(--text-primary)]">{clValue}</strong>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={toggleSnap}
                      title="Snap & freeze (Space)"
                      className={`rounded-xl border px-2.5 py-1 text-[11px] font-medium backdrop-blur-xl shadow-sm transition-colors ${
                        snapFrozen
                          ? 'border-[var(--accent-cobalt)] bg-[var(--accent-cobalt)] text-white'
                          : 'border-white/75 bg-white/80 text-[var(--text-primary)] hover:bg-white'
                      }`}
                    >
                      {snapFrozen ? 'Live' : 'Freeze'}
                    </button>
                  </>
                ) : null}

                <button
                  type="button"
                  onClick={toggleFullscreen}
                  title={isFullscreen ? 'Exit fullscreen (F / Esc)' : 'Fullscreen mode (F)'}
                  aria-label={isFullscreen ? 'Exit fullscreen' : 'Open fullscreen'}
                  className="flex h-7 items-center gap-1.5 rounded-xl border border-white/75 bg-white/80 px-2.5 text-[11px] font-medium text-[var(--text-primary)] backdrop-blur-xl shadow-sm transition-colors hover:bg-white"
                >
                  <Icon name={isFullscreen ? 'compress' : 'expand'} className="h-3.5 w-3.5 text-[var(--accent-cobalt-hi)]" />
                  <span className="hidden sm:inline">{isFullscreen ? 'Exit' : 'Fullscreen'}</span>
                </button>
              </div>
            </div>

          <FlowOverlay
            viewMode={viewMode}
            probe={probe}
            snapFrozen={snapFrozen}
            pinReady={pinReady}
            baselinePinned={baseline !== null}
            onToggleSnap={toggleSnap}
            onPinBaseline={pinBaseline}
            onFlush={flush}
          />

          <div className="mt-2 w-full">
            <ForceTraceChart
              tab={analysisTab}
              onTabChange={handleAnalysisTab}
              series={snapshot?.forceSeries ?? []}
              spectrum={snapshot?.spectrum ?? []}
              surfaceCp={snapshot?.surfaceCp ?? []}
              surfaceFeatures={snapshot?.surfaceFeatures ?? []}
              wakeRake={snapshot?.wakeRake ?? null}
              sweepPoints={sweepPoints}
              sweepKind={sweepKind ?? lastSweepKind}
              baseline={baseline}
              settled={Boolean(snapshot?.settled)}
              regimeState={regimeState}
              settledCd={snapshot?.settledCd ?? 0}
              instCd={snapshot && stats && stats.areaPx > 0 ? snapshot.cd : null}
              settledCl={snapshot?.settledCl ?? 0}
              instCl={snapshot && stats && stats.areaPx > 0 ? snapshot.cl : null}
              clRms={snapshot?.wakeUnsteadiness ?? 0}
              strouhal={snapshot?.strouhal ?? null}
              onExportCsv={handleExportCsv}
              onExportSweepCsv={handleExportSweepCsv}
            />
          </div>
        </section>

        <RightPanel
          open={rightOpen}
          onClose={() => setRightOpen(false)}
          status={status}
          activeSceneLabel={activeScene.label}
          isCylinderScene={scene === 'cylinder'}
          visionScene={visionScene}
          sourceBadge={sourceBadge}
          isDemoFeed={isDemoFeed}
          cdValue={cdValue}
          instCdValue={instCdValue}
          clValue={clValue}
          instClValue={instClValue}
          clRmsValue={wakeValue}
          observedPeriods={snapshot?.observedPeriods ?? 0}
          blockage={blockage}
          reValue={reValue}
          reynolds={snapshot?.reynolds ?? 0}
          inletSpeed={inletSpeed}
          iouPct={iouPct}
          maskMotionExceeds={Boolean(stats && stats.maskIoUDelta > PHYSICS.maskMotionThreshold)}
          componentCount={stats?.componentCount ?? 0}
          touchesBorder={Boolean(stats?.touchesBorder)}
          settledWindow={settledWindow}
          wakeValue={wakeValue}
          strouhalValue={strouhalValue}
          strouhalNum={snapshot?.strouhal ?? null}
          ldValue={ldValue}
          wakeRakeCd={snapshot?.wakeRake ? snapshot.wakeRake.cdWake : null}
          forceValue={forceValue}
          forceYValue={forceYValue}
          displayAreaPx={
            displaySilhouette ? displaySilhouette.areaPx : stats ? stats.areaPx : null
          }
          snapFrozen={snapFrozen}
          onToggleSnap={toggleSnap}
          pinReady={pinReady}
          onPinBaseline={pinBaseline}
          baseline={baseline}
          onClearBaseline={clearBaseline}
          onExportReport={handleExportReport}
          trimBrush={trimBrush}
          onTrimBrushChange={setTrimBrush}
          baselineNote={baselineNote}
          baselineMetrics={baselineMetrics}
          compareReady={compareReady}
          dragDeltaPct={dragDeltaPct}
          liftDeltaPct={liftDeltaPct}
          matchedScale={matchedScale}
          scaleDeltaPct={scaleDeltaPct}
          formatSigned={formatSigned}
          formatDeltaPct={formatDeltaPct}
          timelineMax={timelineMax}
          timelineT={timelineT}
          timelinePct={timelinePct}
          stepsLabel={stepsLabel}
          scopeOpen={scopeOpen}
          onToggleScope={setScopeOpen}
        />
        </div>
      )}

      {tunnelMode === '2d' && boot.status === 'probing' ? (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-[var(--bg-viewport)]">
          <div className="flex items-center gap-3 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-5 py-3 shadow-2xl">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[var(--accent-cobalt-hi)]" />
            <p className="font-mono text-xs tracking-wide text-[var(--text-secondary)]">
              Probing WebGL2 float MRT…
            </p>
          </div>
        </div>
      ) : null}

      {tunnelMode === '2d' && boot.status === 'blocked' ? (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-6 backdrop-blur-md">
          <section className="liquid-glass w-full max-w-lg rounded-2xl border border-[#DC2626]/40 p-6 shadow-2xl">
            <h1 className="text-sm font-semibold text-[var(--status-danger)]">
              Boot blocked — Aervexel will not render a silent black canvas.
            </h1>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs leading-5 text-[var(--text-primary)]">
              {boot.failures.map((failure) => (
                <li key={failure}>{failure}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs leading-5 text-[var(--text-secondary)]">
              Enable hardware acceleration, update the browser or GPU driver, or switch to a desktop
              Chrome/Edge/Firefox build. The solver requires float render targets, 4 MRT
              attachments, and a complete RGBA32F framebuffer.
            </p>
          </section>
        </div>
      ) : null}
    </main>
  );
}
