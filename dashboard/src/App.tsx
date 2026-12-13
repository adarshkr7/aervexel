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

function Stat({
  label,
  value,
  unit,
  tone = 'default',
}: {
  readonly label: string;
  readonly value: string;
  readonly unit?: string;
  readonly tone?: 'default' | 'warn' | 'muted';
}) {
  const valueClass =
    tone === 'warn' ? 'text-amber-300' : tone === 'muted' ? 'text-slate-500' : 'text-slate-100';
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[10px] uppercase tracking-[0.16em] text-slate-500">{label}</span>
      <span className={`font-mono text-xl leading-none tabular-nums ${valueClass}`}>
        {value}
        {unit ? <span className="ml-1 text-[11px] text-slate-500">{unit}</span> : null}
      </span>
    </div>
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
    ? { label: 'Paused', tone: 'text-slate-300 border-slate-600/60 bg-slate-800/50' }
    : snapFrozen
      ? {
          label: snapshot?.settled ? 'Frozen · Settled' : 'Frozen · Settling…',
          tone: 'text-cyan-200 border-cyan-400/40 bg-cyan-400/10',
        }
      : calibrating
        ? { label: 'Calibrating…', tone: 'text-cyan-300 border-cyan-400/40 bg-cyan-400/10' }
        : !stats || stats.areaPx === 0
          ? {
              label: visionScene ? 'Show cutout' : 'Draw a shape',
              tone: 'text-slate-400 border-slate-700 bg-slate-900/60',
            }
          : settling
            ? { label: 'Settling…', tone: 'text-amber-300 border-amber-400/40 bg-amber-400/10' }
            : stats.touchesBorder
              ? { label: 'Open contour', tone: 'text-amber-300 border-amber-400/40 bg-amber-400/10' }
              : { label: 'Settled', tone: 'text-emerald-300 border-emerald-400/40 bg-emerald-400/10' };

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

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#0f1724] text-slate-200">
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
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_120%,rgba(78,157,218,0.12),transparent_55%),linear-gradient(to_bottom,rgba(15,23,36,0.55),transparent_18%,transparent_82%,rgba(15,23,36,0.65))]"
      />

      {visionError ? (
        <div className="pointer-events-auto absolute left-1/2 top-20 z-20 w-[min(92vw,34rem)] -translate-x-1/2 rounded-xl border border-amber-400/40 bg-amber-950/85 px-3 py-2 text-[11px] leading-5 text-amber-100 shadow-xl backdrop-blur">
          <div className="flex items-start justify-between gap-3">
            <p>{visionError}</p>
            <button
              type="button"
              onClick={() => setVisionError(null)}
              className="rounded border border-amber-300/30 px-1.5 py-0.5 text-[10px] text-amber-200 hover:bg-amber-300/10"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      <div className="pointer-events-none relative z-10 flex h-full w-full flex-col justify-between p-3 sm:p-5">
        {/* Top instrument bar */}
        <header className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl border border-slate-800/80 bg-slate-950/80 px-3 py-2.5 shadow-[0_20px_60px_-30px_rgba(0,0,0,0.9)] backdrop-blur">
          <div className="flex items-center gap-2.5 pr-2">
            <div className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-lg border border-cyan-400/30 bg-cyan-400/10">
              <img
                src="/logo.png"
                alt="Aervexel logo"
                width={36}
                height={36}
                className="h-full w-full object-cover"
              />
            </div>
            <div className="leading-tight">
              <p className="text-sm font-semibold tracking-tight text-slate-100">
                Aer<span className="text-cyan-300">vexel</span>
              </p>
              <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-slate-500">
                D2Q9 · chunk 4
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-900/60 p-0.5">
            {SCENES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                title={entry.hint}
                onClick={() => handleScene(entry.id)}
                className={`rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                  scene === entry.id
                    ? 'bg-cyan-400/15 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {entry.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-900/60 p-0.5">
            <button
              type="button"
              onClick={() => handleView('smoke-vorticity')}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                viewMode === 'smoke-vorticity'
                  ? 'bg-cyan-400/15 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Smoke + Vorticity
            </button>
            <button
              type="button"
              onClick={() => handleView('velocity-wake')}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                viewMode === 'velocity-wake'
                  ? 'bg-cyan-400/15 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Velocity + Wake
            </button>
          </div>

          <div className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-900/60 p-0.5">
            <button
              type="button"
              onClick={() => handleGrid('standard')}
              className={`rounded-lg px-2.5 py-1 font-mono text-[11px] transition ${
                gridId === 'standard' ? 'bg-slate-700/60 text-slate-100' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              384 × 192
            </button>
            <button
              type="button"
              onClick={() => handleGrid('fast')}
              className={`rounded-lg px-2.5 py-1 font-mono text-[11px] transition ${
                gridId === 'fast' ? 'bg-slate-700/60 text-slate-100' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              256 × 128
            </button>
          </div>

          <button
            type="button"
            onClick={toggleGrid}
            className={`rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
              gridVisible
                ? 'border-cyan-400/40 bg-cyan-400/10 text-cyan-200'
                : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
            }`}
          >
            Grid
          </button>

          {isDemoFeed ? (
            <span
              className="rounded-full border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.16em] text-amber-200"
              title="No physical desk clips are bundled in this build. This feed is a synthetic stand-in that runs the real vision pipeline."
            >
              demo feed
            </span>
          ) : null}

          <div className="ml-auto flex items-center gap-2">
            <span className="hidden items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900/60 px-2.5 py-1 font-mono text-[10px] text-slate-400 sm:inline-flex">
              <span className={paused ? 'text-slate-500' : 'text-emerald-400'}>
                {snapshot ? Math.round(snapshot.fps) : '—'}
              </span>
              FPS
              <span className="text-slate-600">·</span>
              {snapshot ? snapshot.substeps : '—'} sub
              {visionScene ? (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="text-cyan-300">{sourceBadge}</span>
                </>
              ) : null}
            </span>
            <button
              type="button"
              onClick={togglePause}
              title="Pause / resume (P)"
              className={`rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                paused
                  ? 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200'
                  : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700'
              }`}
            >
              {paused ? 'Resume' : 'Pause'}
            </button>
            <button
              type="button"
              onClick={flush}
              title="Flush flow (R)"
              className="rounded-xl border border-slate-800 bg-slate-900/60 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition hover:border-cyan-400/40 hover:text-cyan-200"
            >
              Flush
            </button>
          </div>
        </header>

        {/* Telemetry + corner instruments */}
        <div className="mt-3 flex flex-1 items-start justify-between gap-3 overflow-hidden">
          {visionScene ? (
            <div className="pointer-events-auto mt-auto hidden w-[16.5rem] rounded-xl border border-slate-800/80 bg-slate-950/85 p-2.5 backdrop-blur sm:block">
              <div className="flex items-center justify-between">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-slate-500">
                  DeskCam
                </p>
                <span className="flex items-center gap-1.5 font-mono text-[9px] text-slate-400">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      snapFrozen
                        ? 'bg-cyan-300'
                        : sourceBadge === 'LIVE'
                          ? 'animate-pulse bg-rose-400'
                          : 'bg-cyan-400/80'
                    }`}
                  />
                  {snapFrozen ? 'FROZEN' : sourceBadge}
                </span>
              </div>

              <div className="relative mt-1.5 overflow-hidden rounded-lg border border-slate-700/70 bg-slate-900">
                <canvas
                  ref={pipRef}
                  width={240}
                  height={120}
                  className="block h-auto w-full"
                  aria-label="Raw desk camera preview with safe zone overlay"
                />
                <span className="pointer-events-none absolute bottom-1 left-1.5 rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-[0.14em] text-cyan-200/90">
                  safe zone
                </span>
                {snapFrozen ? (
                  <span className="pointer-events-none absolute bottom-1 right-1.5 rounded bg-cyan-400/20 px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-[0.14em] text-cyan-100">
                    trim eraser
                  </span>
                ) : null}
              </div>

              <p className="mt-1.5 text-[10px] leading-4 text-slate-400">
                {sourceInfo?.label ?? 'Desk feed'} · hold the cutout inside the dashed box.
                {snapFrozen ? ' Frozen: drag the tunnel to trim, then pin A.' : ' Space freezes for trim + A/B.'}
              </p>

              <div className="mt-2 flex gap-1">
                <button
                  type="button"
                  onClick={calibrate}
                  className="flex-1 rounded-lg border border-cyan-400/40 bg-cyan-400/10 px-2 py-1 text-[10px] font-medium text-cyan-200 transition hover:bg-cyan-400/20"
                >
                  Calibrate Desk
                </button>
                {scene === 'desk' ? (
                  <button
                    type="button"
                    onClick={() => clipInputRef.current?.click()}
                    className="rounded-lg border border-slate-700 bg-slate-900/70 px-2 py-1 text-[10px] text-slate-300 transition hover:border-slate-600"
                  >
                    Load clip…
                  </button>
                ) : null}
              </div>
              <input
                ref={clipInputRef}
                type="file"
                accept="video/*"
                className="hidden"
                onChange={handleClipFile}
              />

              <div className="mt-2 flex rounded-lg border border-slate-800 bg-slate-900/60 p-0.5">
                <button
                  type="button"
                  onClick={() => setMaskMode('empty-desk')}
                  className={`flex-1 rounded-md px-1.5 py-1 text-[10px] transition ${
                    maskMode === 'empty-desk'
                      ? 'bg-slate-700/70 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Empty-desk diff
                </button>
                <button
                  type="button"
                  onClick={() => setMaskMode('silhouette')}
                  className={`flex-1 rounded-md px-1.5 py-1 text-[10px] transition ${
                    maskMode === 'silhouette'
                      ? 'bg-slate-700/70 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Silhouette
                </button>
              </div>

              <label className="mt-2 flex items-center gap-2 text-[10px] text-slate-400">
                {maskMode === 'empty-desk' ? 'Sensitivity' : 'Luma threshold'}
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
                  className="h-1 flex-1 accent-cyan-400"
                />
                <span className="w-7 text-right font-mono text-slate-300">
                  {maskMode === 'empty-desk' ? sensitivity : lumaThreshold}
                </span>
              </label>

              <div className="mt-1.5 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setInvert((value) => !value)}
                  className={`rounded-md border px-2 py-0.5 text-[10px] transition ${
                    invert
                      ? 'border-cyan-400/40 bg-cyan-400/10 text-cyan-200'
                      : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Invert
                </button>
                <button
                  type="button"
                  onClick={runOtsu}
                  className="rounded-md border border-slate-800 bg-slate-900/60 px-2 py-0.5 text-[10px] text-slate-400 transition hover:text-slate-200"
                >
                  Auto-Otsu
                </button>
                {URL_OPTIONS.rawMask ? (
                  <span className="ml-auto font-mono text-[9px] text-amber-300">RAW</span>
                ) : null}
              </div>

              <div className="mt-2 h-1 overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full rounded-full transition-[width] duration-150 ${
                    calibrating ? 'bg-cyan-400' : 'bg-emerald-400/70'
                  }`}
                  style={{ width: `${calibrationPct}%` }}
                />
              </div>
              <p className="mt-1 font-mono text-[9px] text-slate-500">
                {calibrating
                  ? `Averaging empty desk ${calibrationPct}%`
                  : calibrationProgress >= 1
                    ? maskMode === 'empty-desk'
                      ? 'Background calibrated · C recalibrate'
                      : 'Silhouette mode · no calibration needed'
                    : 'Waiting for camera frames…'}
              </p>
            </div>
          ) : (
            <div className="pointer-events-auto mt-auto hidden max-w-xs rounded-xl border border-slate-800/80 bg-slate-950/80 p-3 backdrop-blur sm:block">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-slate-500">
                {scene === 'draw' ? 'Brush' : 'Scene'}
              </p>
              <p className="mt-1 text-xs leading-5 text-slate-400">
                {scene === 'draw'
                  ? 'Drag on the tunnel to paint cardboard. Shift-drag or right-drag erases. Hold still to settle.'
                  : 'Steady body, matched scale. Numbers unlock once the wake has convected t* ≥ 2.'}
              </p>
              {scene === 'draw' ? (
                <label className="mt-3 flex items-center gap-2 text-[11px] text-slate-400">
                  Radius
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
                    className="h-1 flex-1 accent-cyan-400"
                  />
                  <span className="w-6 text-right font-mono text-slate-300">{brush}</span>
                </label>
              ) : (
                <p className="mt-3 font-mono text-[10px] text-slate-600">
                  Space snap/freeze · P pause · B pin A · R flush · 1/2 views · G grid
                </p>
              )}
            </div>
          )}

          <aside className="pointer-events-auto ml-auto max-h-full w-[17rem] overflow-y-auto rounded-2xl border border-slate-800/80 bg-slate-950/85 p-2.5 shadow-[0_20px_60px_-30px_rgba(0,0,0,0.9)] backdrop-blur">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-slate-500">
                Section telemetry
              </p>
              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${status.tone}`}>
                {status.label}
              </span>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2">
              <Stat label="2D drag c_d" value={cdValue} tone={settling ? 'muted' : 'default'} />
              <Stat label="2D lift c_l" value={clValue} tone={settling ? 'muted' : 'default'} />
              <Stat
                label="Wake unsteady"
                value={wakeValue}
                tone={settling ? 'muted' : 'default'}
              />
              <Stat
                label="Blockage"
                value={blockage.toFixed(1)}
                unit="%"
                tone={blockage > PHYSICS.highBlockagePct ? 'warn' : 'default'}
              />
              <Stat label="Model Re" value={reValue} />
              <Stat
                label="Convective t*"
                value={snapshot ? snapshot.convectiveTime.toFixed(2) : '—'}
              />
            </div>

            <div className="mt-3 space-y-1 border-t border-slate-800/70 pt-2 font-mono text-[10px] text-slate-500">
              <div className="flex justify-between">
                <span>frontal H</span>
                <span className="text-slate-300">{stats ? stats.frontalHeight : '—'} cells</span>
              </div>
              <div className="flex justify-between">
                <span>chord L (PCA)</span>
                <span className="text-slate-300">
                  {stats ? stats.chordLength.toFixed(1) : '—'} cells
                </span>
              </div>
              {visionScene ? (
                <>
                  <div className="flex justify-between">
                    <span>mask Δ</span>
                    <span className={stats && stats.maskIoUDelta > PHYSICS.maskMotionThreshold ? 'text-amber-300' : 'text-slate-300'}>
                      {iouPct}%
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>components</span>
                    <span className="text-slate-300">{stats ? stats.componentCount : '—'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>area · display</span>
                    <span className="text-slate-300">
                      {displaySilhouette ? Math.round(displaySilhouette.areaPx) : '—'} px
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>centroid · display</span>
                    <span className="text-slate-300">
                      {displaySilhouette
                        ? `${displaySilhouette.centroidX.toFixed(1)}, ${displaySilhouette.centroidY.toFixed(1)}`
                        : '—'}
                    </span>
                  </div>
                  <p className="pt-1 font-mono text-[9px] leading-4 text-slate-600">
                    area/centroid are display-smoothed · the mask, pin and settled means
                    use the unsmoothed contour
                  </p>
                </>
              ) : null}
              <div className="flex justify-between">
                <span>F_x (lattice)</span>
                <span className="text-slate-300">{forceValue}</span>
              </div>
              <div className="flex justify-between">
                <span>settled window</span>
                <span
                  className="text-slate-300"
                  title={`Target ≈${PHYSICS.rollingWindowSeconds.toFixed(1)} s at the 5 Hz force readback cadence.`}
                >
                  {settledWindow}
                </span>
              </div>
            </div>

            {stats?.touchesBorder ? (
              <p className="mt-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2 py-1.5 text-[10px] leading-4 text-amber-200">
                Silhouette touches the safe-zone edge — open contour can leak pressure. Pull the cutout
                inside the dashed box.
              </p>
            ) : null}

            <div className="mt-3 rounded-xl border border-slate-800/80 bg-slate-900/40 p-2">
              <div className="flex items-center justify-between gap-2">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-slate-500">
                  Baseline A / B
                </p>
                {baseline ? (
                  <span className="rounded-full border border-amber-300/40 bg-amber-300/10 px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-[0.12em] text-amber-200">
                    A pinned
                  </span>
                ) : null}
              </div>

              <button
                type="button"
                onClick={toggleSnap}
                className={`mt-2 w-full rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                  snapFrozen
                    ? 'border-cyan-400/50 bg-cyan-400/15 text-cyan-100 hover:bg-cyan-400/20'
                    : 'border-slate-700 bg-slate-900/70 text-slate-200 hover:border-cyan-400/40'
                }`}
              >
                {snapFrozen
                  ? visionScene
                    ? 'Return to Live Cam (Space)'
                    : 'Unfreeze (Space)'
                  : 'Snap & Freeze (Space)'}
              </button>

              <div className="mt-1 flex gap-1">
                <button
                  type="button"
                  onClick={pinBaseline}
                  disabled={!pinReady}
                  title={
                    pinReady
                      ? 'Pin settled Baseline A and draw the dotted ghost (B)'
                      : 'Freeze a settled, closed contour first'
                  }
                  className={`flex-1 rounded-lg border px-2 py-1 text-[10px] font-medium transition ${
                    pinReady
                      ? 'border-amber-300/50 bg-amber-300/10 text-amber-100 hover:bg-amber-300/20'
                      : 'cursor-not-allowed border-slate-800 bg-slate-900/50 text-slate-600'
                  }`}
                >
                  Pin Baseline A (B)
                </button>
                {baseline ? (
                  <button
                    type="button"
                    onClick={clearBaseline}
                    className="rounded-lg border border-slate-700 bg-slate-900/70 px-2 py-1 text-[10px] text-slate-300 transition hover:border-rose-400/40 hover:text-rose-200"
                  >
                    Clear A
                  </button>
                ) : null}
              </div>

              {snapFrozen ? (
                <div className="mt-2 rounded-lg border border-cyan-400/20 bg-cyan-400/5 p-1.5">
                  <label className="flex items-center gap-2 text-[10px] text-slate-400">
                    Trim radius
                    <input
                      type="range"
                      min={2}
                      max={16}
                      value={trimBrush}
                      onChange={(event) => setTrimBrush(Number(event.target.value))}
                      className="h-1 flex-1 accent-cyan-400"
                    />
                    <span className="w-5 text-right font-mono text-slate-300">{trimBrush}</span>
                  </label>
                  <p className="mt-1 text-[9px] leading-3.5 text-slate-500">
                    Drag on the tunnel to erase the holding stick/fingers. Shift-drag paints back.
                  </p>
                </div>
              ) : null}

              {baselineNote ? (
                <p className="mt-1.5 text-[9px] leading-4 text-amber-300">{baselineNote}</p>
              ) : null}

              {baselineMetrics ? (
                <div className="mt-2 border-t border-slate-800/70 pt-1.5">
                  <p className="font-mono text-[9px] leading-4 text-slate-500">
                    A: c_d {baselineMetrics.cd.toFixed(2)} · c_l{' '}
                    {formatSigned(baselineMetrics.cl)} · B{' '}
                    {baselineMetrics.blockagePct.toFixed(1)}%
                  </p>
                  {compareReady ? (
                    <>
                      <div className="mt-1 flex gap-1">
                        <span
                          className={`flex-1 rounded-md border px-1.5 py-1 text-center font-mono text-[10px] ${
                            dragDeltaPct !== null && dragDeltaPct < -0.5
                              ? 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200'
                              : dragDeltaPct !== null && dragDeltaPct > 0.5
                                ? 'border-amber-400/40 bg-amber-400/10 text-amber-200'
                                : 'border-slate-700 bg-slate-900/60 text-slate-300'
                          }`}
                        >
                          {formatDeltaPct(dragDeltaPct)} drag
                        </span>
                        <span
                          className={`flex-1 rounded-md border px-1.5 py-1 text-center font-mono text-[10px] ${
                            liftDeltaPct !== null && liftDeltaPct > 0.5
                              ? 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200'
                              : liftDeltaPct !== null && liftDeltaPct < -0.5
                                ? 'border-amber-400/40 bg-amber-400/10 text-amber-200'
                                : 'border-slate-700 bg-slate-900/60 text-slate-300'
                          }`}
                        >
                          {formatDeltaPct(liftDeltaPct)} lift
                        </span>
                      </div>
                      <p
                        className={`mt-1 rounded-md border px-1.5 py-1 text-[9px] leading-4 ${
                          matchedScale
                            ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                            : 'border-amber-400/30 bg-amber-400/10 text-amber-200'
                        }`}
                      >
                        {matchedScale
                          ? 'Matched scale'
                          : `Scale mismatch — move B to match ghost (ΔB ${
                              scaleDeltaPct >= 0 ? '+' : '−'
                            }${Math.abs(scaleDeltaPct).toFixed(1)} pts)`}
                      </p>
                    </>
                  ) : (
                    <p className="mt-1 text-[9px] leading-4 text-slate-500">
                      {snapFrozen ? 'Settling B…' : 'Unfreeze and hold prototype B to compare.'}
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          </aside>
        </div>

        <footer className="pointer-events-auto mt-2 flex flex-wrap items-end justify-between gap-2 rounded-xl border border-slate-800/60 bg-slate-950/70 px-3 py-2 backdrop-blur">
          <p className="max-w-2xl text-[10px] leading-4 text-slate-500">
            2D extruded-section LBM (Re ≈ 150–400). Valid for 2D wake dynamics and relative A/B shape
            comparisons — not 3D aircraft C_L/C_D. Forces: pressure-offset Ladd, 5 Hz readback.
            {isDemoFeed ? (
              <span className="text-amber-300/80">
                {' '}
                The demo feed is a synthetic stand-in; load your own clip or use the webcam for real
                physical capture.
              </span>
            ) : null}
          </p>
          <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-slate-600">
            WebGL2 · RGBA32F 3+1 MRT · τ₀ {PHYSICS.baseTau0.toFixed(3)}
          </p>
        </footer>
      </div>

      {boot.status === 'probing' ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0f1724]">
          <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/90 px-4 py-3">
            <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
            <p className="font-mono text-xs text-slate-400">Probing WebGL2 float MRT…</p>
          </div>
        </div>
      ) : null}

      {boot.status === 'blocked' ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0f1724]/95 p-6">
          <section className="w-full max-w-lg rounded-2xl border border-rose-500/30 bg-rose-950/20 p-5">
            <h1 className="text-sm font-semibold text-rose-200">
              Boot blocked — Aervexel will not render a silent black canvas.
            </h1>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-5 text-rose-100/90">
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
