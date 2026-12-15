import type {
  BaselineA,
  LiveForcePoint,
  RegimeState,
  SpectralBin,
  SurfaceCpPoint,
  SurfaceFeaturePoint,
  SweepPoint,
  WakeRakeProfile,
} from '../types/simulation';

export type AnalysisTab = 'trace' | 'fft' | 'surface-cp' | 'wake' | 'polar';

function buildPath(
  points: readonly LiveForcePoint[],
  accessor: (pt: LiveForcePoint) => number,
  width: number,
  height: number,
  minY: number,
  maxY: number,
): string {
  if (points.length < 2) return '';
  const spanY = Math.max(maxY - minY, 1e-4);
  const padY = 4;
  const usableH = height - padY * 2;
  return points
    .map((pt, index) => {
      const x = (index / (points.length - 1)) * width;
      const norm = (accessor(pt) - minY) / spanY;
      const y = padY + (1 - Math.max(0, Math.min(1, norm))) * usableH;
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

function buildSurfacePath(
  points: readonly SurfaceCpPoint[],
  accessor: (pt: SurfaceCpPoint) => number | null,
  width: number,
  height: number,
  minCp: number,
  maxCp: number,
): string {
  const span = Math.max(maxCp - minCp, 1e-4);
  const padY = 4;
  const usableH = height - padY * 2;
  let path = '';
  let started = false;
  for (const pt of points) {
    const val = accessor(pt);
    if (val === null || !Number.isFinite(val)) {
      started = false;
      continue;
    }
    const x = pt.xNorm * width;
    const norm = (val - minCp) / span;
    // Invert y-axis like standard aero Cp plots (negative suction peak at top).
    const y = padY + Math.max(0, Math.min(1, norm)) * usableH;
    path += `${started ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)} `;
    started = true;
  }
  return path.trim();
}

export function ForceTraceChart({
  tab,
  onTabChange,
  series,
  spectrum,
  surfaceCp,
  surfaceFeatures,
  wakeRake,
  sweepPoints,
  sweepKind,
  baseline,
  settled,
  regimeState,
  settledCd,
  instCd,
  settledCl,
  instCl,
  clRms,
  strouhal,
  onExportCsv,
  onExportSweepCsv,
}: {
  readonly tab: AnalysisTab;
  readonly onTabChange: (next: AnalysisTab) => void;
  readonly series: readonly LiveForcePoint[];
  readonly spectrum: readonly SpectralBin[];
  readonly surfaceCp: readonly SurfaceCpPoint[];
  readonly surfaceFeatures: readonly SurfaceFeaturePoint[];
  readonly wakeRake: WakeRakeProfile | null;
  readonly sweepPoints: readonly SweepPoint[];
  readonly sweepKind: 'airfoil-polar' | 're-sweep' | null;
  readonly baseline: BaselineA | null;
  readonly settled: boolean;
  readonly regimeState: RegimeState;
  readonly settledCd: number;
  readonly instCd: number | null;
  readonly settledCl: number;
  readonly instCl: number | null;
  readonly clRms: number;
  readonly strouhal: number | null;
  readonly onExportCsv: () => void;
  readonly onExportSweepCsv: () => void;
}) {
  const width = 640;
  const height = 64;

  let minY = -1.0;
  let maxY = 2.5;
  if (series.length > 0) {
    const postRamp = series.length > 24 ? series.filter((pt) => pt.convectiveTime >= 1.5) : series;
    const scalePoints = postRamp.length >= 8 ? postRamp : series;
    let lo = baseline ? baseline.metrics.cd : 0;
    let hi = baseline ? baseline.metrics.cd : 0;
    for (const pt of scalePoints) {
      if (pt.cd < lo) lo = pt.cd;
      if (pt.cl < lo) lo = pt.cl;
      if (pt.cd > hi) hi = pt.cd;
      if (pt.cl > hi) hi = pt.cl;
    }
    const pad = Math.max(0.25, (hi - lo) * 0.15);
    minY = Math.min(-0.5, lo - pad);
    maxY = Math.max(1.2, hi + pad);
  }

  const cdPath = buildPath(series, (p) => p.cd, width, height, minY, maxY);
  const clPath = buildPath(series, (p) => p.cl, width, height, minY, maxY);
  const zeroNorm = (0 - minY) / Math.max(maxY - minY, 1e-4);
  const zeroY = 4 + (1 - Math.max(0, Math.min(1, zeroNorm))) * (height - 8);
  const baseNorm = baseline ? (baseline.metrics.cd - minY) / Math.max(maxY - minY, 1e-4) : null;
  const baseY =
    baseNorm !== null ? 4 + (1 - Math.max(0, Math.min(1, baseNorm))) * (height - 8) : null;

  // Surface c_p range
  let minCp = -1.5;
  let maxCp = 1.2;
  for (const pt of surfaceCp) {
    if (pt.cpUpper !== null) {
      if (pt.cpUpper < minCp) minCp = pt.cpUpper;
      if (pt.cpUpper > maxCp) maxCp = pt.cpUpper;
    }
    if (pt.cpLower !== null) {
      if (pt.cpLower < minCp) minCp = pt.cpLower;
      if (pt.cpLower > maxCp) maxCp = pt.cpLower;
    }
  }
  const cpUpperPath = buildSurfacePath(surfaceCp, (p) => p.cpUpper, width, height, minCp, maxCp);
  const cpLowerPath = buildSurfacePath(surfaceCp, (p) => p.cpLower, width, height, minCp, maxCp);
  const cpZeroY = 4 + ((0 - minCp) / Math.max(maxCp - minCp, 1e-4)) * (height - 8);

  const fmtSigned = (value: number) =>
    `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(2)}`;
  const ldRatio =
    settled && Math.abs(settledCd) > 0.02 ? (settledCl / settledCd).toFixed(2) : '—';
  const cdLegend = settled ? settledCd.toFixed(2) : '—';
  const instCdLegend = instCd !== null ? instCd.toFixed(2) : '—';
  const clLegend = settled ? fmtSigned(settledCl) : '—';
  const instClLegend = instCl !== null ? fmtSigned(instCl) : '—';
  const stLegend =
    strouhal !== null ? strouhal.toFixed(3) : regimeState === 'steady' ? 'steady' : '—';
  const fftN = series.length >= 256 ? 256 : series.length >= 128 ? 128 : series.length >= 64 ? 64 : 32;

  return (
    <div className="hidden w-full shrink-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2 md:block">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[10px]">
        <div className="flex min-w-0 items-center gap-2 font-mono">
          <div className="inline-flex shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
            <button
              type="button"
              onClick={() => onTabChange('trace')}
              className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                tab === 'trace'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Trace
            </button>
            <button
              type="button"
              onClick={() => onTabChange('fft')}
              className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                tab === 'fft'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              FFT PSD
            </button>
            <button
              type="button"
              onClick={() => onTabChange('surface-cp')}
              className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                tab === 'surface-cp'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Surface c<sub>p</sub>
            </button>
            <button
              type="button"
              onClick={() => onTabChange('wake')}
              className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                tab === 'wake'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Wake
            </button>
            <button
              type="button"
              onClick={() => onTabChange('polar')}
              className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                tab === 'polar'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Polar
            </button>
          </div>

          {tab === 'trace' ? (
            <>
              <span
                className="telemetry-num flex items-center gap-1 whitespace-nowrap text-[var(--accent-cobalt-hi)]"
                title="c_d = F_x / (q · H), q = 0.5 · rho · u_0^2"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-cobalt-hi)]" />
                c<sub>d</sub> {cdLegend}{' '}
                <span className="text-[var(--text-secondary)]">(inst {instCdLegend})</span>
              </span>
              <span
                className="telemetry-num flex items-center gap-1 whitespace-nowrap text-[var(--status-settled)]"
                title="c_l = F_y / (q · L), q = 0.5 · rho · u_0^2"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-settled)]" />
                c<sub>l</sub> {clLegend}{' '}
                <span className="text-[var(--text-secondary)]">
                  (rms {settled ? clRms.toFixed(3) : '—'} · inst {instClLegend})
                </span>
              </span>
            </>
          ) : tab === 'fft' ? (
            <span className="telemetry-num text-[var(--text-secondary)]">
              Hann FFT (N={fftN}) · Peak St{' '}
              <strong className="text-[var(--accent-cobalt-hi)]">{stLegend}</strong>
            </span>
          ) : tab === 'surface-cp' ? (
            <>
              <span className="flex items-center gap-1 text-[var(--accent-cobalt-hi)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-cobalt-hi)]" />
                Upper
              </span>
              <span className="flex items-center gap-1 text-[var(--status-warn)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warn)]" />
                Lower (−c<sub>p</sub> up)
              </span>
              {surfaceFeatures.length > 0 ? (
                <span className="telemetry-num text-[var(--text-secondary)]">
                  · {surfaceFeatures.filter((f) => f.kind === 'separation').length} sep pts
                </span>
              ) : null}
            </>
          ) : tab === 'wake' ? (
            <span className="telemetry-num text-[var(--text-secondary)]">
              {wakeRake ? (
                <>
                  x = {wakeRake.xCell} ·{' '}
                  <strong className="text-[var(--accent-cobalt-hi)]">
                    c<sub>d,wake</sub> {wakeRake.cdWake.toFixed(2)}
                  </strong>{' '}
                  vs MEM {cdLegend}
                </>
              ) : (
                <>
                  Enable Wake Rake in Left Panel to sample u<sub>x</sub>(y)/u<sub>0</sub>
                </>
              )}
            </span>
          ) : (
            <span className="telemetry-num text-[var(--text-secondary)]">
              {sweepKind === 're-sweep' ? (
                <>Re Sweep ({sweepPoints.length} pts) · St vs Roshko</>
              ) : (
                <>Polar Sweep ({sweepPoints.length} pts) · c<sub>l</sub> vs α</>
              )}
            </span>
          )}
        </div>

        <div className="telemetry-num flex shrink-0 items-center gap-2.5 whitespace-nowrap text-[var(--text-secondary)]">
          <span>
            L/D <strong className="font-medium text-[var(--text-primary)]">{ldRatio}</strong>
          </span>
          <span>
            St <strong className="font-medium text-[var(--text-primary)]">{stLegend}</strong>
          </span>
          <span>
            n <strong className="font-medium text-[var(--text-primary)]">{series.length}</strong>
          </span>
          <button
            type="button"
            onClick={tab === 'polar' ? onExportSweepCsv : onExportCsv}
            disabled={tab === 'polar' ? sweepPoints.length === 0 : series.length === 0}
            className="whitespace-nowrap rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 font-sans text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {tab === 'polar' ? 'Sweep CSV' : 'Export CSV'}
          </button>
        </div>
      </div>

      <div className="relative mt-1.5 h-14 w-full overflow-hidden rounded border border-[var(--border-subtle)] bg-[var(--bg-viewport)]">
        {tab === 'trace' ? (
          <>
            <svg
              viewBox={`0 0 ${width} ${height}`}
              preserveAspectRatio="none"
              className="h-full w-full"
              aria-label="Live drag and lift force trace"
            >
              <line x1={0} y1={height * 0.5} x2={width} y2={height * 0.5} stroke="#111A2B" strokeWidth={1} />
              <line x1={0} y1={zeroY} x2={width} y2={zeroY} stroke="#1B2538" strokeWidth={1} />
              {baseY !== null ? (
                <line
                  x1={0}
                  y1={baseY}
                  x2={width}
                  y2={baseY}
                  stroke="#F59E0B"
                  strokeWidth={1}
                  strokeDasharray="4 4"
                  opacity={0.75}
                />
              ) : null}
              {clPath ? <path d={clPath} fill="none" stroke="#10B981" strokeWidth={1.6} opacity={0.92} /> : null}
              {cdPath ? <path d={cdPath} fill="none" stroke="#3B82F6" strokeWidth={1.8} /> : null}
            </svg>
            <div className="telemetry-num pointer-events-none absolute inset-y-0.5 right-1.5 flex flex-col justify-between text-right text-[8.5px] leading-none text-[var(--text-muted)]">
              <span>{maxY.toFixed(1)}</span>
              <span>{minY.toFixed(1)}</span>
            </div>
          </>
        ) : tab === 'fft' ? (
          spectrum.length > 0 ? (
            <>
              <svg
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
                className="h-full w-full"
                aria-label="Strouhal power spectral density"
              >
                <line x1={0} y1={height * 0.5} x2={width} y2={height * 0.5} stroke="#111A2B" strokeWidth={1} />
                {spectrum.map((bin, idx) => {
                  const x = (bin.st / 0.85) * width;
                  const barW = Math.max(2, width / Math.max(spectrum.length * 1.4, 24));
                  const h = Math.max(1.5, bin.power * (height - 8));
                  const isPeak = bin.power > 0.95;
                  return (
                    <rect
                      key={idx}
                      x={x}
                      y={height - 4 - h}
                      width={barW}
                      height={h}
                      fill={isPeak ? '#10B981' : '#3B82F6'}
                      opacity={isPeak ? 1 : 0.7}
                    />
                  );
                })}
              </svg>
              <span className="telemetry-num pointer-events-none absolute bottom-0.5 right-1.5 text-[8.5px] leading-none text-[var(--text-muted)]">
                St 0 → 0.85
              </span>
            </>
          ) : (
            <div className="flex h-full items-center justify-center font-mono text-[10px] text-[var(--text-muted)]">
              Accumulating ≥ 32 samples for Hann FFT…
            </div>
          )
        ) : tab === 'surface-cp' ? (
          surfaceCp.length >= 2 ? (
            <>
              <svg
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
                className="h-full w-full"
                aria-label="Chordwise upper and lower surface pressure coefficient"
              >
                <line x1={0} y1={cpZeroY} x2={width} y2={cpZeroY} stroke="#1B2538" strokeWidth={1} />
                {cpLowerPath ? <path d={cpLowerPath} fill="none" stroke="#F59E0B" strokeWidth={1.6} /> : null}
                {cpUpperPath ? <path d={cpUpperPath} fill="none" stroke="#3B82F6" strokeWidth={1.8} /> : null}
                {surfaceFeatures.map((feat, idx) => {
                  const fx = feat.xNorm * width;
                  const fy = 4 + Math.max(0, Math.min(1, (feat.cp - minCp) / Math.max(maxCp - minCp, 1e-4))) * (height - 8);
                  return (
                    <circle
                      key={idx}
                      cx={fx}
                      cy={fy}
                      r={3.2}
                      fill={feat.kind === 'stagnation' ? '#F59E0B' : '#EF4444'}
                      stroke="#05070B"
                      strokeWidth={1}
                    />
                  );
                })}
              </svg>
              <div className="telemetry-num pointer-events-none absolute inset-y-0.5 right-1.5 flex flex-col justify-between text-right text-[8.5px] leading-none text-[var(--text-muted)]">
                <span>{minCp.toFixed(1)}</span>
                <span>+{maxCp.toFixed(1)}</span>
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center font-mono text-[10px] text-[var(--text-muted)]">
              Sampling section boundary surface c<sub>p</sub>(x/c)…
            </div>
          )
        ) : tab === 'wake' ? (
          wakeRake && wakeRake.samples.length >= 2 ? (
            <>
              <svg
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
                className="h-full w-full"
                aria-label="Downstream wake velocity deficit profile u_x/u_0"
              >
                <line
                  x1={0}
                  y1={4 + (1 - 1 / 1.3) * (height - 8)}
                  x2={width}
                  y2={4 + (1 - 1 / 1.3) * (height - 8)}
                  stroke="#26344D"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
                <path
                  d={wakeRake.samples
                    .map((s, idx) => {
                      const x = s.yNorm * width;
                      const norm = Math.max(0, Math.min(1, s.uxRatio / 1.3));
                      const y = 4 + (1 - norm) * (height - 8);
                      return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
                    })
                    .join(' ')}
                  fill="none"
                  stroke="#3B82F6"
                  strokeWidth={1.8}
                />
              </svg>
              <div className="telemetry-num pointer-events-none absolute inset-y-0.5 right-1.5 flex flex-col justify-between text-right text-[8.5px] leading-none text-[var(--text-muted)]">
                <span>1.3 u₀</span>
                <span>0.0</span>
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center font-mono text-[10px] text-[var(--text-muted)]">
              Turn on Wake Rake in Left Panel to inspect downstream velocity deficit u<sub>x</sub>(y)/u<sub>0</sub>…
            </div>
          )
        ) : sweepPoints.length > 0 ? (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            className="h-full w-full"
            aria-label="Automated Polar or Reynolds sweep curve"
          >
            <line x1={0} y1={height * 0.5} x2={width} y2={height * 0.5} stroke="#111A2B" strokeWidth={1} />
            {sweepKind === 're-sweep' ? (
              <>
                <path
                  d={sweepPoints
                    .filter((pt) => pt.roshkoSt !== null)
                    .map((pt, idx) => {
                      const x = 16 + ((pt.reynolds - 20) / 160) * (width - 32);
                      const y = height - 6 - ((pt.roshkoSt ?? 0) / 0.3) * (height - 12);
                      return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
                    })
                    .join(' ')}
                  fill="none"
                  stroke="#94A3B8"
                  strokeDasharray="4 3"
                  strokeWidth={1.4}
                />
                {sweepPoints.map((pt, idx) => {
                  const x = 16 + ((pt.reynolds - 20) / 160) * (width - 32);
                  const val = pt.st ?? 0;
                  const y = height - 6 - (Math.min(0.3, val) / 0.3) * (height - 12);
                  return <circle key={idx} cx={x} cy={y} r={3.5} fill={pt.st ? '#3B82F6' : '#F59E0B'} />;
                })}
              </>
            ) : (
              <>
                <path
                  d={sweepPoints
                    .map((pt, idx) => {
                      const x = 16 + ((pt.param + 6) / 24) * (width - 32);
                      const y = height - 6 - (Math.max(-0.5, Math.min(2.0, pt.cl)) + 0.5) / 2.5 * (height - 12);
                      return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
                    })
                    .join(' ')}
                  fill="none"
                  stroke="#10B981"
                  strokeWidth={1.8}
                />
                {sweepPoints.map((pt, idx) => {
                  const x = 16 + ((pt.param + 6) / 24) * (width - 32);
                  const y = height - 6 - (Math.max(-0.5, Math.min(2.0, pt.cl)) + 0.5) / 2.5 * (height - 12);
                  return <circle key={idx} cx={x} cy={y} r={3.2} fill="#10B981" />;
                })}
              </>
            )}
          </svg>
        ) : (
          <div className="flex h-full items-center justify-center font-mono text-[10px] text-[var(--text-muted)]">
            Launch Airfoil Polar or Cylinder Re Sweep from Left Panel to plot curve…
          </div>
        )}
      </div>
    </div>
  );
}
