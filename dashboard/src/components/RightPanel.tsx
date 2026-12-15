import { PHYSICS, type BaselineA } from '../types/simulation';
import { Icon } from './Icons';
import type { StatusInfo } from './TopBar';

export function RightPanel({
  open,
  onClose,
  status,
  activeSceneLabel,
  isCylinderScene,
  visionScene,
  sourceBadge,
  isDemoFeed,
  cdValue,
  instCdValue,
  clValue,
  instClValue,
  clRmsValue,
  observedPeriods,
  blockage,
  reValue,
  reynolds,
  inletSpeed,
  wakeRakeCd,
  iouPct,
  maskMotionExceeds,
  componentCount,
  touchesBorder,
  settledWindow,
  wakeValue,
  strouhalValue,
  strouhalNum,
  ldValue,
  forceValue,
  forceYValue,
  displayAreaPx,
  snapFrozen,
  onToggleSnap,
  pinReady,
  onPinBaseline,
  baseline,
  onClearBaseline,
  onExportReport,
  trimBrush,
  onTrimBrushChange,
  baselineNote,
  baselineMetrics,
  compareReady,
  dragDeltaPct,
  liftDeltaPct,
  matchedScale,
  scaleDeltaPct,
  formatSigned,
  formatDeltaPct,
  timelineMax,
  timelineT,
  timelinePct,
  stepsLabel,
  scopeOpen,
  onToggleScope,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly status: StatusInfo;
  readonly activeSceneLabel: string;
  readonly isCylinderScene: boolean;
  readonly visionScene: boolean;
  readonly sourceBadge: string;
  readonly isDemoFeed: boolean;
  readonly cdValue: string;
  readonly instCdValue: string;
  readonly clValue: string;
  readonly instClValue: string;
  readonly clRmsValue: string;
  readonly observedPeriods: number;
  readonly blockage: number;
  readonly reValue: string;
  readonly reynolds: number;
  readonly inletSpeed: number;
  readonly wakeRakeCd: number | null;
  readonly iouPct: string;
  readonly maskMotionExceeds: boolean;
  readonly componentCount: number;
  readonly touchesBorder: boolean;
  readonly settledWindow: string;
  readonly wakeValue: string;
  readonly strouhalValue: string;
  readonly strouhalNum: number | null;
  readonly ldValue: string;
  readonly forceValue: string;
  readonly forceYValue: string;
  readonly displayAreaPx: number | null;
  readonly snapFrozen: boolean;
  readonly onToggleSnap: () => void;
  readonly pinReady: boolean;
  readonly onPinBaseline: () => void;
  readonly baseline: BaselineA | null;
  readonly onClearBaseline: () => void;
  readonly onExportReport: () => void;
  readonly trimBrush: number;
  readonly onTrimBrushChange: (next: number) => void;
  readonly baselineNote: string | null;
  readonly baselineMetrics: BaselineA['metrics'] | null;
  readonly compareReady: boolean;
  readonly dragDeltaPct: number | null;
  readonly liftDeltaPct: number | null;
  readonly matchedScale: boolean;
  readonly scaleDeltaPct: number;
  readonly formatSigned: (value: number) => string;
  readonly formatDeltaPct: (value: number | null) => string;
  readonly timelineMax: number;
  readonly timelineT: number;
  readonly timelinePct: number;
  readonly stepsLabel: string;
  readonly scopeOpen: boolean;
  readonly onToggleScope: (next: boolean) => void;
}) {
  const highBlockage = blockage > PHYSICS.highBlockagePct;
  const confinementBias = blockage > PHYSICS.blockageBiasPct;
  const modeAWarning = isCylinderScene && reynolds > PHYSICS.modeAOnsetRe;
  const roshkoRef =
    isCylinderScene && reynolds > 50 && reynolds < 150
      ? 0.212 * (1 - 21.2 / reynolds)
      : null;
  const qDyn = 0.5 * inletSpeed * inletSpeed;
  // The bar spans t* 0 → the Reynolds-dependent gate (`timelineMax`). The
  // marker flags the *minimum* gate, so it must be derived from that span
  // instead of pinning a fraction that only happened to be right for one grid.
  const minGatePct =
    timelineMax > 0
      ? Math.max(0, Math.min(100, (PHYSICS.convectiveSettleTime / timelineMax) * 100))
      : 100;

  return (
    <aside
      aria-label="Section Telemetry"
      className={`${
        open ? 'fixed inset-y-2.5 right-2.5 top-[4.5rem] z-40 flex rounded-2xl shadow-2xl' : 'hidden'
      } liquid-glass w-[300px] shrink-0 flex-col overflow-hidden lg:static lg:z-auto lg:my-2.5 lg:mr-2.5 lg:flex lg:rounded-2xl`}
    >
      {/* Block 1: Pinned Header & Convective t* hairline */}
      <div className="panel-head">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dotClass}`} />
          <h2 className="font-display truncate text-[12px] font-semibold text-[var(--text-primary)]">
            Section Telemetry
          </h2>
        </div>
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="truncate max-w-[116px] font-mono text-[10px] text-[var(--text-secondary)]"
            title={`${activeSceneLabel} · ${isDemoFeed ? 'DEMO' : visionScene ? sourceBadge : 'SOLID'}`}
          >
            {activeSceneLabel} · {isDemoFeed ? 'DEMO' : visionScene ? sourceBadge : 'SOLID'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="icon-ghost shrink-0 lg:hidden"
            aria-label="Close results"
          >
            <Icon name="x" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="flex items-center justify-between font-mono text-[10px] text-[var(--text-secondary)]">
          <span className={`font-medium ${status.toneClass}`}>{status.label}</span>
          <span className="telemetry-num">
            t* {timelineT.toFixed(2)} / {timelineMax} · {stepsLabel}
          </span>
        </div>

        <div className="relative mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--bg-surface)]">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[var(--accent-cobalt)] via-[var(--accent-cobalt-hi)] to-[var(--status-settled)] transition-[width] duration-150"
            style={{ width: `${timelinePct}%` }}
          />
          <span
            className="absolute inset-y-0 w-px bg-[var(--text-primary)]/45"
            style={{ left: `${minGatePct}%` }}
            title={`Minimum settle gate t* ${PHYSICS.convectiveSettleTime} · bar fills to t* ${timelineMax}`}
          />
        </div>
      </div>

      <div className="panel-scroll flex-1 divide-y divide-[var(--border-subtle)] overflow-y-auto">
      {/* Block 2: Hero 2D Section Forces & 2x3 Nondimensional Matrix */}
      <div>
        <div className="grid grid-cols-2 divide-x divide-[var(--border-subtle)]">
          <div className="px-3.5 py-2.5">
            <p className="field-label">
              2D Drag <span className="normal-case">c<sub>d</sub></span>
            </p>
            <p className="telemetry-num mt-1 text-[24px] font-medium leading-none tracking-tight text-[var(--text-primary)]">
              {cdValue}
            </p>
            <p className="telemetry-num mt-1 text-[9px] text-[var(--text-muted)]">
              inst {instCdValue} · q·H
            </p>
          </div>
          <div className="px-3.5 py-2.5">
            <p className="field-label">
              2D Lift <span className="normal-case">c<sub>l</sub></span>
            </p>
            <p className="telemetry-num mt-1 text-[24px] font-medium leading-none tracking-tight text-[var(--text-primary)]">
              {clValue}
            </p>
            <p className="telemetry-num mt-1 text-[9px] text-[var(--text-muted)]">
              rms {clRmsValue} · inst {instClValue}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-3 divide-x divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
          <div className="px-2.5 py-2">
            <p className="field-label">Blockage</p>
            <p
              className={`telemetry-num mt-0.5 text-[12px] font-medium ${
                highBlockage
                  ? 'text-[var(--status-danger)]'
                  : confinementBias
                    ? 'text-[var(--status-warn)]'
                    : 'text-[var(--text-primary)]'
              }`}
            >
              {blockage.toFixed(1)}%
            </p>
          </div>
          <div className="px-2.5 py-2">
            <p className="field-label">Model Re</p>
            <p className="telemetry-num mt-0.5 text-[12px] font-medium text-[var(--text-primary)]">
              {reValue}
            </p>
          </div>
          <div className="px-2.5 py-2">
            <p className="field-label">Ratio L/D</p>
            <p className="telemetry-num mt-0.5 text-[12px] font-medium text-[var(--text-primary)]">
              {ldValue}
            </p>
          </div>
          <div className="px-2.5 py-2">
            <p className="field-label">
              <span className="normal-case">c<sub>l</sub></span> rms
            </p>
            <p className="telemetry-num mt-0.5 text-[12px] font-medium text-[var(--text-primary)]">
              {wakeValue}
            </p>
          </div>
          <div className="px-2.5 py-2">
            <p className="field-label">Strouhal</p>
            <p className="telemetry-num mt-0.5 text-[12px] font-medium text-[var(--accent-cobalt-hi)]">
              {strouhalValue}
            </p>
          </div>
          <div className="px-2.5 py-2">
            <p className="field-label">Cycles / q</p>
            <p className="telemetry-num mt-0.5 text-[10px] font-medium text-[var(--text-primary)]">
              {observedPeriods} cyc · q {qDyn.toFixed(4)}
            </p>
          </div>
        </div>
      </div>

      {/* Regime & Validation Notes */}
      {roshkoRef !== null || confinementBias || modeAWarning ? (
        <div className="space-y-1 px-3.5 py-2 font-mono text-[9.5px] leading-4">
          {roshkoRef !== null ? (
            <div className="telemetry-num flex items-center justify-between text-[var(--accent-cobalt-hi)]">
              <span>Roshko 0.212(1−21.2/Re)</span>
              <span>
                {roshkoRef.toFixed(3)}
                {strouhalNum !== null
                  ? ` (${strouhalNum >= roshkoRef ? '+' : ''}${(((strouhalNum - roshkoRef) / roshkoRef) * 100).toFixed(1)}%)`
                  : ''}
              </span>
            </div>
          ) : null}
          {confinementBias ? (
            <p className="text-[var(--status-warn)]">
              Confinement bias (D/H &gt; 10%): wall proximity elevates c<sub>d</sub> &amp; St.
            </p>
          ) : null}
          {modeAWarning ? (
            <p className="text-[var(--status-danger)]">
              Re &gt; 188.5: past 2D laminar limit (real wakes transition to 3D Mode-A).
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Block 3: Diagnostics & Ladd Momentum Exchange */}
      <div className="space-y-1.5 px-3.5 py-2.5 text-[11px]">
        <div className="flex items-center justify-between">
          <span className="text-[var(--text-secondary)]">Mask Δ (IoU)</span>
          <span
            className={`telemetry-num font-medium ${
              maskMotionExceeds
                ? 'text-[var(--status-danger)]'
                : 'text-[var(--text-primary)]'
            }`}
          >
            {iouPct}%
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[var(--text-secondary)]">Contour / Safe zone</span>
          <span
            className={`telemetry-num font-medium ${
              touchesBorder
                ? 'text-[var(--status-danger)]'
                : 'text-[var(--status-settled)]'
            }`}
          >
            {componentCount} comp · {touchesBorder ? 'Open' : 'Closed'}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[var(--text-secondary)]">Settled window</span>
          <span className="telemetry-num text-[var(--text-primary)]">{settledWindow}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[var(--text-secondary)]">Fx / Fy lattice</span>
          <span className="telemetry-num text-[var(--text-primary)]">
            {forceValue} / {forceYValue}
          </span>
        </div>
        {wakeRakeCd !== null ? (
          <div className="flex items-center justify-between">
            <span className="text-[var(--text-secondary)]">
              Wake rake c<sub>d,wake</sub>
            </span>
            <span className="telemetry-num text-[var(--accent-cobalt-hi)]">
              {wakeRakeCd.toFixed(2)} (MEM {cdValue})
            </span>
          </div>
        ) : null}
        {displayAreaPx !== null ? (
          <div className="flex items-center justify-between">
            <span className="text-[var(--text-secondary)]">Area (display)</span>
            <span className="telemetry-num text-[var(--text-primary)]">
              {Math.round(displayAreaPx)} px
            </span>
          </div>
        ) : null}
      </div>

      {/* Block 4: Snap & Baseline A/B Lab */}
      <div className="space-y-2 p-3.5">
        <button
          type="button"
          onClick={onToggleSnap}
          className={`flex w-full items-center justify-center gap-2 rounded-lg border py-1.5 text-[12px] font-medium transition-colors ${
            snapFrozen
              ? 'border-[var(--accent-cobalt-hi)] bg-[var(--accent-cobalt)] text-white hover:bg-[var(--accent-cobalt-hi)]'
              : 'border-[#3B82F6]/50 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)] hover:bg-[var(--accent-cobalt)] hover:text-white'
          }`}
        >
          <Icon name="snowflake" className="h-3.5 w-3.5" />
          {snapFrozen
            ? visionScene
              ? 'Return to live cam'
              : 'Unfreeze'
            : 'Snap & freeze'}
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onPinBaseline}
            disabled={!pinReady}
            title={
              pinReady
                ? 'Pin settled Baseline A and draw the dotted ghost'
                : 'Freeze a settled, closed contour first'
            }
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border py-1.5 text-[11px] font-medium transition-colors ${
              pinReady
                ? 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
                : 'cursor-not-allowed border-[var(--border-subtle)] bg-transparent text-[var(--text-muted)]'
            }`}
          >
            <Icon name="pin" className="h-3.5 w-3.5" />
            {baseline ? 'A pinned' : 'Pin baseline A'}
          </button>
          {baseline ? (
            <button
              type="button"
              onClick={onClearBaseline}
              className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 px-2.5 py-1.5 text-[11px] font-medium text-[var(--status-danger)] transition-colors hover:bg-[#EF4444]/20"
            >
              Clear
            </button>
          ) : null}
        </div>

        {snapFrozen ? (
          <label className="flex items-center gap-2.5 pt-0.5 text-[11px] text-[var(--text-secondary)]">
            <span>Trim</span>
            <input
              type="range"
              min={2}
              max={16}
              value={trimBrush}
              onChange={(event) => onTrimBrushChange(Number(event.target.value))}
              className="ax-slider flex-1"
            />
            <span className="telemetry-num w-5 text-right text-[11px] font-medium text-[var(--text-primary)]">
              {trimBrush}
            </span>
          </label>
        ) : null}

        {baselineNote ? (
          <p className="rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/10 px-2.5 py-1.5 text-[11px] leading-4 text-[var(--status-danger)]">
            {baselineNote}
          </p>
        ) : null}

        {baselineMetrics ? (
          <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
            <p className="telemetry-num text-[11px] text-[var(--text-secondary)]">
              A: c<sub>d</sub> {baselineMetrics.cd.toFixed(2)} · c<sub>l</sub>{' '}
              {formatSigned(baselineMetrics.cl)} · {baselineMetrics.blockagePct.toFixed(1)}%
            </p>
            {compareReady ? (
              <>
                <div className="telemetry-num mt-1 flex items-center gap-4 text-[12px] font-medium">
                  <span
                    className={
                      dragDeltaPct !== null && dragDeltaPct < -0.5
                        ? 'text-[var(--status-settled)]'
                        : dragDeltaPct !== null && dragDeltaPct > 0.5
                          ? 'text-[var(--status-danger)]'
                          : 'text-[var(--text-primary)]'
                    }
                  >
                    {formatDeltaPct(dragDeltaPct)} drag
                  </span>
                  <span
                    className={
                      liftDeltaPct !== null && liftDeltaPct > 0.5
                        ? 'text-[var(--status-settled)]'
                        : liftDeltaPct !== null && liftDeltaPct < -0.5
                          ? 'text-[var(--status-danger)]'
                          : 'text-[var(--text-primary)]'
                    }
                  >
                    {formatDeltaPct(liftDeltaPct)} lift
                  </span>
                </div>
                <p
                  className={`mt-1 text-[11px] font-medium ${
                    matchedScale
                      ? 'text-[var(--status-settled)]'
                      : 'text-[var(--status-danger)]'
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
              <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                {snapFrozen ? 'Settling B…' : 'Hold prototype B to compare.'}
              </p>
            )}
          </div>
        ) : (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px] leading-4 text-[var(--text-secondary)]">
            <p className="font-display text-[10px] font-semibold uppercase tracking-wider text-[var(--text-primary)]">
              A/B Test Protocol
            </p>
            <p className="mt-0.5">
              1. Settle · 2. <kbd className="font-mono text-[var(--text-primary)]">Space</kbd> freeze + trim ·
              3. <kbd className="font-mono text-[var(--text-primary)]">B</kbd> pin A ghost &amp; compare B
            </p>
          </div>
        )}

        <button
          type="button"
          onClick={onExportReport}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] py-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
        >
          <Icon name="download" className="h-3.5 w-3.5 text-[var(--accent-cobalt-hi)]" />
          Export Report (JSON + PNG)
        </button>
      </div>
      </div>

      {/* Block 5: Pinned Scientific Honesty Footer */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-[10px] text-[var(--text-muted)]">
        <span>
          2D section LBM · not 3D C<sub>L</sub>/C<sub>D</sub>
        </span>
        <button
          type="button"
          data-scope-trigger
          onClick={() => onToggleScope(!scopeOpen)}
          className="shrink-0 font-medium text-[var(--accent-cobalt-hi)] hover:underline"
        >
          Physics Scope
        </button>
      </div>
    </aside>
  );
}
