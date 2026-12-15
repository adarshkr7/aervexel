import { Icon } from '../components/Icons';
import type { StatusInfo } from '../components/TopBar';
import { TELEMETRY_3D, type Baseline3D, type Engine3DSnapshot } from '../types/simulation3d';

function fmtSigned(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v).toFixed(digits);
  return v < 0 ? `−${abs}` : `+${abs}`;
}

export function RightPanel3D({
  open,
  onClose,
  snapshot,
  status,
  baseline,
  onPinBaseline,
  onClearBaseline,
  onExportReport,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly snapshot: Engine3DSnapshot | null;
  readonly status: StatusInfo;
  readonly baseline: Baseline3D | null;
  readonly onPinBaseline: () => void;
  readonly onClearBaseline: () => void;
  readonly onExportReport: () => void;
}) {
  const settled = Boolean(snapshot?.settled);
  const cdVal = snapshot && settled ? snapshot.settledCd.toFixed(2) : '—';
  const clVal = snapshot && settled ? fmtSigned(snapshot.settledCl) : '—';
  const csVal = snapshot && settled ? fmtSigned(snapshot.settledCs) : '—';
  const ldVal =
    snapshot && settled && Math.abs(snapshot.settledCd) > 0.01
      ? (snapshot.settledCl / snapshot.settledCd).toFixed(2)
      : '—';

  const blockagePct = snapshot?.metrics.blockagePct ?? 0;
  const reqT = snapshot?.requiredConvectiveTime ?? 10;
  const curT = Math.min(reqT, snapshot?.convectiveTime ?? 0);
  const pct = reqT > 0 ? (curT / reqT) * 100 : 0;
  const minGatePct =
    reqT > 0 ? Math.max(0, Math.min(100, (TELEMETRY_3D.convectiveSettleTime / reqT) * 100)) : 100;

  return (
    <aside
      aria-label="3D Aerodynamic Telemetry"
      className={`${
        open ? 'flex fixed inset-y-2.5 right-2.5 top-[4.5rem] z-40 w-[292px] rounded-2xl shadow-2xl' : 'hidden'
      } liquid-glass shrink-0 flex-col overflow-hidden lg:static lg:inset-auto lg:z-auto lg:my-2.5 lg:mr-2.5 lg:flex lg:w-[304px] lg:rounded-2xl`}
    >
      <div className="panel-head">
        <span className="panel-title">
          <span className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`} />
          3D Aerodynamics
        </span>
        <button type="button" onClick={onClose} className="icon-ghost lg:hidden" aria-label="Close">
          <Icon name="x" className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Settling Gate Bar */}
      <div className="border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className={`font-medium ${status.toneClass}`}>{status.label}</span>
          <span className="telemetry-num text-[10px] text-[var(--text-secondary)]">
            t* {curT.toFixed(1)}/{reqT.toFixed(0)} · {snapshot ? snapshot.settleSteps.toLocaleString('en-US') : '—'}
          </span>
        </div>
        <div className="relative mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
          <div
            className={`h-full rounded-full transition-all duration-150 ${
              settled ? 'bg-[var(--status-settled)]' : 'bg-[var(--accent-cobalt-hi)]'
            }`}
            style={{ width: `${pct}%` }}
          />
          <span
            className="absolute inset-y-0 w-px bg-[var(--text-primary)]/45"
            style={{ left: `${minGatePct}%` }}
            title={`Minimum settle gate t* ${TELEMETRY_3D.convectiveSettleTime} · settles at t* ${reqT.toFixed(0)}`}
          />
        </div>
      </div>

      <div className="panel-scroll flex-1 divide-y divide-[var(--border-subtle)] overflow-y-auto text-xs">
        {/* Hero Force Trio: C_D, C_L, C_S */}
        <div>
          <div className="grid grid-cols-3 divide-x divide-[var(--border-subtle)]">
            <div className="px-2.5 py-2.5">
              <p className="field-label">
                Drag <span className="normal-case">C<sub>D</sub></span>
              </p>
              <p className="telemetry-num mt-1 text-[20px] font-medium text-[var(--text-primary)]">
                {cdVal}
              </p>
              <p className="telemetry-num text-[9px] text-[var(--text-muted)]">
                inst {snapshot ? snapshot.cd.toFixed(2) : '—'}
              </p>
            </div>
            <div className="px-2.5 py-2.5">
              <p className="field-label">
                Lift <span className="normal-case">C<sub>L</sub></span>
              </p>
              <p className="telemetry-num mt-1 text-[20px] font-medium text-[var(--text-primary)]">
                {clVal}
              </p>
              <p className="telemetry-num text-[9px] text-[var(--text-muted)]">
                inst {snapshot ? fmtSigned(snapshot.cl) : '—'}
              </p>
            </div>
            <div className="px-2.5 py-2.5">
              <p className="field-label">
                Side <span className="normal-case">C<sub>S</sub></span>
              </p>
              <p className="telemetry-num mt-1 text-[20px] font-medium text-[var(--text-primary)]">
                {csVal}
              </p>
              <p className="telemetry-num text-[9px] text-[var(--text-muted)]">
                L/D {ldVal}
              </p>
            </div>
          </div>

          {/* 3-Axis Aerodynamic Moment Coefficients */}
          <div className="grid grid-cols-3 divide-x divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
            <div className="px-2.5 py-2">
              <p className="field-label">
                <span className="normal-case">C<sub>M,pitch</sub></span>
              </p>
              <p className="telemetry-num mt-0.5 text-xs text-[var(--text-primary)]">
                {snapshot && settled ? fmtSigned(snapshot.cmPitch, 3) : '—'}
              </p>
            </div>
            <div className="px-2.5 py-2">
              <p className="field-label">
                <span className="normal-case">C<sub>M,yaw</sub></span>
              </p>
              <p className="telemetry-num mt-0.5 text-xs text-[var(--text-primary)]">
                {snapshot && settled ? fmtSigned(snapshot.cmYaw, 3) : '—'}
              </p>
            </div>
            <div className="px-2.5 py-2">
              <p className="field-label">
                <span className="normal-case">C<sub>M,roll</sub></span>
              </p>
              <p className="telemetry-num mt-0.5 text-xs text-[var(--text-primary)]">
                {snapshot && settled ? fmtSigned(snapshot.cmRoll, 3) : '—'}
              </p>
            </div>
          </div>
        </div>

        {/* Reference Areas, Blockage, & Mesh Metrics */}
        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 px-3.5 py-2.5 font-mono text-[10px]">
          <div className="flex justify-between">
            <span className="text-[var(--text-secondary)]">
              A<sub>front</sub>
            </span>
            <span className="telemetry-num text-[var(--text-primary)]">
              {snapshot ? `${Math.round(snapshot.metrics.frontalAreaPx)} c²` : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--text-secondary)]">
              A<sub>plan</sub>
            </span>
            <span className="telemetry-num text-[var(--text-primary)]">
              {snapshot ? `${Math.round(snapshot.metrics.planformAreaPx)} c²` : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--text-secondary)]">Blockage</span>
            <span
              className={`telemetry-num ${
                blockagePct > 10 ? 'font-medium text-[var(--status-warn)]' : 'text-[var(--text-primary)]'
              }`}
            >
              {blockagePct.toFixed(1)}%
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--text-secondary)]">Model Re</span>
            <span className="telemetry-num text-[var(--text-primary)]">
              {snapshot ? Math.round(snapshot.reynolds) : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--text-secondary)]">
              L<sub>ref</sub>
            </span>
            <span className="telemetry-num text-[var(--text-primary)]">
              {snapshot ? `${snapshot.metrics.charLengthPx.toFixed(1)} c` : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--text-secondary)]">Strouhal</span>
            <span className="telemetry-num text-[var(--accent-cobalt-hi)]">
              {snapshot?.strouhal !== null && snapshot?.strouhal !== undefined
                ? snapshot.strouhal.toFixed(3)
                : settled
                  ? 'steady'
                  : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--text-secondary)]">Solid Voxels</span>
            <span className="telemetry-num text-[var(--text-primary)]">
              {snapshot ? snapshot.metrics.solidVoxelCount.toLocaleString('en-US') : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--text-secondary)]">Voxelize</span>
            <span className="telemetry-num text-[var(--text-primary)]">
              {snapshot ? `${snapshot.metrics.voxelizeMs.toFixed(0)} ms` : '—'}
            </span>
          </div>
        </div>

        {/* 3D A/B Baseline Comparison */}
        <div className="space-y-2 px-3.5 py-2.5">
          <div className="flex items-center justify-between">
            <span className="field-label">3D A/B Baseline Compare</span>
            {baseline ? (
              <button
                type="button"
                onClick={onClearBaseline}
                className="font-mono text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Clear
              </button>
            ) : null}
          </div>

          <button
            type="button"
            disabled={!settled}
            onClick={onPinBaseline}
            className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] py-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {baseline ? `Update Baseline A (${baseline.label})` : 'Pin Baseline A'}
          </button>

          {baseline ? (
            <div className="telemetry-num space-y-1 rounded-lg border border-[#3B82F6]/30 bg-[var(--accent-cobalt-tint)] p-2 text-[10px]">
              <p className="truncate text-[var(--text-secondary)]" title={baseline.label}>
                A: C<sub>D</sub> {baseline.cd.toFixed(2)} · C<sub>L</sub> {fmtSigned(baseline.cl)} ·{' '}
                {baseline.blockagePct.toFixed(1)}%
              </p>
              {snapshot && settled ? (
                <>
                  <div className="flex justify-between">
                    <span className="text-[var(--text-secondary)]">
                      ΔC<sub>D</sub> vs A
                    </span>
                    <span
                      className={
                        snapshot.settledCd <= baseline.cd
                          ? 'text-[var(--status-settled)]'
                          : 'text-[var(--status-danger)]'
                      }
                    >
                      {fmtSigned(snapshot.settledCd - baseline.cd)} (
                      {(((snapshot.settledCd - baseline.cd) / Math.max(Math.abs(baseline.cd), 0.01)) * 100).toFixed(1)}%)
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--text-secondary)]">
                      ΔC<sub>L</sub> vs A
                    </span>
                    <span className="text-[var(--text-primary)]">
                      {fmtSigned(snapshot.settledCl - baseline.cl)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--text-secondary)]">Δ(L/D)</span>
                    <span className="text-[var(--accent-cobalt-hi)]">
                      {Math.abs(snapshot.settledCd) > 0.01
                        ? fmtSigned(snapshot.settledCl / snapshot.settledCd - baseline.ld)
                        : '—'}
                    </span>
                  </div>
                </>
              ) : (
                <p className="font-sans text-[10px] text-[var(--text-secondary)]">
                  Settling prototype B…
                </p>
              )}
            </div>
          ) : (
            <p className="text-[10px] leading-4 text-[var(--text-muted)]">
              Settle CAD A → Pin Baseline → swap CAD/Ahmed slant/AoA B to quantify ΔC<sub>D</sub> &amp; ΔC<sub>L</sub>.
            </p>
          )}

          <button
            type="button"
            onClick={onExportReport}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] py-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
          >
            <Icon name="download" className="h-3.5 w-3.5 text-[var(--accent-cobalt-hi)]" />
            Export 3D Report (JSON + PNG)
          </button>
        </div>
      </div>

      {/* Honest 3D Physics Scope Footer */}
      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 font-mono text-[10px]">
        <p className="text-[var(--text-secondary)]">Coarse-Grid 3D LBM · WebGPU Local</p>
        <p className="telemetry-num mt-0.5 text-[9px] text-[var(--text-muted)]">
          {snapshot ? `${snapshot.grid.nx}×${snapshot.grid.ny}×${snapshot.grid.nz} (${((snapshot.grid.nx * snapshot.grid.ny * snapshot.grid.nz) / 1e6).toFixed(2)}M cells) · Re ${Math.round(snapshot.reynolds)} · ${blockagePct.toFixed(1)}% block` : 'Initializing WebGPU compute device…'}
        </p>
      </div>
    </aside>
  );
}
