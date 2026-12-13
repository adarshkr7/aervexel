import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { bootGlContext, type GlCapabilities } from './engine/glContext';
import { LbmEngine } from './engine/LbmEngine';
import { safeZoneFor } from './engine/presets';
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
  type ForceTrace,
  type GridPresetId,
  type MaskMode,
  type ViewMode,
  type VisionTrace,
  type VisionTraceSample,
} from './types/simulation';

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

type SceneId = 'cylinder' | 'plate' | 'desk' | 'webcam' | 'draw';
type VisionSceneId = 'desk' | 'webcam';

interface UrlOptions {
  readonly scene: SceneId;
  readonly grid: GridPresetId;
  readonly view: ViewMode;
  readonly smagorinsky: boolean;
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
}

function readUrlOptions(): UrlOptions {
  const params = new URLSearchParams(window.location.search);
  const sceneParam = params.get('scene');
  let scene: SceneId = 'desk';
  if (sceneParam === 'cylinder') scene = 'cylinder';
  else if (sceneParam === 'plate') scene = 'plate';
  else if (sceneParam === 'webcam') scene = 'webcam';
  else if (sceneParam === 'draw' || sceneParam === 'empty') scene = 'draw';
  else if (sceneParam === 'desk') scene = 'desk';

  const grid: GridPresetId = params.get('grid') === 'fast' ? 'fast' : 'standard';
  const view: ViewMode = params.get('view') === 'velocity' ? 'velocity-wake' : 'smoke-vorticity';
  const smagorinsky = params.get('smag') !== '0';
  const subRaw = Number(params.get('sub'));
  const substeps =
    Number.isFinite(subRaw) && subRaw >= 1 && subRaw <= 12 ? Math.round(subRaw) : null;
  const dRaw = Number(params.get('d'));
  const cylinderDiameter =
    Number.isFinite(dRaw) && dRaw >= 8 && dRaw <= 96 ? Math.round(dRaw) : null;
  const traceFlags = new Set(
    (params.get('trace') ?? '')
      .split(',')
      .map((flag) => flag.trim())
      .filter(Boolean),
  );
  return {
    scene,
    grid,
    view,
    smagorinsky,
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
  };
}

const URL_OPTIONS = readUrlOptions();

const SCENES: readonly { readonly id: SceneId; readonly label: string; readonly hint: string }[] = [
  { id: 'cylinder', label: 'Cylinder', hint: 'D = 32 validation body' },
  { id: 'plate', label: 'Plate 12°', hint: 'Angled card section' },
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

function applyScene(engine: LbmEngine, scene: SceneId): void {
  if (scene === 'cylinder') engine.loadCylinder(URL_OPTIONS.cylinderDiameter ?? undefined);
  else if (scene === 'plate') engine.loadPlate(12);
  else if (scene === 'draw') engine.clearMask();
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

type IconName =
  | 'sliders'
  | 'x'
  | 'gauge'
  | 'location'
  | 'camera'
  | 'check'
  | 'plus'
  | 'snowflake'
  | 'pin'
  | 'refresh'
  | 'pause'
  | 'play'
  | 'grid'
  | 'eye'
  | 'target'
  | 'brush'
  | 'chevron'
  | 'alert'
  | 'layers'
  | 'wave';

function Icon({ name, className = 'h-4 w-4' }: { readonly name: IconName; readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === 'sliders' ? (
        <>
          <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h10M18 18h2" />
          <circle cx="16" cy="6" r="2" />
          <circle cx="10" cy="12" r="2" />
          <circle cx="16" cy="18" r="2" />
        </>
      ) : null}
      {name === 'x' ? <path d="M6 6l12 12M18 6L6 18" /> : null}
      {name === 'gauge' ? (
        <>
          <path d="M4 15a8 8 0 1 1 16 0" />
          <path d="M12 15l3.5-3.5" />
          <circle cx="12" cy="15" r="1.2" />
        </>
      ) : null}
      {name === 'location' ? (
        <>
          <path d="M12 21s6-5.2 6-10a6 6 0 1 0-12 0c0 4.8 6 10 6 10z" />
          <circle cx="12" cy="11" r="2.2" />
        </>
      ) : null}
      {name === 'camera' ? (
        <>
          <path d="M4 8h3l1.5-2h7L17 8h3v10H4z" />
          <circle cx="12" cy="13" r="3" />
        </>
      ) : null}
      {name === 'check' ? <path d="M5 12.5l4 4L19 7" /> : null}
      {name === 'plus' ? <path d="M12 5v14M5 12h14" /> : null}
      {name === 'snowflake' ? (
        <>
          <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9" />
          <path d="M9.5 4.5L12 6l2.5-1.5M9.5 19.5L12 18l2.5 1.5" />
        </>
      ) : null}
      {name === 'pin' ? (
        <>
          <path d="M9 3h6l-1 5 3 3v2H7v-2l3-3-1-5z" />
          <path d="M12 13v8" />
        </>
      ) : null}
      {name === 'refresh' ? (
        <>
          <path d="M20 11a8 8 0 1 0-2.3 6.3" />
          <path d="M20 4v7h-7" />
        </>
      ) : null}
      {name === 'pause' ? <path d="M9 5v14M15 5v14" /> : null}
      {name === 'play' ? <path d="M8 5l11 7-11 7z" /> : null}
      {name === 'grid' ? (
        <path d="M4 4h16v16H4zM4 9.3h16M4 14.7h16M9.3 4v16M14.7 4v16" />
      ) : null}
      {name === 'eye' ? (
        <>
          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" />
          <circle cx="12" cy="12" r="2.5" />
        </>
      ) : null}
      {name === 'target' ? (
        <>
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="3.5" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </>
      ) : null}
      {name === 'brush' ? (
        <>
          <path d="M4 20l4-1 10-10-3-3L5 16z" />
          <path d="M14 6l3 3" />
        </>
      ) : null}
      {name === 'chevron' ? <path d="M6 9l6 6 6-6" /> : null}
      {name === 'alert' ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v5M12 16h.01" />
        </>
      ) : null}
      {name === 'layers' ? (
        <>
          <path d="M12 3l9 5-9 5-9-5z" />
          <path d="M3 13l9 5 9-5" />
        </>
      ) : null}
      {name === 'wave' ? <path d="M3 12c2-4 4-4 6 0s4 4 6 0 4-4 6 0" /> : null}
    </svg>
  );
}

function DockTile({
  icon,
  label,
  meta,
  active = false,
  disabled = false,
  title,
  onClick,
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly meta: string;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`flex min-w-0 items-center gap-2 rounded-xl border px-2 py-1.5 text-left transition ${
        active
          ? 'border-cyan-400/40 bg-cyan-400/10'
          : 'border-white/[0.07] bg-white/[0.02] hover:border-white/15 hover:bg-white/[0.05]'
      } ${disabled ? 'cursor-not-allowed opacity-40' : ''}`}
    >
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
          active ? 'bg-cyan-400/15 text-cyan-200' : 'bg-white/[0.04] text-slate-400'
        }`}
      >
        <Icon name={icon} className="h-3.5 w-3.5" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[10px] font-medium text-slate-200">{label}</span>
        <span className="block truncate font-mono text-[8px] uppercase tracking-[0.12em] text-slate-500">
          {meta}
        </span>
      </span>
    </button>
  );
}

function PresetCard({
  label,
  detail,
  active,
  onClick,
}: {
  readonly label: string;
  readonly detail: string;
  readonly active: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative overflow-hidden rounded-xl border p-2.5 text-left transition ${
        active
          ? 'border-cyan-400/50 bg-cyan-400/[0.08]'
          : 'border-white/[0.08] bg-[#0a1424]/70 hover:border-white/20'
      }`}
    >
      <span className="flex items-center justify-between gap-2">
        <span className={`text-[11px] font-medium ${active ? 'text-slate-100' : 'text-slate-300'}`}>
          {label}
        </span>
        <span
          className={`flex h-3 w-3 items-center justify-center rounded-full border ${
            active ? 'border-cyan-300' : 'border-slate-600'
          }`}
        >
          {active ? <span className="h-1.5 w-1.5 rounded-full bg-cyan-300" /> : null}
        </span>
      </span>
      <span className="mt-0.5 block font-mono text-[9px] text-slate-500">{detail}</span>
      <span className="mt-2 block h-0.5 overflow-hidden rounded-full bg-white/[0.06]">
        <span
          className={`block h-full rounded-full ${
            active ? 'w-full bg-gradient-to-r from-cyan-400/70 to-blue-400/70' : 'w-1/3 bg-slate-600/70'
          }`}
        />
      </span>
    </button>
  );
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<LbmEngine | null>(null);
  const pipelineRef = useRef<MaskPipeline | null>(null);
  const drawingRef = useRef(false);
  const eraseRef = useRef(false);
  const frozenRef = useRef(false);
  const clipObjectUrlRef = useRef<string | null>(null);
  const clipInputRef = useRef<HTMLInputElement | null>(null);
  const smoothedSilhouetteRef = useRef<SmoothedSilhouette | null>(null);
  const lastSilhouetteAtRef = useRef(0);

  const [boot, setBoot] = useState<BootState>({ status: 'probing' });
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [displaySilhouette, setDisplaySilhouette] = useState<SmoothedSilhouette | null>(null);
  const [scene, setScene] = useState<SceneId>(URL_OPTIONS.scene);
  const [gridId, setGridId] = useState<GridPresetId>(URL_OPTIONS.grid);
  const [viewMode, setViewMode] = useState<ViewMode>(URL_OPTIONS.view);
  const [paused, setPaused] = useState(false);
  const [gridVisible, setGridVisible] = useState(false);
  const [brush, setBrush] = useState(5);

  const [snapFrozen, setSnapFrozen] = useState(false);
  const [baseline, setBaseline] = useState<BaselineA | null>(null);
  const [baselineNote, setBaselineNote] = useState<string | null>(null);
  const [trimBrush, setTrimBrush] = useState(6);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);

  const [maskMode, setMaskMode] = useState<MaskMode>('empty-desk');
  const [sensitivity, setSensitivity] = useState(60);
  const [lumaThreshold, setLumaThreshold] = useState(128);
  const [invert, setInvert] = useState(false);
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
    const canvas = canvasRef.current;
    if (!canvas) return;

    const grid = GRID_PRESETS[gridId];
    let engine: LbmEngine | null = null;

    const result = bootGlContext({ grid, canvas });
    if (!result.ok) {
      setBoot({ status: 'blocked', failures: result.failures });
      return;
    }

    setBoot({ status: 'ready', caps: result.caps });

    try {
      engine = new LbmEngine({
        gl: result.gl,
        canvas,
        grid,
        smagorinskyEnabled: URL_OPTIONS.smagorinsky,
        fixedSubsteps: URL_OPTIONS.substeps,
        onTelemetry: setSnapshot,
      });
      engineRef.current = engine;
      if (!isVisionScene(scene)) applyScene(engine, scene);
      else engine.clearMask();
      engine.setViewMode(viewMode);
      engine.setBrushRadius(brush);
      engine.setGridVisible(gridVisible);
      if (URL_OPTIONS.forceTrace) {
        engine.enableForceTrace(true);
        const traceEngine = engine;
        window.__aervexelTrace = {
          exportForceTrace: () => traceEngine.exportForceTrace(),
          getSnapshot: () => traceEngine.getSnapshot(),
        };
      }
      engine.start();
    } catch (error) {
      setBoot({
        status: 'blocked',
        failures: [error instanceof Error ? error.message : String(error)],
      });
    }

    const onContextLost = (event: Event) => {
      event.preventDefault();
      setBoot({
        status: 'blocked',
        failures: ['The WebGL2 context was lost. Reload the page to rebuild the tunnel.'],
      });
    };
    canvas.addEventListener('webglcontextlost', onContextLost);

    return () => {
      canvas.removeEventListener('webglcontextlost', onContextLost);
      engine?.destroy();
      engineRef.current = null;
      delete window.__aervexelTrace;
      delete window.__aervexelVision;
      setSnapshot(null);
    };
    // Mount-only: settings changes are pushed through the handlers below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    if (boot.status !== 'ready') return;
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

      ctx.fillStyle = 'rgba(8, 15, 26, 0.30)';
      ctx.fillRect(0, 0, canvas.width, top);
      ctx.fillRect(0, bottom, canvas.width, canvas.height - bottom);
      ctx.fillRect(0, top, left, bottom - top);
      ctx.fillRect(right, top, canvas.width - right, bottom - top);

      ctx.strokeStyle = 'rgba(78, 157, 218, 0.9)';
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
      if (frozenRef.current) return;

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
    });
  }, [maskMode, sensitivity, lumaThreshold, invert]);

  useEffect(
    () => () => {
      if (clipObjectUrlRef.current) URL.revokeObjectURL(clipObjectUrlRef.current);
    },
    [],
  );

  const resetCaptureState = useCallback(() => {
    frozenRef.current = false;
    setSnapFrozen(false);
    setBaseline(null);
    setBaselineNote(null);
    engineRef.current?.clearBaselineA();
    smoothedSilhouetteRef.current = null;
    lastSilhouetteAtRef.current = 0;
    setDisplaySilhouette(null);
  }, []);

  const handleScene = useCallback(
    (next: SceneId) => {
      resetCaptureState();
      setVisionError(null);
      setScene(next);
      if (next === scene && isVisionScene(next)) {
        setVisionNonce((value) => value + 1);
        return;
      }
      const engine = engineRef.current;
      if (!engine) return;
      if (next === 'cylinder' || next === 'plate' || next === 'draw') {
        engine.setVideoActive(false);
        applyScene(engine, next);
      } else {
        engine.clearMask();
      }
    },
    [resetCaptureState, scene],
  );

  const handleGrid = useCallback(
    (next: GridPresetId) => {
      resetCaptureState();
      setGridId(next);
      const engine = engineRef.current;
      if (!engine) return;
      engine.setGrid(GRID_PRESETS[next]);
      // Vision pipelines are grid-sized, so rebuild them at the new resolution.
      if (isVisionScene(scene)) {
        engine.clearMask();
        setVisionNonce((value) => value + 1);
      } else if (scene !== 'draw') applyScene(engine, scene);
    },
    [resetCaptureState, scene],
  );

  const handleView = useCallback((next: ViewMode) => {
    setViewMode(next);
    engineRef.current?.setViewMode(next);
  }, []);

  const togglePause = useCallback(() => {
    setPaused((previous) => {
      const next = !previous;
      engineRef.current?.setPaused(next);
      return next;
    });
  }, []);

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
    setGridVisible((previous) => {
      const next = !previous;
      engineRef.current?.setGridVisible(next);
      return next;
    });
  }, []);

  const calibrate = useCallback(() => {
    const pipeline = pipelineRef.current;
    if (!pipeline) return;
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

  const handleClipFile = useCallback((event: ChangeEvent<HTMLInputElement>) => {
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
  }, [resetCaptureState]);

  useEffect(() => {
    engineRef.current?.setBrushRadius(brush);
  }, [brush]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (event.code === 'Space') {
        event.preventDefault();
        toggleSnap();
      } else if (event.key === 'p' || event.key === 'P') {
        togglePause();
      } else if (event.key === 'b' || event.key === 'B') {
        pinBaseline();
      } else if (event.key === 'r' || event.key === 'R') {
        flush();
      } else if (event.key === '1') {
        handleView('smoke-vorticity');
      } else if (event.key === '2') {
        handleView('velocity-wake');
      } else if (event.key === 'g' || event.key === 'G') {
        toggleGrid();
      } else if (event.key === 'c' || event.key === 'C') {
        calibrate();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [calibrate, flush, handleView, pinBaseline, toggleGrid, togglePause, toggleSnap]);

  const paintFromEvent = useCallback((event: ReactPointerEvent<HTMLCanvasElement>, down: boolean) => {
    const trimming = scene !== 'draw' && frozenRef.current;
    if (scene !== 'draw' && !trimming) return;
    const engine = engineRef.current;
    if (!engine) return;
    if (down) {
      // Trim mode is erase-first (holding stick/fingers); Shift-drag paints
      // solid back. Draw mode keeps its original Shift/right-click eraser.
      eraseRef.current = trimming ? !event.shiftKey : event.shiftKey || event.button === 2;
      drawingRef.current = true;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture can fail if the pointer was already released.
      }
    }
    if (!drawingRef.current) return;
    engine.setBrushRadius(scene === 'draw' ? brush : trimBrush);
    engine.paintAt(event.clientX, event.clientY, eraseRef.current);
  }, [brush, scene, trimBrush]);

  const stats = snapshot?.mask;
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

  const status = paused
    ? { label: 'Paused', tone: 'text-slate-400', dot: 'bg-slate-500' }
    : snapFrozen
      ? snapshot?.settled
        ? { label: 'Frozen · settled', tone: 'text-cyan-200', dot: 'bg-cyan-300' }
        : { label: 'Frozen · settling…', tone: 'text-cyan-200', dot: 'bg-cyan-300 animate-pulse' }
      : calibrating
        ? { label: 'Calibrating…', tone: 'text-cyan-300', dot: 'bg-cyan-400 animate-pulse' }
        : !stats || stats.areaPx === 0
          ? {
              label: visionScene ? 'Show cutout' : 'Draw a shape',
              tone: 'text-slate-400',
              dot: 'bg-slate-600',
            }
          : settling
            ? { label: 'Settling…', tone: 'text-amber-300', dot: 'bg-amber-400 animate-pulse' }
            : stats.touchesBorder
              ? { label: 'Open contour', tone: 'text-amber-300', dot: 'bg-amber-400' }
              : { label: 'Settled', tone: 'text-emerald-300', dot: 'bg-emerald-400' };

  const cdValue = snapshot && snapshot.settled ? snapshot.settledCd.toFixed(2) : '—';
  const clValue = snapshot && snapshot.settled ? formatSigned(snapshot.settledCl) : '—';
  const wakeValue = snapshot && snapshot.settled ? snapshot.wakeUnsteadiness.toFixed(3) : '—';
  const forceValue = snapshot ? snapshot.forceX.toFixed(3) : '—';
  const reValue =
    snapshot && stats && stats.areaPx > 0 ? Math.round(snapshot.reynolds).toString() : '—';
  const iouPct = stats ? (stats.maskIoUDelta * 100).toFixed(1) : '—';
  const calibrationPct = Math.round(calibrationProgress * 100);
  const settledWindow = snapshot
    ? `${snapshot.settledSamples}/${PHYSICS.settledWindowSamples} · ${snapshot.settledWindowSeconds.toFixed(1)} s`
    : '—';

  const baselineMetrics = baseline?.metrics ?? null;
  const compareReady = baselineMetrics !== null && snapshot !== null && snapshot.settled;
  const dragDeltaPct =
    baselineMetrics !== null && snapshot !== null && snapshot.settled &&
    Math.abs(baselineMetrics.cd) > 0.01
      ? ((snapshot.settledCd - baselineMetrics.cd) / Math.abs(baselineMetrics.cd)) * 100
      : null;
  const liftDeltaPct =
    baselineMetrics !== null && snapshot !== null && snapshot.settled &&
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
  const viewLabel = viewMode === 'smoke-vorticity' ? 'Smoke + Vorticity' : 'Velocity + Wake';
  const gridLabel = GRID_PRESETS[gridId].label;
  const timelineMax = 8;
  const timelineT = Math.min(timelineMax, snapshot?.convectiveTime ?? 0);
  const timelinePct = (timelineT / timelineMax) * 100;
  const gaugeCircumference = 2 * Math.PI * 82;
  const gaugeFraction = Math.min(1, blockage / PHYSICS.highBlockagePct);
  const stepsLabel = snapshot ? snapshot.steps.toLocaleString('en-US') : '—';


  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#070e19] text-slate-200">
      <canvas
        ref={canvasRef}
        aria-label="Aervexel simulation viewport"
        className={`absolute inset-0 h-full w-full ${scene === 'draw' || snapFrozen ? 'cursor-crosshair' : 'cursor-default'}`}
        onPointerDown={(event) => paintFromEvent(event, true)}
        onPointerMove={(event) => paintFromEvent(event, false)}
        onPointerUp={(event) => {
          drawingRef.current = false;
          try {
            event.currentTarget.releasePointerCapture(event.pointerId);
          } catch {
            // Ignore releases for pointers that were never captured.
          }
        }}
        onPointerLeave={() => {
          drawingRef.current = false;
        }}
        onContextMenu={(event) => {
          if (scene === 'draw' || snapFrozen) event.preventDefault();
        }}
      />

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_52%_46%,rgba(20,64,104,0.16),transparent_58%),linear-gradient(to_bottom,rgba(5,10,18,0.7),transparent_22%,transparent_72%,rgba(5,10,18,0.6))]"
      />

      {visionError ? (
        <div className="pointer-events-auto absolute left-1/2 top-20 z-40 w-[min(92vw,34rem)] -translate-x-1/2 rounded-2xl bg-amber-950/85 px-4 py-2.5 text-[11px] leading-5 text-amber-100 shadow-xl backdrop-blur">
          <div className="flex items-start justify-between gap-3">
            <p>{visionError}</p>
            <button
              type="button"
              onClick={() => setVisionError(null)}
              className="rounded-full px-2 py-0.5 text-[10px] text-amber-200/80 transition hover:bg-amber-300/10 hover:text-amber-100"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      {/* Floating measurement tags over the tunnel */}
      <div className="pointer-events-none absolute inset-0 z-[5] hidden lg:block">
        <div className="absolute left-[33%] top-[34%] flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-cyan-300 shadow-[0_0_10px_2px_rgba(34,211,238,0.55)]" />
          <span className="rounded-md border border-cyan-400/25 bg-[#07121f]/80 px-2 py-0.5 font-mono text-[10px] text-cyan-100 backdrop-blur">
            c_d {cdValue}
          </span>
        </div>
        <div className="absolute left-[57%] top-[47%] flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-amber-300 shadow-[0_0_10px_2px_rgba(251,191,36,0.45)]" />
          <span className="rounded-md border border-amber-300/20 bg-[#07121f]/80 px-2 py-0.5 font-mono text-[10px] text-amber-100 backdrop-blur">
            c_l {clValue}
          </span>
        </div>
        <div className="absolute left-[58%] top-[29%] flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-slate-300" />
          <span className="rounded-md border border-white/10 bg-[#07121f]/80 px-2 py-0.5 font-mono text-[10px] text-slate-200 backdrop-blur">
            t* {snapshot ? snapshot.convectiveTime.toFixed(2) : '—'}
          </span>
        </div>
      </div>

      {/* ---------------------------------------------------------- left panel */}
      {leftOpen ? (
        <section className="hud-panel pointer-events-auto absolute left-4 top-4 z-20 flex max-h-[calc(100vh-7rem)] w-[292px] flex-col overflow-hidden">
          <div className="panel-head">
            <p className="panel-title">
              <Icon name="sliders" className="h-3.5 w-3.5 text-cyan-300" />
              Tunnel parameters
            </p>
            <button
              type="button"
              onClick={() => setLeftOpen(false)}
              className="icon-ghost"
              title="Collapse parameters"
              aria-label="Collapse parameters"
            >
              <Icon name="x" className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="panel-scroll flex-1 space-y-3.5 overflow-y-auto p-3.5">
            <div>
              <p className="field-label">Scene</p>
              <div className="relative mt-1.5">
                <Icon
                  name="location"
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
                />
                <select
                  value={scene}
                  onChange={(event) => handleScene(event.target.value as SceneId)}
                  className="select-box pl-8 pr-7"
                  aria-label="Scene"
                >
                  {SCENES.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.label}
                    </option>
                  ))}
                </select>
                <Icon
                  name="chevron"
                  className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
                />
              </div>
              <p className="mt-1 text-[9px] leading-4 text-slate-600">{activeScene.hint}</p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <p className="field-label">Grid</p>
                <div className="relative mt-1.5">
                  <select
                    value={gridId}
                    onChange={(event) => handleGrid(event.target.value as GridPresetId)}
                    className="select-box pr-6"
                    aria-label="Grid resolution"
                  >
                    <option value="standard">384 × 192</option>
                    <option value="fast">256 × 128</option>
                  </select>
                  <Icon
                    name="chevron"
                    className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-500"
                  />
                </div>
              </div>
              <div>
                <p className="field-label">View</p>
                <div className="relative mt-1.5">
                  <select
                    value={viewMode}
                    onChange={(event) => handleView(event.target.value as ViewMode)}
                    className="select-box pr-6"
                    aria-label="View mode"
                  >
                    <option value="smoke-vorticity">Smoke</option>
                    <option value="velocity-wake">Velocity</option>
                  </select>
                  <Icon
                    name="chevron"
                    className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-500"
                  />
                </div>
              </div>
            </div>

            {visionScene ? (
              <>
                <div>
                  <div className="flex items-baseline justify-between">
                    <p className="field-label">
                      {maskMode === 'empty-desk' ? 'Sensitivity' : 'Luma threshold'}
                    </p>
                    <span className="font-mono text-[10px] text-slate-300">
                      {maskMode === 'empty-desk' ? sensitivity : lumaThreshold}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={maskMode === 'empty-desk' ? 100 : 255}
                    value={maskMode === 'empty-desk' ? sensitivity : lumaThreshold}
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      if (maskMode === 'empty-desk') setSensitivity(value);
                      else setLumaThreshold(value);
                    }}
                    className="mt-2 h-1 w-full accent-cyan-400"
                    aria-label="Mask threshold"
                  />
                  <div className="mt-1 flex justify-between font-mono text-[8px] text-slate-600">
                    <span>0</span>
                    <span>{maskMode === 'empty-desk' ? 100 : 255}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-1.5">
                  <span className="text-[10px] text-slate-400">Mask</span>
                  <div className="flex items-center gap-2 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setMaskMode('empty-desk')}
                      className={`transition ${
                        maskMode === 'empty-desk'
                          ? 'text-cyan-200'
                          : 'text-slate-500 hover:text-slate-200'
                      }`}
                    >
                      Diff
                    </button>
                    <span aria-hidden="true" className="h-3 w-px bg-white/10" />
                    <button
                      type="button"
                      onClick={() => setMaskMode('silhouette')}
                      className={`transition ${
                        maskMode === 'silhouette'
                          ? 'text-cyan-200'
                          : 'text-slate-500 hover:text-slate-200'
                      }`}
                    >
                      Silhouette
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-3 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setInvert((value) => !value)}
                    className={`transition ${
                      invert ? 'text-cyan-200' : 'text-slate-500 hover:text-slate-200'
                    }`}
                  >
                    Invert
                  </button>
                  <button
                    type="button"
                    onClick={runOtsu}
                    className="text-slate-500 transition hover:text-slate-200"
                  >
                    Auto-Otsu
                  </button>
                  {URL_OPTIONS.rawMask ? (
                    <span className="ml-auto font-mono text-[9px] text-amber-300">RAW</span>
                  ) : null}
                </div>
              </>
            ) : scene === 'draw' ? (
              <div>
                <div className="flex items-baseline justify-between">
                  <p className="field-label">Brush radius</p>
                  <span className="font-mono text-[10px] text-slate-300">{brush}</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={14}
                  value={brush}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    setBrush(next);
                    engineRef.current?.setBrushRadius(next);
                  }}
                  className="mt-2 h-1 w-full accent-cyan-400"
                  aria-label="Brush radius"
                />
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-2">
              <div className="readout">
                <p className="field-label">Frontal H</p>
                <p className="mt-1 font-mono text-[13px] text-slate-100">
                  {stats ? stats.frontalHeight : '—'}
                  <span className="ml-1 text-[9px] text-slate-500">cells</span>
                </p>
              </div>
              <div className="readout">
                <p className="field-label">Chord L</p>
                <p className="mt-1 font-mono text-[13px] text-slate-100">
                  {stats ? stats.chordLength.toFixed(1) : '—'}
                  <span className="ml-1 text-[9px] text-slate-500">cells</span>
                </p>
              </div>
            </div>

            <div className="hide-on-short">
              <div className="flex items-center justify-between">
                <p className="field-label">Capture preview</p>
                <span className="flex items-center gap-1.5 font-mono text-[8px] uppercase tracking-[0.12em] text-slate-500">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      snapFrozen
                        ? 'bg-cyan-300'
                        : sourceBadge === 'LIVE'
                          ? 'animate-pulse bg-rose-400'
                          : 'bg-cyan-400/80'
                    }`}
                  />
                  {snapFrozen ? 'Frozen' : sourceBadge}
                </span>
              </div>
              <div className="relative mt-1.5 overflow-hidden rounded-xl border border-white/[0.08] bg-[#050b14]">
                {visionScene ? (
                  <>
                    <canvas
                      ref={pipRef}
                      width={240}
                      height={120}
                      className="block h-auto w-full opacity-90"
                      aria-label="Raw desk camera preview with safe zone overlay"
                    />
                    <div className="pointer-events-none absolute inset-0">
                      <span className="absolute left-1/2 top-1/2 h-8 w-8 -translate-x-1/2 -translate-y-1/2 rounded-full border border-cyan-300/25" />
                      <span className="absolute left-1/2 top-1/2 h-px w-6 -translate-x-1/2 -translate-y-1/2 bg-cyan-300/30" />
                      <span className="absolute left-1/2 top-1/2 h-6 w-px -translate-x-1/2 -translate-y-1/2 bg-cyan-300/30" />
                    </div>
                    <span className="pointer-events-none absolute bottom-1.5 left-2 font-mono text-[8px] uppercase tracking-[0.16em] text-cyan-100/80 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
                      safe zone
                    </span>
                    {snapFrozen ? (
                      <span className="pointer-events-none absolute bottom-1.5 right-2 font-mono text-[8px] uppercase tracking-[0.16em] text-cyan-200 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
                        trim eraser
                      </span>
                    ) : null}
                  </>
                ) : (
                  <div className="flex aspect-[2/1] items-center justify-center text-slate-700">
                    <Icon name="wave" className="h-8 w-8" />
                  </div>
                )}
              </div>
              <p className="mt-1.5 text-[9px] leading-4 text-slate-500">
                {visionScene
                  ? `${sourceInfo?.label ?? 'Desk feed'} · hold the cutout inside the dashed box.`
                  : 'Solid mask scene · draw or load a body to seed the section.'}
              </p>
            </div>
          </div>

          <div className="shrink-0 space-y-2 border-t border-white/[0.07] p-3.5">
            <button
              type="button"
              onClick={visionScene ? calibrate : flush}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-cyan-500/80 to-blue-500/70 py-2 text-[11px] font-medium text-[#04121c] transition hover:from-cyan-400 hover:to-blue-400"
            >
              <Icon name="check" className="h-3.5 w-3.5" />
              {visionScene ? 'Calibrate desk' : 'Flush flow'}
            </button>

            <div className="flex items-center justify-between">
              {scene === 'desk' ? (
                <button
                  type="button"
                  onClick={() => clipInputRef.current?.click()}
                  className="text-[10px] text-slate-400 transition hover:text-slate-100"
                >
                  Load clip…
                </button>
              ) : (
                <span className="text-[9px] text-slate-600">
                  {calibrationProgress >= 1 ? 'Calibrated' : 'Awaiting frames'}
                </span>
              )}
              <span className="font-mono text-[9px] text-slate-600">{calibrationPct}%</span>
            </div>
            <div className="h-px overflow-hidden bg-white/10">
              <div
                className={`h-full transition-[width] duration-150 ${
                  calibrating ? 'bg-cyan-400' : 'bg-emerald-400/80'
                }`}
                style={{ width: `${calibrationPct}%` }}
              />
            </div>
            <input
              ref={clipInputRef}
              type="file"
              accept="video/*"
              className="hidden"
              onChange={handleClipFile}
            />
          </div>
        </section>
      ) : (
        <button
          type="button"
          onClick={() => setLeftOpen(true)}
          className="hud-panel pointer-events-auto absolute left-4 top-4 z-20 flex items-center gap-2 px-3 py-2 text-[11px] text-slate-200"
        >
          <Icon name="sliders" className="h-3.5 w-3.5 text-cyan-300" />
          Parameters
        </button>
      )}

      {/* ------------------------------------------------- center preset cards */}
      <div className="pointer-events-none absolute left-1/2 top-4 z-20 w-[430px] -translate-x-1/2 space-y-2">
        <div className="hud-panel pointer-events-auto flex rounded-2xl p-1">
          <button
            type="button"
            onClick={() => handleView('smoke-vorticity')}
            className={`flex-1 rounded-xl py-1.5 text-[11px] font-medium transition ${
              viewMode === 'smoke-vorticity'
                ? 'bg-white/[0.08] text-cyan-100'
                : 'text-slate-500 hover:text-slate-200'
            }`}
          >
            Smoke + Vorticity
          </button>
          <button
            type="button"
            onClick={() => handleView('velocity-wake')}
            className={`flex-1 rounded-xl py-1.5 text-[11px] font-medium transition ${
              viewMode === 'velocity-wake'
                ? 'bg-white/[0.08] text-cyan-100'
                : 'text-slate-500 hover:text-slate-200'
            }`}
          >
            Velocity + Wake
          </button>
        </div>

        <div className="pointer-events-auto grid grid-cols-3 gap-2">
          <PresetCard
            label="Fast"
            detail="256 × 128"
            active={gridId === 'fast'}
            onClick={() => handleGrid('fast')}
          />
          <PresetCard
            label="Standard"
            detail="384 × 192"
            active={gridId === 'standard'}
            onClick={() => handleGrid('standard')}
          />
          <PresetCard
            label="Lattice"
            detail={gridVisible ? 'overlay on' : 'overlay off'}
            active={gridVisible}
            onClick={toggleGrid}
          />
        </div>

        <div className="hud-panel pointer-events-auto overflow-hidden">
          <div className="flex items-center justify-between border-b border-white/[0.07] px-3 py-2">
            <p className="flex items-center gap-2 text-[11px] font-medium text-slate-200">
              <Icon name="layers" className="h-3.5 w-3.5 text-cyan-300" />
              Run status
            </p>
            <span className="font-mono text-[8px] uppercase tracking-[0.12em] text-slate-500">
              {snapshot ? Math.round(snapshot.fps) : '—'} fps
            </span>
          </div>
          <div className="p-3">
            <div className="flex flex-wrap items-center gap-3 text-[9px] text-slate-400">
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                Settling gate t* 2
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-cyan-400" />
                Rolling 8
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
                {activeScene.label}
              </span>
            </div>
            <div
              className={`mt-2 flex gap-2 rounded-lg border px-2.5 py-2 text-[10px] leading-4 ${
                stats?.touchesBorder
                  ? 'border-amber-400/20 bg-amber-400/[0.06] text-amber-200/90'
                  : 'border-white/[0.07] bg-white/[0.02] text-slate-400'
              }`}
            >
              <Icon name="alert" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {stats?.touchesBorder
                  ? 'Open contour: the silhouette touches the safe-zone edge — pressure can leak. Pull the cutout inside the dashed box.'
                  : settling
                    ? 'Wake is still convecting. HUD means are honest transient averages, not steady state.'
                    : 'Settled window is full. Pin Baseline A, then modify the prototype and compare B.'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* --------------------------------------------------------- right panel */}
      {rightOpen ? (
        <aside className="hud-panel pointer-events-auto absolute right-4 top-4 z-20 flex max-h-[calc(100vh-7rem)] w-[304px] flex-col overflow-hidden">
          <div className="panel-head">
            <p className="panel-title">
              <Icon name="gauge" className="h-3.5 w-3.5 text-cyan-300" />
              Simulation results
            </p>
            <div className="flex items-center gap-2">
              <span className={`flex items-center gap-1.5 text-[9px] ${status.tone}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
                {status.label}
              </span>
              <button
                type="button"
                onClick={() => setRightOpen(false)}
                className="icon-ghost"
                title="Collapse results"
                aria-label="Collapse results"
              >
                <Icon name="x" className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="panel-scroll flex-1 overflow-y-auto p-3.5">
            <div className="flex items-center gap-2 rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-1.5">
              <Icon name="location" className="h-3.5 w-3.5 text-slate-500" />
              <span className="text-[11px] text-slate-200">{activeScene.label}</span>
              <span className="ml-auto font-mono text-[9px] text-slate-500">{gridLabel}</span>
            </div>

            <p className="field-label mt-3">Conditions</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <span className="chip">{viewLabel}</span>
              <span className="chip">{visionScene ? sourceBadge : 'SOLID MASK'}</span>
              {isDemoFeed ? (
                <span className="chip border-amber-300/20 text-amber-200/90">demo feed</span>
              ) : null}
            </div>

            <button
              type="button"
              onClick={toggleGrid}
              className="mt-2.5 flex w-full items-center justify-between rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-1.5 text-[10px] text-slate-300 transition hover:border-white/15 hover:bg-white/[0.05]"
            >
              <span className="flex items-center gap-1.5">
                <Icon name="plus" className="h-3.5 w-3.5" />
                {gridVisible ? 'Remove lattice factor' : 'Add lattice factor'}
              </span>
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  gridVisible ? 'bg-cyan-300' : 'bg-slate-600'
                }`}
              />
            </button>

            <div className="mt-3 flex items-baseline justify-between">
              <p className="field-label">Section response</p>
              <span className="font-mono text-[8px] uppercase tracking-[0.12em] text-slate-600">
                blockage share
              </span>
            </div>

            <div className="relative mx-auto mt-1 h-[clamp(132px,17vh,168px)] w-[clamp(132px,17vh,168px)]">
              <svg viewBox="0 0 200 200" className="h-full w-full -rotate-90">
                <circle
                  cx="100"
                  cy="100"
                  r="82"
                  fill="none"
                  stroke="rgba(148,163,184,0.13)"
                  strokeWidth="1.5"
                />
                <circle
                  cx="100"
                  cy="100"
                  r="82"
                  fill="none"
                  stroke="rgba(34,211,238,0.9)"
                  strokeWidth="5"
                  strokeLinecap="round"
                  strokeDasharray={`${(gaugeCircumference * gaugeFraction).toFixed(1)} ${gaugeCircumference.toFixed(1)}`}
                />
                <circle
                  cx="100"
                  cy="100"
                  r="62"
                  fill="none"
                  stroke="rgba(148,163,184,0.09)"
                  strokeWidth="1"
                  strokeDasharray="2 6"
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-slate-500">
                  c_d
                </span>
                <span className="mt-0.5 font-mono text-[26px] leading-none text-slate-100">
                  {cdValue}
                </span>
                <span className="mt-1.5 font-mono text-[10px] text-slate-400">c_l {clValue}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="readout">
                <p className="field-label">Blockage</p>
                <p
                  className={`mt-1 font-mono text-[13px] ${
                    blockage > PHYSICS.highBlockagePct ? 'text-amber-300' : 'text-slate-100'
                  }`}
                >
                  {blockage.toFixed(1)}
                  <span className="ml-1 text-[9px] text-slate-500">%</span>
                </p>
              </div>
              <div className="readout">
                <p className="field-label">Model Re</p>
                <p className="mt-1 font-mono text-[13px] text-slate-100">{reValue}</p>
              </div>
            </div>

            <div className="mt-2.5 space-y-1 font-mono text-[9px] text-slate-500">
              <div className="flex justify-between">
                <span>mask Δ</span>
                <span className={stats && stats.maskIoUDelta > PHYSICS.maskMotionThreshold ? 'text-amber-300' : 'text-slate-300'}>
                  {iouPct}%
                </span>
              </div>
              <div className="flex justify-between">
                <span>settled window</span>
                <span className="text-slate-300">{settledWindow}</span>
              </div>
              <div className="flex justify-between">
                <span>wake unsteady</span>
                <span className="text-slate-300">{wakeValue}</span>
              </div>
              <div className="flex justify-between">
                <span>F_x lattice</span>
                <span className="text-slate-300">{forceValue}</span>
              </div>
              {visionScene && displaySilhouette ? (
                <div className="flex justify-between">
                  <span>area · display</span>
                  <span className="text-slate-300">{Math.round(displaySilhouette.areaPx)} px</span>
                </div>
              ) : null}
            </div>

            <div className="mt-3 border-t border-white/[0.06] pt-2.5">
              <div className="flex items-center justify-between">
                <p className="field-label">Baseline A / B</p>
                {baseline ? (
                  <span className="flex items-center gap-1.5 font-mono text-[8px] uppercase tracking-[0.12em] text-amber-300">
                    <span className="h-1 w-1 rounded-full bg-amber-300" />
                    A pinned
                  </span>
                ) : null}
              </div>

              <button
                type="button"
                onClick={toggleSnap}
                className={`mt-2 w-full rounded-lg py-1.5 text-[10px] font-medium transition ${
                  snapFrozen
                    ? 'bg-cyan-400/15 text-cyan-100 hover:bg-cyan-400/20'
                    : 'bg-white/[0.06] text-slate-100 hover:bg-white/[0.1]'
                }`}
              >
                {snapFrozen
                  ? visionScene
                    ? 'Return to live cam'
                    : 'Unfreeze'
                  : 'Snap & freeze'}
              </button>

              <div className="mt-1.5 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={pinBaseline}
                  disabled={!pinReady}
                  title={
                    pinReady
                      ? 'Pin settled Baseline A and draw the dotted ghost'
                      : 'Freeze a settled, closed contour first'
                  }
                  className={`flex-1 rounded-lg py-1 text-[10px] font-medium transition ${
                    pinReady
                      ? 'bg-amber-300/10 text-amber-200 hover:bg-amber-300/20'
                      : 'cursor-not-allowed text-slate-600'
                  }`}
                >
                  Pin baseline A
                </button>
                {baseline ? (
                  <button
                    type="button"
                    onClick={clearBaseline}
                    className="rounded-lg px-2 py-1 text-[10px] text-slate-400 transition hover:bg-white/[0.05] hover:text-rose-200"
                  >
                    Clear
                  </button>
                ) : null}
              </div>

              {snapFrozen ? (
                <label className="mt-2 flex items-center gap-2 text-[9px] text-slate-500">
                  Trim
                  <input
                    type="range"
                    min={2}
                    max={16}
                    value={trimBrush}
                    onChange={(event) => setTrimBrush(Number(event.target.value))}
                    className="h-1 flex-1 accent-cyan-400"
                  />
                  <span className="w-4 text-right font-mono text-slate-300">{trimBrush}</span>
                </label>
              ) : null}

              {baselineNote ? (
                <p className="mt-1.5 text-[9px] leading-4 text-amber-300">{baselineNote}</p>
              ) : null}

              {baselineMetrics ? (
                <div className="mt-2 border-t border-white/[0.06] pt-2">
                  <p className="font-mono text-[9px] leading-4 text-slate-500">
                    A: c_d {baselineMetrics.cd.toFixed(2)} · c_l {formatSigned(baselineMetrics.cl)}
                  </p>
                  {compareReady ? (
                    <>
                      <div className="mt-1 flex items-center gap-4 font-mono text-[10px]">
                        <span
                          className={
                            dragDeltaPct !== null && dragDeltaPct < -0.5
                              ? 'text-emerald-300'
                              : dragDeltaPct !== null && dragDeltaPct > 0.5
                                ? 'text-amber-300'
                                : 'text-slate-300'
                          }
                        >
                          {formatDeltaPct(dragDeltaPct)} drag
                        </span>
                        <span
                          className={
                            liftDeltaPct !== null && liftDeltaPct > 0.5
                              ? 'text-emerald-300'
                              : liftDeltaPct !== null && liftDeltaPct < -0.5
                                ? 'text-amber-300'
                                : 'text-slate-300'
                          }
                        >
                          {formatDeltaPct(liftDeltaPct)} lift
                        </span>
                      </div>
                      <p
                        className={`mt-1 text-[9px] ${
                          matchedScale ? 'text-emerald-300' : 'text-amber-300'
                        }`}
                      >
                        {matchedScale
                          ? 'Matched scale'
                          : `Scale mismatch (ΔB ${
                              scaleDeltaPct >= 0 ? '+' : '−'
                            }${Math.abs(scaleDeltaPct).toFixed(1)} pts)`}
                      </p>
                    </>
                  ) : (
                    <p className="mt-1 text-[9px] text-slate-500">
                      {snapFrozen ? 'Settling B…' : 'Hold prototype B to compare.'}
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </aside>
      ) : (
        <button
          type="button"
          onClick={() => setRightOpen(true)}
          className="hud-panel pointer-events-auto absolute right-4 top-4 z-20 flex items-center gap-2 px-3 py-2 text-[11px] text-slate-200"
        >
          <Icon name="gauge" className="h-3.5 w-3.5 text-cyan-300" />
          Results
        </button>
      )}

      {/* ------------------------------------------------------------ bottom dock */}
      <div className="pointer-events-auto absolute inset-x-0 bottom-0 z-20">
        <div className="border-t border-white/[0.08] bg-[#050c16]/92 backdrop-blur-xl">
          <div className="flex flex-col gap-2 px-4 py-2.5">
            <div className="flex items-center gap-3">
              <div className="hidden items-center gap-2 pr-2 lg:flex">
                <img
                  src="/logo.png"
                  alt=""
                  width={28}
                  height={28}
                  className="h-7 w-7 rounded-lg object-cover ring-1 ring-white/10"
                />
                <div className="leading-tight">
                  <p className="text-[11px] font-semibold tracking-tight text-slate-100">
                    Aer<span className="text-cyan-300">vexel</span>
                  </p>
                  <p className="font-mono text-[7px] uppercase tracking-[0.18em] text-slate-500">
                    2D lattice wind tunnel
                  </p>
                </div>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex justify-between font-mono text-[8px] uppercase tracking-[0.08em] text-slate-600">
                  {Array.from({ length: timelineMax + 1 }, (_, index) => (
                    <span key={index}>{index}</span>
                  ))}
                </div>
                <div className="relative mt-1.5 h-px bg-white/[0.08]">
                  <div
                    className="absolute inset-y-0 left-0 bg-gradient-to-r from-cyan-500/50 to-cyan-300"
                    style={{ width: `${timelinePct}%` }}
                  />
                  <span
                    className="absolute top-1/2 h-1.5 w-px -translate-y-1/2 bg-white/25"
                    style={{ left: '25%' }}
                    title="Settling gate t* 2"
                  />
                  <span
                    className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#050c16] bg-cyan-300"
                    style={{ left: `${timelinePct}%` }}
                  />
                </div>
              </div>

              <span className="rounded-md bg-cyan-400/15 px-2 py-1 font-mono text-[10px] tabular-nums text-cyan-200">
                t* {timelineT.toFixed(2)}
              </span>
              <span className="hidden font-mono text-[10px] tabular-nums text-slate-500 sm:inline">
                {stepsLabel} steps
              </span>
            </div>

            <div className="grid grid-cols-4 gap-1.5 lg:grid-cols-8">
              <DockTile
                icon="snowflake"
                label={snapFrozen ? 'Return live' : 'Snap freeze'}
                meta={snapFrozen ? 'frozen' : 'space'}
                active={snapFrozen}
                onClick={toggleSnap}
              />
              <DockTile
                icon="pin"
                label="Pin A"
                meta={pinReady ? 'ready' : 'wait'}
                active={baseline !== null}
                disabled={!pinReady}
                onClick={pinBaseline}
              />
              <DockTile
                icon="refresh"
                label="Flush"
                meta="reset flow"
                onClick={flush}
              />
              <DockTile
                icon={paused ? 'play' : 'pause'}
                label={paused ? 'Resume' : 'Pause'}
                meta={paused ? 'paused' : 'running'}
                active={paused}
                onClick={togglePause}
              />
              <DockTile
                icon="grid"
                label="Lattice"
                meta={gridVisible ? 'visible' : 'hidden'}
                active={gridVisible}
                onClick={toggleGrid}
              />
              <DockTile
                icon="eye"
                label={viewMode === 'smoke-vorticity' ? 'Smoke' : 'Wake'}
                meta={viewMode === 'smoke-vorticity' ? 'vorticity' : 'velocity'}
                active={viewMode === 'velocity-wake'}
                onClick={() =>
                  handleView(viewMode === 'smoke-vorticity' ? 'velocity-wake' : 'smoke-vorticity')
                }
              />
              <DockTile
                icon="target"
                label="Calibrate"
                meta={visionScene ? 'empty desk' : 'n/a'}
                disabled={!visionScene}
                onClick={calibrate}
              />
              <DockTile
                icon="brush"
                label="Clear A"
                meta={baseline ? 'remove pin' : 'none'}
                disabled={!baseline}
                onClick={clearBaseline}
              />
            </div>
          </div>
        </div>
      </div>

      {boot.status === 'probing' ? (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#070e19]">
          <div className="flex items-center gap-3">
            <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
            <p className="font-mono text-xs tracking-wide text-slate-400">
              Probing WebGL2 float MRT…
            </p>
          </div>
        </div>
      ) : null}

      {boot.status === 'blocked' ? (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#070e19]/95 p-6">
          <section className="w-full max-w-lg rounded-3xl bg-rose-950/25 p-6 ring-1 ring-rose-400/20 backdrop-blur">
            <h1 className="text-sm font-semibold text-rose-200">
              Boot blocked — Aervexel will not render a silent black canvas.
            </h1>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs leading-5 text-rose-100/90">
              {boot.failures.map((failure) => (
                <li key={failure}>{failure}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs leading-5 text-rose-200/70">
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
