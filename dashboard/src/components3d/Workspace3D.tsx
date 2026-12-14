import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import type { StatusInfo } from '../components/TopBar';
import {
  GRID_PRESETS_3D,
  PHYSICS_3D,
  type Baseline3D,
  type CadMeshData,
  type CadPreset3DId,
  type CadTransform3D,
  type Engine3DSnapshot,
  type GridPreset3DId,
  type GroundMode3D,
  type RefAreaMode3D,
  type SweepPoint3D,
  type VisFields3D,
  type VisOverlay3D,
  type WallMode3D,
} from '../types/simulation3d';
import type { LesMode } from '../types/simulation';
import { createBuiltInCadMesh } from '../engine3d/cadPresets';
import { loadCadFile } from '../engine3d/cadLoader';
import { WebGpuD3Q19Backend } from '../engine3d/WebGpuD3Q19Backend';
import { Tunnel3DViewport } from './Tunnel3DViewport';
import { LeftPanel3D } from './LeftPanel3D';
import { RightPanel3D } from './RightPanel3D';
import { Chart3D } from './Chart3D';

declare global {
  interface Window {
    __aervexel3DTrace?: {
      readonly getSnapshot: () => Engine3DSnapshot;
      readonly getVisFields: () => VisFields3D;
    };
  }
}

function defaultTransformForPreset(preset: CadPreset3DId): {
  transform: CadTransform3D;
  groundMode: GroundMode3D;
  refAreaMode: RefAreaMode3D;
  inletSpeed: number;
  tau0: number;
} {
  if (preset === 'sphere') {
    return {
      transform: { pitchDeg: 0, yawDeg: 0, rollDeg: 0, modelScale: 0.28, groundClearance: 4 },
      groundMode: 'free-air',
      refAreaMode: 'frontal',
      inletSpeed: 0.08,
      tau0: 0.546,
    };
  }
  if (preset === 'ahmed-25' || preset === 'ahmed-35') {
    return {
      transform: { pitchDeg: 0, yawDeg: 0, rollDeg: 0, modelScale: 0.56, groundClearance: 2.0 },
      groundMode: 'moving-ground',
      refAreaMode: 'frontal',
      inletSpeed: 0.09,
      tau0: 0.524,
    };
  }
  if (preset === 'naca0012-wing') {
    return {
      transform: { pitchDeg: 8, yawDeg: 0, rollDeg: 0, modelScale: 0.72, groundClearance: 4 },
      groundMode: 'free-air',
      refAreaMode: 'planform',
      inletSpeed: 0.085,
      tau0: 0.52,
    };
  }
  return {
    transform: { pitchDeg: 0, yawDeg: 0, rollDeg: 0, modelScale: 0.3, groundClearance: 4 },
    groundMode: 'free-air',
    refAreaMode: 'frontal',
    inletSpeed: 0.08,
    tau0: 0.54,
  };
}

function read3DUrlInit() {
  const params = new URLSearchParams(window.location.search);
  const cadParam = params.get('cad') as CadPreset3DId | null;
  const preset: CadPreset3DId =
    cadParam === 'ahmed-25' ||
    cadParam === 'ahmed-35' ||
    cadParam === 'naca0012-wing' ||
    cadParam === 'bluff-cube' ||
    cadParam === 'sphere'
      ? cadParam
      : 'naca0012-wing';

  const defs = defaultTransformForPreset(preset);
  const gridParam = params.get('grid3d') as GridPreset3DId | null;
  const gridId: GridPreset3DId =
    gridParam === 'fast' || gridParam === 'high' || gridParam === 'ultra' || gridParam === 'balanced'
      ? gridParam
      : 'balanced';

  const u0Param = params.get('u0');
  const u0Raw = u0Param !== null ? Number(u0Param) : NaN;
  const inletSpeed =
    Number.isFinite(u0Raw) && u0Raw >= 0 && u0Raw <= 0.14 ? u0Raw : defs.inletSpeed;

  const tauParam = params.get('tau');
  const tauRaw = tauParam !== null ? Number(tauParam) : NaN;
  const tau0 =
    Number.isFinite(tauRaw) && tauRaw >= 0.506 && tauRaw <= 0.95 ? tauRaw : defs.tau0;

  const aoaParam = params.get('aoa');
  const aoaRaw = aoaParam !== null ? Number(aoaParam) : NaN;
  const pitchDeg =
    Number.isFinite(aoaRaw) && aoaRaw >= -16 && aoaRaw <= 24 ? aoaRaw : defs.transform.pitchDeg;

  const lesParam = params.get('les');
  const lesMode: LesMode = lesParam === 'on' ? 'on' : lesParam === 'off' ? 'off' : 'auto';

  const subRaw = params.get('sub') !== null ? Number(params.get('sub')) : NaN;
  const fixedSubsteps =
    Number.isFinite(subRaw) && subRaw >= 2 && subRaw <= 12 ? Math.round(subRaw) : null;

  return {
    preset,
    gridId,
    transform: { ...defs.transform, pitchDeg },
    groundMode: defs.groundMode,
    refAreaMode: defs.refAreaMode,
    inletSpeed,
    tau0,
    lesMode,
    fixedSubsteps,
  };
}

export function Workspace3D({
  leftOpen,
  rightOpen,
  onCloseLeft,
  onCloseRight,
  paused,
  flushNonce,
  onTopBarSync,
}: {
  readonly leftOpen: boolean;
  readonly rightOpen: boolean;
  readonly onCloseLeft: () => void;
  readonly onCloseRight: () => void;
  readonly paused: boolean;
  readonly flushNonce: number;
  readonly onTopBarSync: (info: {
    readonly status: StatusInfo;
    readonly fps: number | null;
    readonly mcellsPerSec: number | null;
  }) => void;
}) {
  const initRef = useRef(read3DUrlInit());
  const engineRef = useRef<WebGpuD3Q19Backend | null>(null);
  const cadInputRef = useRef<HTMLInputElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sweepPlanRef = useRef<{
    readonly axis: 'pitch' | 'yaw';
    readonly values: readonly number[];
    index: number;
    startedAt: number;
  } | null>(null);

  const [bootError, setBootError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importingLabel, setImportingLabel] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [gridId, setGridId] = useState<GridPreset3DId>(initRef.current.gridId);
  const [mesh, setMesh] = useState<CadMeshData>(() => createBuiltInCadMesh(initRef.current.preset));
  const [transform, setTransform] = useState<CadTransform3D>(initRef.current.transform);
  const [groundMode, setGroundMode] = useState<GroundMode3D>(initRef.current.groundMode);
  const [refAreaMode, setRefAreaMode] = useState<RefAreaMode3D>(initRef.current.refAreaMode);
  const [wallMode, setWallMode] = useState<WallMode3D>('halfway-bb');
  const [inletSpeed, setInletSpeed] = useState<number>(initRef.current.inletSpeed);
  const [tau0, setTau0] = useState<number>(initRef.current.tau0);
  const [lesMode, setLesMode] = useState<LesMode>(initRef.current.lesMode);
  const [smagorinskyCs, setSmagorinskyCs] = useState<number>(PHYSICS_3D.smagorinskyCs);
  const [turbulence, setTurbulence] = useState<number>(0);

  const [visOverlays, setVisOverlays] = useState<VisOverlay3D>({
    surfaceCp: true,
    sliceXY: true,
    sliceXZ: false,
    sliceYZ: initRef.current.preset === 'naca0012-wing',
    sliceZNorm: 0.5,
    sliceYNorm: 0.5,
    sliceXNorm: 0.56,
    sliceField: initRef.current.preset === 'naca0012-wing' ? 'vorticity' : 'speed',
    streamlines: true,
    qWake: false,
    qThreshold: 0.45,
  });

  const [visFields, setVisFields] = useState<VisFields3D>({
    vertexCp: null,
    sliceXY: null,
    sliceXZ: null,
    sliceYZ: null,
    streamlineVertices: null,
    streamlineCount: PHYSICS_3D.streamlineCount,
    streamlineSegments: PHYSICS_3D.streamlineTrail,
    qWakePoints: null,
    qWakePointCount: 0,
  });

  const [snapshot, setSnapshot] = useState<Engine3DSnapshot | null>(null);
  const [baseline, setBaseline] = useState<Baseline3D | null>(null);
  const [sweepKind, setSweepKind] = useState<'pitch' | 'yaw' | null>(null);
  const [lastSweepAxis, setLastSweepAxis] = useState<'pitch' | 'yaw' | null>(null);
  const [sweepPoints, setSweepPoints] = useState<SweepPoint3D[]>([]);
  const [sweepProgressLabel, setSweepProgressLabel] = useState<string | null>(null);

  // Boot 3D WebGPU D3Q19 Solver on mount
  useEffect(() => {
    let cancelled = false;
    let activeEngine: WebGpuD3Q19Backend | null = null;

    void WebGpuD3Q19Backend.create({
      grid: GRID_PRESETS_3D[initRef.current.gridId],
      mesh,
      transform,
      fixedSubsteps: initRef.current.fixedSubsteps,
      onTelemetry: setSnapshot,
      onVisUpdate: setVisFields,
    })
      .then((engine) => {
        if (cancelled) {
          engine.destroy();
          return;
        }
        activeEngine = engine;
        engineRef.current = engine;
        engine.setGroundMode(groundMode);
        engine.setRefAreaMode(refAreaMode);
        engine.setWallMode(wallMode);
        engine.setInletSpeed(inletSpeed);
        engine.setTau0(tau0);
        engine.setLesMode(lesMode);
        engine.setSmagorinskyCs(smagorinskyCs);
        engine.setTurbulenceIntensity(turbulence);
        engine.setVisOverlays(visOverlays);
        engine.setPaused(paused);
        engine.enableForceTrace(true);
        window.__aervexel3DTrace = {
          getSnapshot: () => engine.getSnapshot(),
          getVisFields: () => engine.getVisFields(),
        };
        engine.start();
      })
      .catch((err) => {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
      activeEngine?.destroy();
      engineRef.current = null;
      delete window.__aervexel3DTrace;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    engineRef.current?.setPaused(paused);
  }, [paused]);

  useEffect(() => {
    if (flushNonce > 0) {
      engineRef.current?.flush();
    }
  }, [flushNonce]);

  const status: StatusInfo = snapshot?.settled
    ? {
        label: snapshot.regimeState === 'shedding' ? 'Settled · Periodic' : 'Settled · Steady',
        toneClass: 'text-[var(--status-settled)]',
        dotClass: 'bg-[var(--status-settled)]',
      }
    : {
        label: `Developing · ${Math.min(
          99,
          Math.round(((snapshot?.convectiveTime ?? 0) / Math.max(snapshot?.requiredConvectiveTime ?? 10, 1)) * 100),
        )}%`,
        toneClass: 'text-[var(--accent-cobalt-hi)]',
        dotClass: 'bg-[var(--accent-cobalt-hi)]',
      };

  useEffect(() => {
    if (!snapshot) {
      onTopBarSync({ status, fps: null, mcellsPerSec: null });
      return;
    }
    const { nx, ny, nz } = snapshot.grid;
    const mcps = snapshot.fps > 0 ? (nx * ny * nz * snapshot.substeps * snapshot.fps) / 1_000_000 : null;
    onTopBarSync({ status, fps: snapshot.fps, mcellsPerSec: mcps });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot]);

  const handleSelectPreset = useCallback((id: CadPreset3DId) => {
    const built = createBuiltInCadMesh(id);
    const defs = defaultTransformForPreset(id);
    sweepPlanRef.current = null;
    setSweepKind(null);
    setSweepProgressLabel(null);
    setMesh(built);
    setTransform(defs.transform);
    setGroundMode(defs.groundMode);
    setRefAreaMode(defs.refAreaMode);
    setInletSpeed(defs.inletSpeed);
    setTau0(defs.tau0);

    const eng = engineRef.current;
    if (eng) {
      eng.setGroundMode(defs.groundMode);
      eng.setRefAreaMode(defs.refAreaMode);
      eng.setInletSpeed(defs.inletSpeed);
      eng.setTau0(defs.tau0);
      eng.setCad(built, defs.transform);
    }

    // Highlight downstream YZ cross-flow wingtip/C-pillar vortices automatically on wings & Ahmed bodies
    setVisOverlays((prev) => {
      const next: VisOverlay3D = {
        ...prev,
        sliceYZ: id === 'naca0012-wing' || id === 'ahmed-25' || id === 'ahmed-35',
        sliceField: id === 'naca0012-wing' || id === 'ahmed-25' || id === 'ahmed-35' ? 'vorticity' : prev.sliceField,
      };
      eng?.setVisOverlays(next);
      return next;
    });
  }, []);

  const handleImportCadFile = useCallback(
    async (file: File) => {
      setImportError(null);
      setImportingLabel(`Tessellating ${file.name}…`);
      try {
        const imported = await loadCadFile(file);
        const nextTransform: CadTransform3D = {
          pitchDeg: 0,
          yawDeg: 0,
          rollDeg: 0,
          modelScale: 0.42,
          groundClearance: groundMode === 'moving-ground' ? 2.0 : 4.0,
        };
        sweepPlanRef.current = null;
        setSweepKind(null);
        setSweepProgressLabel(null);
        setMesh(imported);
        setTransform(nextTransform);
        engineRef.current?.setCad(imported, nextTransform);
      } catch (err) {
        setImportError(err instanceof Error ? err.message : String(err));
      } finally {
        setImportingLabel(null);
      }
    },
    [groundMode],
  );

  const handleUploadInput = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) void handleImportCadFile(file);
      e.target.value = '';
    },
    [handleImportCadFile],
  );

  const handleTransformChange = useCallback((next: CadTransform3D) => {
    setTransform(next);
    engineRef.current?.setTransform(next);
  }, []);

  const handleGroundChange = useCallback((next: GroundMode3D) => {
    setGroundMode(next);
    engineRef.current?.setGroundMode(next);
  }, []);

  const handleRefAreaChange = useCallback((next: RefAreaMode3D) => {
    setRefAreaMode(next);
    engineRef.current?.setRefAreaMode(next);
  }, []);

  const handleGridChange = useCallback((next: GridPreset3DId) => {
    setGridId(next);
    engineRef.current?.setGrid(GRID_PRESETS_3D[next]);
  }, []);

  const handleWallChange = useCallback((next: WallMode3D) => {
    setWallMode(next);
    engineRef.current?.setWallMode(next);
  }, []);

  const handleInletSpeed = useCallback((val: number) => {
    setInletSpeed(val);
    engineRef.current?.setInletSpeed(val);
  }, []);

  const handleTau0 = useCallback((val: number) => {
    setTau0(val);
    engineRef.current?.setTau0(val);
  }, []);

  const handleCycleLes = useCallback(() => {
    setLesMode((prev) => {
      const next: LesMode = prev === 'auto' ? 'on' : prev === 'on' ? 'off' : 'auto';
      engineRef.current?.setLesMode(next);
      return next;
    });
  }, []);

  const handleCsChange = useCallback((val: number) => {
    setSmagorinskyCs(val);
    engineRef.current?.setSmagorinskyCs(val);
  }, []);

  const handleTurbulenceChange = useCallback((val: number) => {
    setTurbulence(val);
    engineRef.current?.setTurbulenceIntensity(val);
  }, []);

  const handleVisOverlaysChange = useCallback((next: VisOverlay3D) => {
    setVisOverlays(next);
    engineRef.current?.setVisOverlays(next);
  }, []);

  const handleStartSweep = useCallback(
    (axis: 'pitch' | 'yaw') => {
      const eng = engineRef.current;
      if (!eng) return;
      const values = axis === 'pitch' ? [-4, 0, 4, 8, 12, 16] : [0, 5, 10, 15, 20];
      setSweepPoints([]);
      setSweepKind(axis);
      setLastSweepAxis(axis);
      sweepPlanRef.current = { axis, values, index: 0, startedAt: Date.now() };
      const firstTx: CadTransform3D =
        axis === 'pitch'
          ? { ...transform, pitchDeg: values[0] }
          : { ...transform, yawDeg: values[0] };
      setTransform(firstTx);
      eng.setTransform(firstTx);
      eng.flush();
      setSweepProgressLabel(`1/${values.length} (${values[0]}°)`);
    },
    [transform],
  );

  const handleStopSweep = useCallback(() => {
    sweepPlanRef.current = null;
    setSweepKind(null);
    setSweepProgressLabel(null);
  }, []);

  useEffect(() => {
    const plan = sweepPlanRef.current;
    if (!sweepKind || !plan || !snapshot) return;
    const elapsed = Date.now() - plan.startedAt;
    if (elapsed < 1600) return;

    const settledReady = snapshot.settled && snapshot.convectiveTime >= 4;
    const timedOut = elapsed >= 32000;
    if (!settledReady && !timedOut) return;

    const angleDeg = plan.values[plan.index];
    const cd = snapshot.settled ? snapshot.settledCd : snapshot.cd;
    const cl = snapshot.settled ? snapshot.settledCl : snapshot.cl;
    const cs = snapshot.settled ? snapshot.settledCs : snapshot.cs;
    const pt: SweepPoint3D = {
      axis: plan.axis,
      angleDeg,
      reynolds: snapshot.reynolds,
      cd,
      cl,
      cs,
      cmPitch: snapshot.cmPitch,
      cmYaw: snapshot.cmYaw,
      ld: Math.abs(cd) > 1e-4 ? cl / cd : 0,
      settled: snapshot.settled,
    };
    setSweepPoints((prev) => [...prev, pt]);

    const nextIdx = plan.index + 1;
    if (nextIdx < plan.values.length && engineRef.current) {
      plan.index = nextIdx;
      plan.startedAt = Date.now();
      const angle = plan.values[nextIdx];
      const nextTx: CadTransform3D =
        plan.axis === 'pitch' ? { ...transform, pitchDeg: angle } : { ...transform, yawDeg: angle };
      setTransform(nextTx);
      engineRef.current.setTransform(nextTx);
      engineRef.current.flush();
      setSweepProgressLabel(`${nextIdx + 1}/${plan.values.length} (${angle}°)`);
    } else {
      sweepPlanRef.current = null;
      setSweepKind(null);
      setSweepProgressLabel(null);
    }
  }, [snapshot, sweepKind, transform]);

  const handlePinBaseline = useCallback(() => {
    if (!snapshot || !snapshot.settled) return;
    setBaseline({
      label: `${mesh.name} (${transform.pitchDeg}°)`,
      cd: snapshot.settledCd,
      cl: snapshot.settledCl,
      cs: snapshot.settledCs,
      ld: Math.abs(snapshot.settledCd) > 0.01 ? snapshot.settledCl / snapshot.settledCd : 0,
      cmPitch: snapshot.cmPitch,
      blockagePct: snapshot.metrics.blockagePct,
      reynolds: snapshot.reynolds,
      gridLabel: snapshot.grid.label,
    });
  }, [mesh.name, snapshot, transform.pitchDeg]);

  const handleExportCsv = useCallback(() => {
    if (!snapshot || snapshot.forceSeries.length === 0) return;
    const meta = [
      `# Aervexel 3D D3Q19 RR-LBM Export`,
      `# cad=${mesh.name},grid=${snapshot.grid.label},ground=${groundMode},wall=${wallMode}`,
      `# re=${snapshot.reynolds.toFixed(1)},blockage_pct=${snapshot.metrics.blockagePct.toFixed(2)},a_front=${snapshot.metrics.frontalAreaPx.toFixed(1)},a_plan=${snapshot.metrics.planformAreaPx.toFixed(1)}`,
      `# cd_mean=${snapshot.settledCd.toFixed(6)},cl_mean=${snapshot.settledCl.toFixed(6)},cs_mean=${snapshot.settledCs.toFixed(6)},cm_pitch=${snapshot.cmPitch.toFixed(6)}`,
      'steps,t_star,cd,cl,cs,cm_pitch,cm_yaw,cm_roll',
    ];
    const rows = snapshot.forceSeries.map(
      (p) =>
        `${p.steps},${p.convectiveTime.toFixed(4)},${p.cd.toFixed(6)},${p.cl.toFixed(6)},${p.cs.toFixed(6)},${p.cmPitch.toFixed(6)},${p.cmYaw.toFixed(6)},${p.cmRoll.toFixed(6)}`,
    );
    const blob = new Blob([[...meta, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aervexel-3d-${mesh.id}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [groundMode, mesh.id, mesh.name, snapshot, wallMode]);

  const handleExportSweepCsv = useCallback(() => {
    if (sweepPoints.length === 0) return;
    const header = 'axis,angle_deg,reynolds,cd,cl,cs,cm_pitch,cm_yaw,l_over_d,settled';
    const rows = sweepPoints.map(
      (p) =>
        `${p.axis},${p.angleDeg},${p.reynolds.toFixed(1)},${p.cd.toFixed(6)},${p.cl.toFixed(6)},${p.cs.toFixed(6)},${p.cmPitch.toFixed(6)},${p.cmYaw.toFixed(6)},${p.ld.toFixed(4)},${p.settled}`,
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aervexel-3d-${lastSweepAxis ?? 'polar'}-sweep.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [lastSweepAxis, sweepPoints]);

  const handleExportReport = useCallback(() => {
    if (!snapshot) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      solver: 'D3Q19-RR-LBM-AA-WebGPU',
      cad: { name: mesh.name, triangles: mesh.triangleCount, transform },
      domain: { grid: snapshot.grid, groundMode, refAreaMode, wallMode },
      metrics: snapshot.metrics,
      telemetry: {
        reynolds: snapshot.reynolds,
        cd: snapshot.settledCd,
        cl: snapshot.settledCl,
        cs: snapshot.settledCs,
        cmPitch: snapshot.cmPitch,
        cmYaw: snapshot.cmYaw,
        cmRoll: snapshot.cmRoll,
        strouhal: snapshot.strouhal,
      },
      baseline,
    };
    const jsonBlob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const jUrl = URL.createObjectURL(jsonBlob);
    const a = document.createElement('a');
    a.href = jUrl;
    a.download = `aervexel-3d-report-${mesh.id}.json`;
    a.click();
    URL.revokeObjectURL(jUrl);

    canvasRef.current?.toBlob((png) => {
      if (!png) return;
      const pUrl = URL.createObjectURL(png);
      const imgA = document.createElement('a');
      imgA.href = pUrl;
      imgA.download = `aervexel-3d-${mesh.id}.png`;
      imgA.click();
      URL.revokeObjectURL(pUrl);
    }, 'image/png');
  }, [baseline, groundMode, mesh.id, mesh.name, mesh.triangleCount, refAreaMode, snapshot, transform, wallMode]);

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      {bootError ? (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#05070B]/95 p-6">
          <div className="max-w-md rounded-2xl border border-[#EF4444]/35 bg-[var(--bg-surface)] p-6">
            <h2 className="font-display text-sm font-semibold text-[var(--status-danger)]">
              WebGPU 3D Compute Required
            </h2>
            <p className="mt-2 text-xs leading-5 text-[var(--text-secondary)]">{bootError}</p>
          </div>
        </div>
      ) : null}

      {importError || importingLabel ? (
        <div className="pointer-events-auto absolute left-1/2 top-4 z-50 -translate-x-1/2 rounded-lg border border-[var(--border-default)] bg-[#0A0F18]/95 px-4 py-2 text-xs shadow-xl backdrop-blur-md">
          {importingLabel ? (
            <span className="font-mono text-[var(--accent-cobalt-hi)]">{importingLabel}</span>
          ) : (
            <div className="flex items-center gap-3">
              <span className="text-[var(--status-danger)]">{importError}</span>
              <button
                type="button"
                onClick={() => setImportError(null)}
                className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
      ) : null}

      <LeftPanel3D
        open={leftOpen}
        onClose={onCloseLeft}
        mesh={mesh}
        onSelectPreset={handleSelectPreset}
        cadInputRef={cadInputRef}
        onUploadCad={handleUploadInput}
        transform={transform}
        onTransformChange={handleTransformChange}
        groundMode={groundMode}
        onGroundModeChange={handleGroundChange}
        refAreaMode={refAreaMode}
        onRefAreaModeChange={handleRefAreaChange}
        gridId={gridId}
        onGridChange={handleGridChange}
        wallMode={wallMode}
        onWallModeChange={handleWallChange}
        inletSpeed={inletSpeed}
        onInletSpeedChange={handleInletSpeed}
        tau0={tau0}
        onTau0Change={handleTau0}
        lesMode={lesMode}
        onCycleLesMode={handleCycleLes}
        smagorinskyCs={smagorinskyCs}
        onCsChange={handleCsChange}
        turbulence={turbulence}
        onTurbulenceChange={handleTurbulenceChange}
        visOverlays={visOverlays}
        onVisOverlaysChange={handleVisOverlaysChange}
        onFlush={() => engineRef.current?.flush()}
        onPerturb={() => engineRef.current?.perturbWake()}
        sweepKind={sweepKind}
        sweepProgressLabel={sweepProgressLabel}
        onStartSweep={handleStartSweep}
        onStopSweep={handleStopSweep}
        snapshot={snapshot}
      />

      <section className="flex min-w-0 flex-1 flex-col bg-[var(--bg-viewport)] p-3 sm:p-4 lg:p-5">
        <Tunnel3DViewport
          grid={GRID_PRESETS_3D[gridId]}
          mesh={mesh}
          transform={transform}
          groundMode={groundMode}
          visOverlays={visOverlays}
          visFields={visFields}
          blockagePct={snapshot?.metrics.blockagePct ?? 0}
          onDropCadFile={(file) => void handleImportCadFile(file)}
          isFullscreen={isFullscreen}
          onToggleFullscreen={() => setIsFullscreen((v) => !v)}
          canvasRefOut={canvasRef}
        />

        <Chart3D
          snapshot={snapshot}
          sweepPoints={sweepPoints}
          sweepAxis={sweepKind ?? lastSweepAxis}
          onExportCsv={handleExportCsv}
          onExportSweepCsv={handleExportSweepCsv}
        />
      </section>

      <RightPanel3D
        open={rightOpen}
        onClose={onCloseRight}
        snapshot={snapshot}
        status={status}
        baseline={baseline}
        onPinBaseline={handlePinBaseline}
        onClearBaseline={() => setBaseline(null)}
        onExportReport={handleExportReport}
      />
    </div>
  );
}
