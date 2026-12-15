import type { ChangeEvent, RefObject } from 'react';
import type { GlCapabilities } from '../engine/glContext';
import {
  PHYSICS,
  type GridPresetId,
  type LesMode,
  type MaskMode,
  type MaskStats,
  type SolverBackendKind,
  type ViewMode,
  type WallMode,
} from '../types/simulation';
import type { WebGpuSupportInfo } from '../engine/SolverBackend';
import { CustomSelect, type SelectOption } from './CustomSelect';
import { Icon } from './Icons';

export type LabPresetId =
  | 're-30'
  | 're-100'
  | 're-150'
  | 'blockage-high'
  | 'naca-stall'
  | 'bluff-vs-foil';

const NACA_OPTIONS: readonly SelectOption<string>[] = [
  { value: '0012', label: 'NACA 0012', detail: 'Symmetric 12%' },
  { value: '2412', label: 'NACA 2412', detail: '2% camber' },
  { value: '4412', label: 'NACA 4412', detail: '4% camber' },
  { value: '4415', label: 'NACA 4415', detail: 'High lift' },
];

export function LeftPanel<TScene extends string>({
  open,
  onClose,
  scene,
  scenes,
  activeSceneHint,
  onSceneChange,
  activeLabPreset,
  onApplyLabPreset,
  nacaCode,
  onNacaCodeChange,
  plateAngle,
  onPlateAngleChange,
  cylinderDiameter,
  onCylinderDiameterChange,
  inletSpeed,
  onInletSpeedChange,
  tau0,
  onTau0Change,
  lesMode,
  effectiveLes,
  wallMode,
  smagorinskyCs,
  nuTurbMax,
  reynolds,
  onCycleLesMode,
  onToggleWallMode,
  onSmagorinskyCsChange,
  mrtEnabled,
  onToggleMrt,
  onPerturbWake,
  sweepKind,
  sweepProgressLabel,
  onStartSweep,
  onStopSweep,
  wakeRakeEnabled,
  wakeRakeXNorm,
  onToggleWakeRake,
  onWakeRakeXChange,
  geomInputRef,
  onImportGeometryFile,
  pboAsync,
  backendKind,
  webGpuInfo,
  onToggleBackend,
  substeps,
  glCaps,
  gridId,
  onGridChange,
  viewMode,
  onViewChange,
  gridVisible = false,
  particlesEnabled = false,
  onToggleGrid,
  onToggleParticles,
  visionScene,
  maskMode,
  onMaskModeChange,
  sensitivity,
  onSensitivityChange,
  lumaThreshold,
  onLumaThresholdChange,
  invert,
  onToggleInvert,
  multiElement,
  onToggleMultiElement,
  onRunOtsu,
  rawMask,
  brush,
  onBrushChange,
  stats,
  pipRef,
  snapFrozen,
  sourceBadge,
  sourceLabel,
  calibrating,
  calibrationPct,
  onPrimaryAction,
  clipInputRef,
  onClipFile,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly scene: TScene;
  readonly scenes: readonly { readonly id: TScene; readonly label: string; readonly hint: string }[];
  readonly activeSceneHint: string;
  readonly onSceneChange: (next: TScene) => void;
  readonly activeLabPreset: LabPresetId | null;
  readonly onApplyLabPreset: (preset: LabPresetId) => void;
  readonly nacaCode: string;
  readonly onNacaCodeChange: (code: string) => void;
  readonly plateAngle: number;
  readonly onPlateAngleChange: (deg: number) => void;
  readonly cylinderDiameter: number;
  readonly onCylinderDiameterChange: (d: number) => void;
  readonly inletSpeed: number;
  readonly onInletSpeedChange: (u0: number) => void;
  readonly tau0: number;
  readonly onTau0Change: (tau: number) => void;
  readonly lesMode: LesMode;
  readonly effectiveLes: boolean;
  readonly wallMode: WallMode;
  readonly smagorinskyCs: number;
  readonly nuTurbMax: number;
  readonly reynolds: number;
  readonly onCycleLesMode: () => void;
  readonly onToggleWallMode: () => void;
  readonly onSmagorinskyCsChange: (cs: number) => void;
  readonly mrtEnabled: boolean;
  readonly onToggleMrt: () => void;
  readonly onPerturbWake: () => void;
  readonly sweepKind: 'airfoil-polar' | 're-sweep' | null;
  readonly sweepProgressLabel: string | null;
  readonly onStartSweep: (kind: 'airfoil-polar' | 're-sweep') => void;
  readonly onStopSweep: () => void;
  readonly wakeRakeEnabled: boolean;
  readonly wakeRakeXNorm: number;
  readonly onToggleWakeRake: () => void;
  readonly onWakeRakeXChange: (xNorm: number) => void;
  readonly geomInputRef: RefObject<HTMLInputElement>;
  readonly onImportGeometryFile: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly pboAsync: boolean;
  readonly backendKind: SolverBackendKind;
  readonly webGpuInfo: WebGpuSupportInfo | null;
  readonly onToggleBackend: () => void;
  readonly substeps: number | null;
  readonly glCaps: GlCapabilities | null;
  readonly gridId: GridPresetId;
  readonly onGridChange: (next: GridPresetId) => void;
  readonly viewMode: ViewMode;
  readonly onViewChange: (next: ViewMode) => void;
  readonly gridVisible?: boolean;
  readonly particlesEnabled?: boolean;
  readonly onToggleGrid?: () => void;
  readonly onToggleParticles?: () => void;
  readonly visionScene: boolean;
  readonly maskMode: MaskMode;
  readonly onMaskModeChange: (next: MaskMode) => void;
  readonly sensitivity: number;
  readonly onSensitivityChange: (next: number) => void;
  readonly lumaThreshold: number;
  readonly onLumaThresholdChange: (next: number) => void;
  readonly invert: boolean;
  readonly onToggleInvert: () => void;
  readonly multiElement: boolean;
  readonly onToggleMultiElement: () => void;
  readonly onRunOtsu: () => void;
  readonly rawMask: boolean;
  readonly brush: number;
  readonly onBrushChange: (next: number) => void;
  readonly stats: MaskStats | undefined;
  readonly pipRef: RefObject<HTMLCanvasElement>;
  readonly snapFrozen: boolean;
  readonly sourceBadge: string;
  readonly sourceLabel: string | undefined;
  readonly calibrating: boolean;
  readonly calibrationPct: number;
  readonly onPrimaryAction: () => void;
  readonly clipInputRef: RefObject<HTMLInputElement>;
  readonly onClipFile: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const sceneOptions: SelectOption<TScene>[] = scenes.map((entry) => ({
    value: entry.id,
    label: entry.label,
  }));

  const gridOptions: SelectOption<GridPresetId>[] =
    backendKind === 'webgpu-compute'
      ? [
          { value: 'fast', label: '256 × 128', detail: 'Fast' },
          { value: 'standard', label: '384 × 192', detail: 'Standard' },
          { value: 'fine', label: '512 × 256', detail: 'Fine' },
          { value: 'ultra', label: '768 × 384', detail: 'WebGPU' },
        ]
      : [
          { value: 'fast', label: '256 × 128', detail: 'Fast' },
          { value: 'standard', label: '384 × 192', detail: 'Standard' },
          { value: 'fine', label: '512 × 256', detail: 'Fine' },
        ];

  const viewOptions: SelectOption<ViewMode>[] = [
    { value: 'smoke-vorticity', label: 'Smoke' },
    { value: 'velocity-wake', label: 'Velocity' },
    { value: 'pressure-cp', label: <>Pressure c<sub>p</sub></> },
  ];

  const mach = inletSpeed * Math.sqrt(3);
  const nu0 = (Math.max(tau0, PHYSICS.tauFloor) - 0.5) / 3;
  const lesWarning = lesMode === 'on' && reynolds > 0 && reynolds < PHYSICS.laminarLesGuardRe;
  const nuEff = nu0 + nuTurbMax;
  const nuRatio = nu0 > 0 ? nuTurbMax / nu0 : 0;

  return (
    <aside
      aria-label="2D Wind Tunnel Controls"
      className={`${
        open ? 'fixed inset-y-2.5 left-2.5 top-[4.5rem] z-40 flex rounded-2xl shadow-2xl' : 'hidden'
      } liquid-glass w-[280px] shrink-0 flex-col divide-y divide-[var(--border-default)] overflow-y-auto panel-scroll lg:static lg:z-auto lg:my-2.5 lg:ml-2.5 lg:flex lg:rounded-2xl`}
    >
      {/* Mobile drawer header */}
      <div className="flex items-center justify-between px-3.5 py-2.5 lg:hidden">
        <span className="font-display text-[12px] font-semibold text-[var(--text-primary)]">
          Tunnel Controls
        </span>
        <button type="button" onClick={onClose} className="icon-ghost" aria-label="Close controls">
          <Icon name="x" className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Block 1: Scene & Mobile View/Grid */}
      <div className="space-y-2 p-3">
        <div className="flex items-center justify-between">
          <span className="field-label">Test Section Input</span>
          <span className="telemetry-num text-[9px] text-[var(--accent-cobalt-hi)]">
            {visionScene ? 'CV 15–20 Hz' : 'MASK STATIC'}
          </span>
        </div>
        <CustomSelect
          value={scene}
          options={sceneOptions}
          onChange={onSceneChange}
          ariaLabel="Scene"
          leadingIcon="location"
        />
        <p className="text-[10px] leading-3.5 text-[var(--text-muted)]">{activeSceneHint}</p>

        {/* Guided Aero Lab Presets */}
        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between">
            <span className="field-label">Lab Presets</span>
            <button
              type="button"
              onClick={() => onApplyLabPreset('re-100')}
              className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-medium transition-colors ${
                activeLabPreset === 're-100'
                  ? 'border-[#3B82F6]/55 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
              title="One-click Cylinder Benchmark: D/H = 9.4%, Re 100, Ma 0.095, LES Auto (OFF)"
            >
              Cylinder Re 100 Bench
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                { id: 're-30', label: 'Re 30' },
                { id: 're-100', label: 'Re 100' },
                { id: 're-150', label: 'Re 150' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onApplyLabPreset(item.id)}
                className={`telemetry-num rounded border py-1 text-[10px] transition-colors ${
                  activeLabPreset === item.id
                    ? 'border-[#3B82F6]/55 bg-[var(--accent-cobalt-tint)] text-[var(--text-primary)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              onClick={() => onApplyLabPreset('blockage-high')}
              className={`rounded border py-1 text-[10px] font-medium transition-colors ${
                activeLabPreset === 'blockage-high'
                  ? 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[var(--status-warn)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              Blockage
            </button>
            <button
              type="button"
              onClick={() => onApplyLabPreset('naca-stall')}
              className={`rounded border py-1 text-[10px] font-medium transition-colors ${
                activeLabPreset === 'naca-stall'
                  ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[var(--status-settled)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              NACA Stall
            </button>
            <button
              type="button"
              onClick={() => onApplyLabPreset('bluff-vs-foil')}
              className={`rounded border py-1 text-[10px] font-medium transition-colors ${
                activeLabPreset === 'bluff-vs-foil'
                  ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[var(--status-settled)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              Bluff / Foil
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 md:hidden">
          <div>
            <p className="field-label mb-1">Grid</p>
            <CustomSelect
              value={gridId}
              options={gridOptions}
              onChange={onGridChange}
              ariaLabel="Grid resolution"
            />
          </div>
          <div>
            <p className="field-label mb-1">View</p>
            <CustomSelect
              value={viewMode}
              options={viewOptions}
              onChange={onViewChange}
              ariaLabel="View mode"
            />
          </div>
          {onToggleGrid && onToggleParticles ? (
            <div className="col-span-2 grid grid-cols-2 gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={onToggleGrid}
                className={`flex items-center justify-center gap-1.5 rounded-lg border py-1.5 text-[11px] font-medium transition-colors ${
                  gridVisible
                    ? 'border-[#3B82F6]/50 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon name="grid" className="h-3.5 w-3.5" />
                Lattice
              </button>
              <button
                type="button"
                onClick={onToggleParticles}
                className={`flex items-center justify-center gap-1.5 rounded-lg border py-1.5 text-[11px] font-medium transition-colors ${
                  particlesEnabled
                    ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[var(--status-settled)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon name="wave" className="h-3.5 w-3.5" />
                Tracers
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* Block 2: Vision Capture or Analytical / Draw Tooling */}
      {visionScene ? (
        <div className="space-y-2.5 p-3">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="field-label">Desk feed</span>
              <span className="text-[10px] text-[var(--text-secondary)]">
                {snapFrozen ? 'Trim active' : sourceLabel ?? 'Demo feed'}
              </span>
            </div>
            <div className="relative aspect-[16/10] w-full overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-viewport)]">
              <span className="pointer-events-none absolute right-1.5 top-1.5 z-10 inline-flex items-center gap-1 rounded-md border border-white/75 bg-white/85 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-wider text-[var(--text-primary)] shadow-sm backdrop-blur-md">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    snapFrozen
                      ? 'bg-[var(--accent-cobalt-hi)]'
                      : sourceBadge === 'LIVE'
                        ? 'animate-pulse bg-[var(--status-danger)]'
                        : 'bg-[var(--status-settled)]'
                  }`}
                />
                {snapFrozen ? 'FROZEN' : sourceBadge}
              </span>
              <canvas
                ref={pipRef}
                width={240}
                height={120}
                className="block h-full w-full object-contain opacity-95"
                aria-label="Raw desk camera preview with safe zone overlay"
              />
              <span className="pointer-events-none absolute bottom-1 left-1.5 font-mono text-[9px] text-[var(--accent-cobalt-hi)]">
                Safe zone
              </span>
              {snapFrozen ? (
                <span className="pointer-events-none absolute bottom-1 right-1.5 font-mono text-[9px] text-[var(--status-settled)]">
                  Trim eraser
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="field-label">Mask</span>
            <div className="inline-flex rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                onClick={() => onMaskModeChange('empty-desk')}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  maskMode === 'empty-desk'
                    ? 'bg-[var(--accent-cobalt)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Diff
              </button>
              <button
                type="button"
                onClick={() => onMaskModeChange('silhouette')}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  maskMode === 'silhouette'
                    ? 'bg-[var(--accent-cobalt)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Silhouette
              </button>
            </div>
          </div>

          <div>
            <div className="flex items-baseline justify-between">
              <span className="field-label">
                {maskMode === 'empty-desk' ? 'Sensitivity' : 'Threshold'}
              </span>
              <span className="telemetry-num text-[11px] font-medium text-[var(--text-primary)]">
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
                if (maskMode === 'empty-desk') onSensitivityChange(value);
                else onLumaThresholdChange(value);
              }}
              className="ax-slider mt-1 w-full"
              aria-label="Mask threshold"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onPrimaryAction}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--accent-cobalt)] py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-[var(--accent-cobalt-hi)]"
            >
              <Icon name="target" className="h-3.5 w-3.5" />
              Calibrate
            </button>
            <button
              type="button"
              onClick={onToggleInvert}
              className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                invert
                  ? 'border-[#3B82F6]/50 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              Invert
            </button>
            <button
              type="button"
              onClick={onRunOtsu}
              className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              Otsu
            </button>
            <button
              type="button"
              onClick={onToggleMultiElement}
              title="Keep multiple cutouts >= 120 px (e.g. wing + flap)"
              className={`w-full rounded-lg border py-1 text-[10px] font-medium transition-colors ${
                multiElement
                  ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[var(--status-settled)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              Multi-body contour: {multiElement ? 'ON (≥120 px)' : 'Largest only'}
            </button>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              {scene === 'desk' ? (
                <button
                  type="button"
                  onClick={() => clipInputRef.current?.click()}
                  className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                >
                  <Icon name="upload" className="h-3.5 w-3.5" />
                  Load clip…
                </button>
              ) : (
                <span className="text-[10px] text-[var(--text-secondary)]">
                  {calibrationPct >= 100 ? 'Desk calibrated' : 'Calibrating…'}
                </span>
              )}
              <div className="flex items-center gap-1.5">
                {rawMask ? (
                  <span className="rounded bg-[#EF4444]/15 px-1.5 py-0.5 font-mono text-[9px] font-medium text-[var(--status-danger)]">
                    RAW
                  </span>
                ) : null}
                <span className="telemetry-num text-[10px] text-[var(--text-secondary)]">
                  {calibrationPct}%
                </span>
              </div>
            </div>
            <div className="h-0.5 overflow-hidden rounded-full bg-[var(--bg-surface)]">
              <div
                className={`h-full transition-[width] duration-150 ${
                  calibrating ? 'bg-[var(--accent-cobalt-hi)]' : 'bg-[var(--status-settled)]'
                }`}
                style={{ width: `${calibrationPct}%` }}
              />
            </div>
          </div>

          <input
            ref={clipInputRef}
            type="file"
            accept="video/*"
            className="hidden"
            onChange={onClipFile}
          />
        </div>
      ) : (
        <div className="space-y-2.5 p-3">
          {scene === 'draw' ? (
            <div>
              <div className="flex items-baseline justify-between">
                <span className="field-label">Brush radius</span>
                <span className="telemetry-num text-[11px] font-medium text-[var(--text-primary)]">
                  {brush} px
                </span>
              </div>
              <input
                type="range"
                min={2}
                max={14}
                value={brush}
                onChange={(event) => onBrushChange(Number(event.target.value))}
                className="ax-slider mt-1 w-full"
                aria-label="Brush radius"
              />
              <p className="mt-1 text-[10px] leading-3.5 text-[var(--text-muted)]">
                Drag inside the tunnel to paint walls; Shift or right-drag erases.
              </p>
            </div>
          ) : scene === 'cylinder' ? (
            <div>
              <div className="flex items-baseline justify-between">
                <span className="field-label">Cylinder Diameter D</span>
                <span className="telemetry-num text-[11px] font-medium text-[var(--text-primary)]">
                  {cylinderDiameter} cells
                </span>
              </div>
              <input
                type="range"
                min={12}
                max={48}
                step={2}
                value={cylinderDiameter}
                onChange={(event) => onCylinderDiameterChange(Number(event.target.value))}
                className="ax-slider mt-1 w-full"
                aria-label="Cylinder diameter"
              />
              <div className="mt-1.5 flex items-center justify-between font-mono text-[9px] text-[var(--text-muted)]">
                <span>Drag body in tunnel to move</span>
                <span className="text-[var(--accent-cobalt-hi)]">
                  {effectiveLes ? 'LES ON' : 'LES Auto/OFF'}
                </span>
              </div>
            </div>
          ) : scene === 'airfoil' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="field-label">NACA 4-Digit</span>
                <div className="w-36">
                  <CustomSelect
                    value={nacaCode}
                    options={NACA_OPTIONS}
                    onChange={onNacaCodeChange}
                    ariaLabel="NACA Airfoil Profile"
                  />
                </div>
              </div>
              <div>
                <div className="flex items-baseline justify-between">
                  <span className="field-label">
                    Angle of Attack <span className="normal-case">α</span>
                  </span>
                  <span className="telemetry-num text-[11px] font-medium text-[var(--text-primary)]">
                    {plateAngle >= 0 ? `+${plateAngle}` : plateAngle}°
                  </span>
                </div>
                <input
                  type="range"
                  min={-15}
                  max={25}
                  value={plateAngle}
                  onChange={(event) => onPlateAngleChange(Number(event.target.value))}
                  className="ax-slider mt-1 w-full"
                  aria-label="Airfoil angle of attack"
                />
                <div className="telemetry-num mt-1 flex items-center justify-between text-[9px] text-[var(--text-muted)]">
                  <span>
                    NACA {nacaCode} · c{' '}
                    {stats && stats.chordLength > 0 ? `${Math.round(stats.chordLength)} px` : '—'}
                  </span>
                  <span>Drag body to reposition</span>
                </div>
              </div>
            </div>
          ) : (
            <div>
              <div className="flex items-baseline justify-between">
                <span className="field-label">
                  Pitch <span className="normal-case">α</span>
                </span>
                <span className="telemetry-num text-[11px] font-medium text-[var(--text-primary)]">
                  {plateAngle >= 0 ? `+${plateAngle}` : plateAngle}°
                </span>
              </div>
              <input
                type="range"
                min={-20}
                max={25}
                value={plateAngle}
                onChange={(event) => onPlateAngleChange(Number(event.target.value))}
                className="ax-slider mt-1 w-full"
                aria-label="Plate angle of attack"
              />
              <div className="mt-1.5 flex items-center justify-between font-mono text-[9px] text-[var(--text-muted)]">
                <span>Thin-airfoil 2π sin α</span>
                <span className="telemetry-num text-[var(--status-settled)]">
                  {(2 * Math.PI * Math.sin((plateAngle * Math.PI) / 180)).toFixed(2)}
                </span>
              </div>
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onPrimaryAction}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] py-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
            >
              <Icon name="refresh" className="h-3.5 w-3.5" />
              Flush flow
            </button>
            {scene !== 'draw' ? (
              <button
                type="button"
                onClick={onPerturbWake}
                title="Inject brief 0.8 t* transverse pulse to trigger asymmetric vortex shedding"
                className="flex items-center justify-center gap-1 rounded-lg border border-[#3B82F6]/40 bg-[var(--accent-cobalt-tint)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent-cobalt-hi)] transition-colors hover:bg-[#2563EB]/25"
              >
                <Icon name="zap" className="h-3.5 w-3.5" />
                Perturb wake
              </button>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => geomInputRef.current?.click()}
              title="Import Selig/Lednicer .dat airfoil or clean .svg silhouette"
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <Icon name="upload" className="h-3 w-3" />
              Import .dat / .svg
            </button>
            <input
              ref={geomInputRef}
              type="file"
              accept=".dat,.svg,image/svg+xml,text/plain"
              className="hidden"
              onChange={onImportGeometryFile}
            />
          </div>

          {/* Sweep & Wake Rake */}
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
            <div className="flex items-center justify-between">
              <span className="field-label">Sweep &amp; Wake Probe</span>
              {sweepKind ? (
                <button
                  type="button"
                  onClick={onStopSweep}
                  className="telemetry-num rounded border border-[#EF4444]/45 bg-[#EF4444]/15 px-1.5 py-0.5 text-[9px] font-medium text-[var(--status-danger)]"
                >
                  Stop ({sweepProgressLabel})
                </button>
              ) : null}
            </div>
            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                disabled={sweepKind !== null}
                onClick={() => onStartSweep('airfoil-polar')}
                className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 text-[9.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-45"
                title="Auto-step AoA [-4, 0, 4, 8, 12, 16] and plot c_l polar"
              >
                AoA Polar
              </button>
              <button
                type="button"
                disabled={sweepKind !== null}
                onClick={() => onStartSweep('re-sweep')}
                className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 text-[9.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-45"
                title="Auto-step Re [30, 60, 100, 150] vs Roshko"
              >
                Re Sweep
              </button>
              <button
                type="button"
                onClick={onToggleWakeRake}
                className={`rounded border py-1 text-[9.5px] font-medium transition-colors ${
                  wakeRakeEnabled
                    ? 'border-[#3B82F6]/50 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
                title="Toggle downstream virtual wake rake & c_d_wake"
              >
                Wake Rake
              </button>
            </div>
            {wakeRakeEnabled ? (
              <div className="flex items-center gap-2 font-mono text-[9.5px] text-[var(--text-secondary)]">
                <span>
                  x<sub>rake</sub>
                </span>
                <input
                  type="range"
                  min={0.15}
                  max={0.92}
                  step={0.02}
                  value={wakeRakeXNorm}
                  onChange={(event) => onWakeRakeXChange(Number(event.target.value))}
                  className="ax-slider flex-1"
                  aria-label="Wake rake downstream position"
                />
                <span className="telemetry-num text-[var(--text-primary)]">
                  {Math.round(wakeRakeXNorm * 100)}%
                </span>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Block 3: Solver Regime & Boundary Conditions */}
      <div className="space-y-2 p-3">
        <div className="flex items-center justify-between gap-1.5">
          <span className="field-label">Solver Regime</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onToggleMrt}
              title="Toggle D2Q9 Multi-Relaxation-Time vs single-relaxation BGK"
              className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-medium transition-colors ${
                mrtEnabled
                  ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[var(--status-settled)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              {mrtEnabled ? 'MRT' : 'BGK'}
            </button>
            <button
              type="button"
              onClick={onCycleLesMode}
              title="Cycle Smagorinsky LES: Auto (OFF below Re 190), ON, OFF"
              className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-medium transition-colors ${
                lesWarning
                  ? 'border-[#EF4444]/50 bg-[#EF4444]/15 text-[var(--status-danger)]'
                  : effectiveLes
                    ? 'border-[#3B82F6]/50 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              LES {lesMode === 'auto' ? `AUTO (${effectiveLes ? 'ON' : 'OFF'})` : lesMode.toUpperCase()}
            </button>
          </div>
        </div>

        {lesWarning ? (
          <p className="rounded border border-[#EF4444]/35 bg-[#EF4444]/10 px-2 py-1 text-[9.5px] leading-3.5 text-[var(--status-danger)]">
            Laminar guard (Re &lt; 190): LES active damps shear-layer vortex shedding.
          </p>
        ) : null}

        {effectiveLes ? (
          <div className="space-y-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
            <div className="flex items-baseline justify-between font-mono text-[9.5px]">
              <span className="text-[var(--text-secondary)]">
                Smagorinsky C<sub>s</sub>
              </span>
              <span className="telemetry-num text-[var(--text-primary)]">
                {smagorinskyCs.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0.10}
              max={0.18}
              step={0.01}
              value={smagorinskyCs}
              onChange={(event) => onSmagorinskyCsChange(Number(event.target.value))}
              className="ax-slider w-full"
              aria-label="Smagorinsky constant Cs"
            />
            <div className="telemetry-num flex items-center justify-between text-[9px] text-[var(--text-secondary)]">
              <span>
                ν<sub>eff</sub> {nuEff.toFixed(4)}
              </span>
              <span className="text-[var(--accent-cobalt-hi)]">
                peak ν<sub>t</sub>/ν<sub>0</sub> {nuRatio.toFixed(2)}
              </span>
            </div>
          </div>
        ) : null}

        <div>
          <div className="flex items-baseline justify-between">
            <span className="text-[10px] font-medium text-[var(--text-secondary)]">
              Fluid Speed (u<sub>0</sub>)
            </span>
            <span className="telemetry-num text-[10px] text-[var(--text-primary)]">
              {inletSpeed.toFixed(3)} · Ma {mach.toFixed(3)}
            </span>
          </div>
          <input
            type="range"
            min={0.0}
            max={0.22}
            step={0.005}
            value={inletSpeed}
            onChange={(event) => onInletSpeedChange(Number(event.target.value))}
            className="ax-slider mt-1 w-full"
            aria-label="Inlet lattice speed"
          />
        </div>

        <div>
          <div className="flex items-baseline justify-between">
            <span className="text-[10px] text-[var(--text-secondary)]">
              Relax τ<sub>0</sub>
            </span>
            <span className="telemetry-num text-[10px] text-[var(--text-primary)]">
              {tau0.toFixed(3)} · ν<sub>0</sub> {nu0.toFixed(4)}
            </span>
          </div>
          <input
            type="range"
            min={0.515}
            max={0.85}
            step={0.005}
            value={tau0}
            onChange={(event) => onTau0Change(Number(event.target.value))}
            className="ax-slider mt-1 w-full"
            aria-label="Base relaxation time tau0"
          />
        </div>

        <div className="grid grid-cols-2 gap-1.5 border-t border-[var(--border-subtle)] pt-2 font-mono text-[9px]">
          <div>
            <span className="block text-[var(--text-muted)]">Inlet</span>
            <span className="text-[var(--text-primary)]">
              Zou–He u<sub>x</sub>
            </span>
          </div>
          <div>
            <span className="block text-[var(--text-muted)]">Outlet</span>
            <span className="telemetry-num text-[var(--text-primary)]">
              0-grad + {PHYSICS.spongeCells}c sponge
            </span>
          </div>
          <div>
            <span className="block text-[var(--text-muted)]">Channel</span>
            <span className="text-[var(--text-primary)]">Free-slip y</span>
          </div>
          <div>
            <span className="block text-[var(--text-muted)]">Wall</span>
            <button
              type="button"
              onClick={onToggleWallMode}
              title="Toggle sub-grid Bouzidi Curved IBB vs staircase Halfway Bounce-Back"
              className="mt-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-left font-mono text-[9px] text-[var(--accent-cobalt-hi)] transition-colors hover:border-[var(--accent-cobalt-hi)] hover:text-[var(--text-primary)]"
            >
              {wallMode === 'curved-ibb' ? 'Curved IBB' : 'Halfway BB'}
            </button>
          </div>
        </div>
      </div>

      {/* Block 4: Section Geometry + WebGL2 Pipeline Hardware */}
      <div>
        <div className="grid grid-cols-2 divide-x divide-y divide-[var(--border-subtle)]">
          <div className="px-3 py-2">
            <p className="field-label">Frontal H</p>
            <p className="telemetry-num mt-0.5 text-[13px] font-medium text-[var(--text-primary)]">
              {stats ? stats.frontalHeight : '—'}
              <span className="ml-1 font-sans text-[10px] font-normal text-[var(--text-muted)]">
                px
              </span>
            </p>
          </div>
          <div className="px-3 py-2">
            <p className="field-label">Chord L</p>
            <p className="telemetry-num mt-0.5 text-[13px] font-medium text-[var(--text-primary)]">
              {stats ? stats.chordLength.toFixed(1) : '—'}
              <span className="ml-1 font-sans text-[10px] font-normal text-[var(--text-muted)]">
                px
              </span>
            </p>
          </div>
          <div className="px-3 py-2">
            <p className="field-label">Solid Area</p>
            <p className="telemetry-num mt-0.5 text-[12px] font-medium text-[var(--text-primary)]">
              {stats ? stats.areaPx : '—'}
              <span className="ml-1 font-sans text-[10px] font-normal text-[var(--text-muted)]">
                px
              </span>
            </p>
          </div>
          <div className="px-3 py-2">
            <p className="field-label">Centroid</p>
            <p className="telemetry-num mt-0.5 text-[11px] font-medium text-[var(--text-primary)]">
              {stats && stats.areaPx > 0
                ? `${Math.round(stats.centroidX)}, ${Math.round(stats.centroidY)}`
                : '—'}
            </p>
          </div>
        </div>

        <div className="border-t border-[var(--border-subtle)] px-3 py-2.5 font-mono text-[9px] leading-4 text-[var(--text-secondary)]">
          <div className="flex items-center justify-between text-[var(--text-primary)]">
            <button
              type="button"
              disabled={!webGpuInfo?.computeReady}
              onClick={onToggleBackend}
              title={
                webGpuInfo?.computeReady
                  ? 'Switch between WebGL2 MRT and WebGPU Compute LBM backends'
                  : 'WebGPU unavailable on this browser'
              }
              className={`rounded border px-1.5 py-0.5 text-[9px] font-medium transition-colors ${
                backendKind === 'webgpu-compute'
                  ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[var(--status-settled)]'
                  : 'border-[#3B82F6]/45 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
              } disabled:cursor-not-allowed disabled:opacity-60`}
            >
              {backendKind === 'webgpu-compute' ? 'WebGPU' : 'WebGL2'} ·{' '}
              {pboAsync ? 'Async' : 'Sync'}
            </button>
            <span className="telemetry-num">{substeps ?? '—'} sub/f</span>
          </div>
          <p className="mt-1">
            {backendKind === 'webgpu-compute'
              ? 'SoA f32 · WG 8×8 · STG Ring'
              : `RGBA32F 3+1 MRT · ${glCaps ? `${glCaps.maxColorAttachments} att · ${glCaps.maxTextureSize}px` : 'Float FBO'}`}
          </p>
          <p className="mt-0.5 truncate text-[var(--text-muted)]" title={glCaps?.renderer}>
            {backendKind === 'webgpu-compute'
              ? webGpuInfo?.adapterName ?? 'WebGPU Compute'
              : glCaps?.renderer || 'WebGL2 Float Target'}
          </p>
        </div>
      </div>
    </aside>
  );
}
