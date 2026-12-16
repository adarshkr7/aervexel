import type { ChangeEvent, RefObject, ReactNode } from 'react';
import { Icon } from '../components/Icons';
import type { LesMode } from '../types/simulation';
import {
  GRID_PRESETS_3D,
  PHYSICS_3D,
  type CadMeshData,
  type CadOrientationOp,
  type CadPreset3DId,
  type CadTransform3D,
  type Engine3DSnapshot,
  type GridPreset3DId,
  type GroundMode3D,
  type RefAreaMode3D,
  type SliceField3D,
  type VisOverlay3D,
  type WallMode3D,
} from '../types/simulation3d';

const PRESET_CARDS: readonly { readonly id: CadPreset3DId; readonly label: string }[] = [
  { id: 'sphere', label: 'Sphere' },
  { id: 'ahmed-25', label: 'Ahmed 25°' },
  { id: 'ahmed-35', label: 'Ahmed 35°' },
  { id: 'naca0012-wing', label: 'NACA Wing' },
  { id: 'bluff-cube', label: 'Cube' },
];

export function LeftPanel3D({
  open,
  onClose,
  mesh,
  onSelectPreset,
  cadInputRef,
  onUploadCad,
  onReorientCad,
  onResetOrientation,
  canResetOrientation,
  transform,
  onTransformChange,
  groundMode,
  onGroundModeChange,
  refAreaMode,
  onRefAreaModeChange,
  gridId,
  onGridChange,
  wallMode,
  onWallModeChange,
  inletSpeed,
  onInletSpeedChange,
  tau0,
  onTau0Change,
  lesMode,
  onCycleLesMode,
  smagorinskyCs,
  onCsChange,
  turbulence,
  onTurbulenceChange,
  visOverlays,
  onVisOverlaysChange,
  onFlush,
  onPerturb,
  sweepKind,
  sweepProgressLabel,
  onStartSweep,
  onStopSweep,
  snapshot,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly mesh: CadMeshData;
  readonly onSelectPreset: (id: CadPreset3DId) => void;
  readonly cadInputRef: RefObject<HTMLInputElement>;
  readonly onUploadCad: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onReorientCad: (op: CadOrientationOp) => void;
  readonly onResetOrientation: () => void;
  readonly canResetOrientation: boolean;
  readonly transform: CadTransform3D;
  readonly onTransformChange: (next: CadTransform3D) => void;
  readonly groundMode: GroundMode3D;
  readonly onGroundModeChange: (next: GroundMode3D) => void;
  readonly refAreaMode: RefAreaMode3D;
  readonly onRefAreaModeChange: (next: RefAreaMode3D) => void;
  readonly gridId: GridPreset3DId;
  readonly onGridChange: (next: GridPreset3DId) => void;
  readonly wallMode: WallMode3D;
  readonly onWallModeChange: (next: WallMode3D) => void;
  readonly inletSpeed: number;
  readonly onInletSpeedChange: (val: number) => void;
  readonly tau0: number;
  readonly onTau0Change: (val: number) => void;
  readonly lesMode: LesMode;
  readonly onCycleLesMode: () => void;
  readonly smagorinskyCs: number;
  readonly onCsChange: (val: number) => void;
  readonly turbulence: number;
  readonly onTurbulenceChange: (val: number) => void;
  readonly visOverlays: VisOverlay3D;
  readonly onVisOverlaysChange: (next: VisOverlay3D) => void;
  readonly onFlush: () => void;
  readonly onPerturb: () => void;
  readonly sweepKind: 'pitch' | 'yaw' | null;
  readonly sweepProgressLabel: string | null;
  readonly onStartSweep: (kind: 'pitch' | 'yaw') => void;
  readonly onStopSweep: () => void;
  readonly snapshot: Engine3DSnapshot | null;
}) {
  const re = snapshot?.reynolds ?? 0;
  const lesActive = snapshot?.lesActive ?? false;
  const maxStorageMB = snapshot?.maxStorageMB ?? 128;

  return (
    <aside
      aria-label="3D CAD Tunnel Controls"
      className={`${
        open ? 'flex fixed inset-y-2.5 left-2.5 top-[4.5rem] z-40 w-[280px] rounded-2xl shadow-2xl' : 'hidden'
      } liquid-glass shrink-0 flex-col overflow-hidden lg:static lg:inset-auto lg:z-auto lg:my-2.5 lg:ml-2.5 lg:flex lg:w-[288px] lg:rounded-2xl`}
    >
      <div className="panel-head">
        <span className="panel-title">
          <Icon name="sliders" className="h-3.5 w-3.5 text-[var(--accent-cobalt-hi)]" />
          3D CAD Setup
        </span>
        <div className="flex items-center gap-2">
          <span className="telemetry-num text-[10px] text-[var(--text-secondary)]">
            {mesh.triangleCount.toLocaleString()} tris
          </span>
          <button type="button" onClick={onClose} className="icon-ghost lg:hidden" aria-label="Close">
            <Icon name="x" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="panel-scroll flex-1 space-y-3 overflow-y-auto px-3 py-2.5 text-xs">
        {/* CAD Validation Meshes & Multi-Format Loader */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="field-label">3D CAD Geometry</span>
            <span className="truncate max-w-[130px] font-mono text-[10px] text-[var(--accent-cobalt-hi)]">
              {mesh.name}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {PRESET_CARDS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectPreset(p.id)}
                className={`rounded-md border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                  mesh.presetId === p.id
                    ? 'border-[#3B82F6]/60 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => cadInputRef.current?.click()}
              title="Import .stl, .obj, .glb, .gltf, .step, .stp"
              className="flex items-center justify-center gap-1 rounded-md border border-dashed border-[#3B82F6]/45 bg-[var(--accent-cobalt-tint)] px-1.5 py-1 text-[10px] font-medium text-[var(--accent-cobalt-hi)] transition-colors hover:bg-[#2563EB]/25"
            >
              <Icon name="upload" className="h-3 w-3" />
              CAD
            </button>
            <input
              ref={cadInputRef}
              type="file"
              accept=".stl,.obj,.glb,.gltf,.step,.stp"
              className="hidden"
              onChange={onUploadCad}
            />
          </div>

          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between">
              <span className="field-label">Model Orientation</span>
              {canResetOrientation ? (
                <button
                  type="button"
                  onClick={onResetOrientation}
                  title="Restore initial CAD orientation"
                  className="font-mono text-[9.5px] font-medium text-[var(--accent-cobalt-hi)] hover:underline"
                >
                  Reset
                </button>
              ) : (
                <span className="font-mono text-[9px] text-[var(--text-muted)]">
                  90° Turn / Mirror
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => onReorientCad('turn-left')}
                title="Turn model left 90° around vertical axis"
                className="flex items-center justify-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <Icon name="rotate-left" className="h-3 w-3 text-[var(--accent-cobalt)]" />
                Turn Left
              </button>
              <button
                type="button"
                onClick={() => onReorientCad('turn-right')}
                title="Turn model right 90° around vertical axis"
                className="flex items-center justify-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <Icon name="rotate-right" className="h-3 w-3 text-[var(--accent-cobalt)]" />
                Turn Right
              </button>
              <button
                type="button"
                onClick={() => onReorientCad('turn-up')}
                title="Pitch model up 90°"
                className="flex items-center justify-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <Icon name="arrow-up" className="h-3 w-3 text-[var(--accent-cobalt)]" />
                Turn Up
              </button>
              <button
                type="button"
                onClick={() => onReorientCad('turn-down')}
                title="Pitch model down 90°"
                className="flex items-center justify-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <Icon name="arrow-down" className="h-3 w-3 text-[var(--accent-cobalt)]" />
                Turn Down
              </button>
              <button
                type="button"
                onClick={() => onReorientCad('flip-vertical')}
                title="Flip model vertically (mirror top ↔ bottom)"
                className="flex items-center justify-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <Icon name="flip-vertical" className="h-3 w-3 text-[var(--accent-cobalt)]" />
                Flip Vertical
              </button>
              <button
                type="button"
                onClick={() => onReorientCad('flip-horizontal')}
                title="Flip model horizontally (mirror nose ↔ tail)"
                className="flex items-center justify-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <Icon name="flip-horizontal" className="h-3 w-3 text-[var(--accent-cobalt)]" />
                Flip Horizontal
              </button>
            </div>
          </div>
        </div>

        {/* Transform & Ground Mode */}
        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
          <span className="field-label">Transform &amp; Tunnel</span>

          <div>
            <div className="mb-0.5 flex justify-between font-mono text-[10px]">
              <span className="text-[var(--text-secondary)]">Pitch (AoA α)</span>
              <span className="telemetry-num text-[var(--text-primary)]">
                {transform.pitchDeg > 0 ? `+${transform.pitchDeg}` : transform.pitchDeg}°
              </span>
            </div>
            <input
              type="range"
              min={-16}
              max={24}
              step={1}
              value={transform.pitchDeg}
              onChange={(e) => onTransformChange({ ...transform, pitchDeg: Number(e.target.value) })}
              className="ax-slider w-full"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="mb-0.5 flex justify-between font-mono text-[10px]">
                <span className="text-[var(--text-secondary)]">Yaw β</span>
                <span className="telemetry-num text-[var(--text-primary)]">{transform.yawDeg}°</span>
              </div>
              <input
                type="range"
                min={-25}
                max={25}
                step={1}
                value={transform.yawDeg}
                onChange={(e) => onTransformChange({ ...transform, yawDeg: Number(e.target.value) })}
                className="ax-slider w-full"
              />
            </div>
            <div>
              <div className="mb-0.5 flex justify-between font-mono text-[10px]">
                <span className="text-[var(--text-secondary)]">Roll</span>
                <span className="telemetry-num text-[var(--text-primary)]">{transform.rollDeg}°</span>
              </div>
              <input
                type="range"
                min={-30}
                max={30}
                step={1}
                value={transform.rollDeg}
                onChange={(e) => onTransformChange({ ...transform, rollDeg: Number(e.target.value) })}
                className="ax-slider w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="mb-0.5 flex justify-between font-mono text-[10px]">
                <span className="text-[var(--text-secondary)]">Scale</span>
                <span className="telemetry-num text-[var(--text-primary)]">
                  {Math.round(transform.modelScale * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.18}
                max={0.82}
                step={0.02}
                value={transform.modelScale}
                onChange={(e) => onTransformChange({ ...transform, modelScale: Number(e.target.value) })}
                className="ax-slider w-full"
              />
            </div>
            <div>
              <div className="mb-0.5 flex justify-between font-mono text-[10px]">
                <span className="text-[var(--text-secondary)]">Clearance</span>
                <span className="telemetry-num text-[var(--text-primary)]">
                  {transform.groundClearance}c
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={14}
                step={0.5}
                value={transform.groundClearance}
                onChange={(e) => onTransformChange({ ...transform, groundClearance: Number(e.target.value) })}
                className="ax-slider w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => onGroundModeChange(groundMode === 'free-air' ? 'moving-ground' : 'free-air')}
              className={`rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
                groundMode === 'moving-ground'
                  ? 'border-[#3B82F6]/50 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              {groundMode === 'moving-ground' ? 'Moving Ground' : 'Free-Air'}
            </button>
            <button
              type="button"
              onClick={() => onRefAreaModeChange(refAreaMode === 'frontal' ? 'planform' : 'frontal')}
              className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              A<sub>ref</sub>: {refAreaMode === 'frontal' ? 'Frontal' : 'Planform'}
            </button>
          </div>
        </div>

        {/* Actions + Automated 3D Sweeps */}
        <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={onFlush}
              className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] py-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
            >
              <Icon name="refresh" className="h-3 w-3" />
              Flush Flow
            </button>
            <button
              type="button"
              onClick={onPerturb}
              className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-[#3B82F6]/40 bg-[var(--accent-cobalt-tint)] py-1.5 text-[11px] font-medium text-[var(--accent-cobalt-hi)] transition-colors hover:bg-[#2563EB]/25"
            >
              Perturb Wake
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {sweepKind ? (
              <button
                type="button"
                onClick={onStopSweep}
                className="telemetry-num col-span-2 rounded-md border border-[#EF4444]/45 bg-[#EF4444]/15 py-1 text-[10px] font-medium text-[var(--status-danger)]"
              >
                Stop Sweep ({sweepProgressLabel})
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onStartSweep('pitch')}
                  className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  Pitch Sweep (α)
                </button>
                <button
                  type="button"
                  onClick={() => onStartSweep('yaw')}
                  className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  Yaw Sweep (β)
                </button>
              </>
            )}
          </div>
        </div>

        {/* 3D Grid Tiers & Solver Physics */}
        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
          <div className="flex items-center justify-between">
            <span className="field-label">3D Solver &amp; Voxel Tier</span>
            <button
              type="button"
              onClick={onCycleLesMode}
              className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-medium transition-colors ${
                lesActive
                  ? 'border-[#3B82F6]/45 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              {lesMode === 'auto' ? `LES AUTO (${lesActive ? 'ON' : 'OFF'})` : lesMode === 'on' ? 'LES ON' : 'LES OFF'}
            </button>
          </div>

          {lesMode === 'on' && re > 0 && re < 200 ? (
            <p className="rounded border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-2 py-1 text-[10px] text-[var(--status-warn)]">
              Smagorinsky LES active below Re = 200 may overdamp laminar shear layers.
            </p>
          ) : null}

          <div className="grid grid-cols-2 gap-1">
            {(Object.keys(GRID_PRESETS_3D) as GridPreset3DId[]).map((id) => {
              const g = GRID_PRESETS_3D[id];
              const disabled = id === 'ultra' && maxStorageMB < 95;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={disabled}
                  onClick={() => onGridChange(id)}
                  title={disabled ? 'Requires >=95 MB maxStorageBufferBindingSize' : `${g.label} voxels`}
                  className={`telemetry-num rounded border px-2 py-1 text-[10px] transition-colors ${
                    gridId === id
                      ? 'border-[#3B82F6]/60 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40'
                  }`}
                >
                  {g.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-[var(--text-secondary)]">Wall BC</span>
            <button
              type="button"
              onClick={() => onWallModeChange(wallMode === 'halfway-bb' ? 'curved-ibb' : 'halfway-bb')}
              className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
            >
              {wallMode === 'curved-ibb' ? 'Curved IBB (Ray q)' : 'Halfway BB'}
            </button>
          </div>

          <div>
            <div className="mb-0.5 flex justify-between font-mono text-[10px]">
              <span className="font-medium text-[var(--text-secondary)]">
                Fluid Speed (u<sub>0</sub>)
              </span>
              <span className="telemetry-num text-[var(--text-primary)]">
                {inletSpeed.toFixed(3)} · Ma {(inletSpeed * Math.sqrt(3)).toFixed(3)}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={0.24}
              step={0.005}
              value={inletSpeed}
              onChange={(e) => onInletSpeedChange(Number(e.target.value))}
              className="ax-slider w-full"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="mb-0.5 flex justify-between font-mono text-[10px]">
                <span className="text-[var(--text-secondary)]">
                  τ<sub>0</sub>
                </span>
                <span className="telemetry-num text-[var(--text-primary)]">{tau0.toFixed(3)}</span>
              </div>
              <input
                type="range"
                min={PHYSICS_3D.tauFloor}
                max={0.85}
                step={0.004}
                value={tau0}
                onChange={(e) => onTau0Change(Number(e.target.value))}
                className="ax-slider w-full"
              />
            </div>
            <div>
              <div className="mb-0.5 flex justify-between font-mono text-[10px]">
                <span className="text-[var(--text-secondary)]">Turb %</span>
                <span className="telemetry-num text-[var(--text-primary)]">
                  {Math.round(turbulence * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={0.12}
                step={0.01}
                value={turbulence}
                onChange={(e) => onTurbulenceChange(Number(e.target.value))}
                className="ax-slider w-full"
              />
            </div>
          </div>

          {lesActive ? (
            <div>
              <div className="mb-0.5 flex justify-between font-mono text-[10px]">
                <span className="text-[var(--text-secondary)]">
                  Smagorinsky C<sub>s</sub>
                </span>
                <span className="telemetry-num text-[var(--text-primary)]">
                  {smagorinskyCs.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min={0.08}
                max={0.22}
                step={0.01}
                value={smagorinskyCs}
                onChange={(e) => onCsChange(Number(e.target.value))}
                className="ax-slider w-full"
              />
            </div>
          ) : null}
        </div>

        {/* 3D Aerodynamic Overlays & Cut Planes */}
        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
          <span className="field-label">3D Field Overlays</span>

          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              onClick={() => onVisOverlaysChange({ ...visOverlays, surfaceCp: !visOverlays.surfaceCp })}
              className={`rounded border py-1 text-[10px] font-medium transition-colors ${
                visOverlays.surfaceCp
                  ? 'border-[#3B82F6]/50 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              Surface C<sub>p</sub>
            </button>
            <button
              type="button"
              onClick={() => onVisOverlaysChange({ ...visOverlays, streamlines: !visOverlays.streamlines })}
              className={`rounded border py-1 text-[10px] font-medium transition-colors ${
                visOverlays.streamlines
                  ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[var(--status-settled)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              Streamlines
            </button>
            <button
              type="button"
              onClick={() => onVisOverlaysChange({ ...visOverlays, qWake: !visOverlays.qWake })}
              className={`rounded border py-1 text-[10px] font-medium transition-colors ${
                visOverlays.qWake
                  ? 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[var(--status-warn)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              Q-Wake
            </button>
          </div>

          {visOverlays.qWake ? (
            <div>
              <div className="mb-0.5 flex justify-between font-mono text-[10px]">
                <span className="text-[var(--text-secondary)]">Q* Threshold</span>
                <span className="telemetry-num text-[var(--text-primary)]">
                  {visOverlays.qThreshold.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min={0.1}
                max={2.5}
                step={0.05}
                value={visOverlays.qThreshold}
                onChange={(e) => onVisOverlaysChange({ ...visOverlays, qThreshold: Number(e.target.value) })}
                className="ax-slider w-full"
              />
            </div>
          ) : null}

          <div className="grid grid-cols-3 gap-1">
            {([
              { id: 'speed', label: <>|u|/u<sub>0</sub></> },
              { id: 'vorticity', label: '|ω|' },
              { id: 'cp', label: <>C<sub>p</sub></> },
            ] as readonly { id: SliceField3D; label: ReactNode }[]).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => onVisOverlaysChange({ ...visOverlays, sliceField: f.id })}
                className={`rounded border py-0.5 font-mono text-[10px] transition-colors ${
                  visOverlays.sliceField === f.id
                    ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onVisOverlaysChange({ ...visOverlays, sliceXY: !visOverlays.sliceXY })}
                className={`w-10 shrink-0 rounded border py-0.5 font-mono text-[10px] transition-colors ${
                  visOverlays.sliceXY
                    ? 'border-[#3B82F6]/55 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                XY
              </button>
              <input
                type="range"
                min={0.08}
                max={0.92}
                step={0.02}
                disabled={!visOverlays.sliceXY}
                value={visOverlays.sliceZNorm}
                onChange={(e) => onVisOverlaysChange({ ...visOverlays, sliceZNorm: Number(e.target.value) })}
                className="ax-slider flex-1"
                aria-label="XY cut plane Z position"
              />
              <span className="telemetry-num w-8 text-right text-[10px] text-[var(--text-secondary)]">
                {Math.round(visOverlays.sliceZNorm * 100)}%
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onVisOverlaysChange({ ...visOverlays, sliceXZ: !visOverlays.sliceXZ })}
                className={`w-10 shrink-0 rounded border py-0.5 font-mono text-[10px] transition-colors ${
                  visOverlays.sliceXZ
                    ? 'border-[#3B82F6]/55 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                XZ
              </button>
              <input
                type="range"
                min={0.08}
                max={0.92}
                step={0.02}
                disabled={!visOverlays.sliceXZ}
                value={visOverlays.sliceYNorm}
                onChange={(e) => onVisOverlaysChange({ ...visOverlays, sliceYNorm: Number(e.target.value) })}
                className="ax-slider flex-1"
                aria-label="XZ cut plane Y position"
              />
              <span className="telemetry-num w-8 text-right text-[10px] text-[var(--text-secondary)]">
                {Math.round(visOverlays.sliceYNorm * 100)}%
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onVisOverlaysChange({ ...visOverlays, sliceYZ: !visOverlays.sliceYZ })}
                className={`w-10 shrink-0 rounded border py-0.5 font-mono text-[10px] transition-colors ${
                  visOverlays.sliceYZ
                    ? 'border-[#3B82F6]/55 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                YZ
              </button>
              <input
                type="range"
                min={0.2}
                max={0.85}
                step={0.02}
                disabled={!visOverlays.sliceYZ}
                value={visOverlays.sliceXNorm}
                onChange={(e) => onVisOverlaysChange({ ...visOverlays, sliceXNorm: Number(e.target.value) })}
                className="ax-slider flex-1"
                aria-label="YZ cut plane X position"
              />
              <span className="telemetry-num w-8 text-right text-[10px] text-[var(--text-secondary)]">
                {Math.round(visOverlays.sliceXNorm * 100)}%
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Engine Specs Footer */}
      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[10px]">
        <div className="flex items-center justify-between">
          <span className="text-[var(--accent-cobalt-hi)]">WebGPU D3Q19 · A-A</span>
          <span className="telemetry-num text-[var(--text-primary)]">{snapshot?.substeps ?? 6} sub/f</span>
        </div>
        <p className="mt-0.5 truncate text-[9px] text-[var(--text-muted)]">
          RR-LBM · {snapshot?.adapterName ?? 'WebGPU GPU'} · {snapshot?.maxStorageMB ?? 128}MB
        </p>
      </div>
    </aside>
  );
}
