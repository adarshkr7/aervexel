import { useState } from 'react';
import type { Engine3DSnapshot, SweepPoint3D } from '../types/simulation3d';

type Tab3D = 'trace' | 'fft' | 'polar';

export function Chart3D({
  snapshot,
  sweepPoints,
  sweepAxis,
  onExportCsv,
  onExportSweepCsv,
}: {
  readonly snapshot: Engine3DSnapshot | null;
  readonly sweepPoints: readonly SweepPoint3D[];
  readonly sweepAxis: 'pitch' | 'yaw' | null;
  readonly onExportCsv: () => void;
  readonly onExportSweepCsv: () => void;
}) {
  const [tab, setTab] = useState<Tab3D>('trace');
  const series = snapshot?.forceSeries ?? [];
  const spectrum = snapshot?.spectral.bins ?? [];
  const settled = Boolean(snapshot?.settled);

  const w = 640;
  const h = 58;

  const cdLegend = snapshot && settled ? snapshot.settledCd.toFixed(2) : '—';
  const clLegend = snapshot && settled ? snapshot.settledCl.toFixed(2) : '—';
  const csLegend = snapshot && settled ? snapshot.settledCs.toFixed(2) : '—';
  const ldLegend =
    snapshot && settled && Math.abs(snapshot.settledCd) > 0.01
      ? (snapshot.settledCl / snapshot.settledCd).toFixed(2)
      : '—';

  const makePath = (vals: number[], yMin: number, yMax: number) => {
    if (vals.length < 2) return '';
    const spanY = Math.max(yMax - yMin, 1e-4);
    return vals
      .map((v, i) => {
        const x = (i / (vals.length - 1)) * w;
        const y = h - 4 - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / spanY) * (h - 8);
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  let minV = -0.5;
  let maxV = 1.6;
  if (series.length > 0) {
    minV = Infinity;
    maxV = -Infinity;
    for (const pt of series) {
      minV = Math.min(minV, pt.cd, pt.cl, pt.cs);
      maxV = Math.max(maxV, pt.cd, pt.cl, pt.cs);
    }
    const pad = Math.max(0.2, (maxV - minV) * 0.15);
    minV -= pad;
    maxV += pad;
  }

  // Polar: x is the swept angle, y spans both coefficients so the two curves
  // stay comparable. Ranges are derived from the data instead of hardcoded.
  const polar = (() => {
    if (sweepPoints.length === 0) return null;
    const ordered = [...sweepPoints].sort((a, b) => a.angleDeg - b.angleDeg);
    let aMin = ordered[0].angleDeg;
    let aMax = ordered[ordered.length - 1].angleDeg;
    if (aMax - aMin < 1) {
      aMin -= 0.5;
      aMax += 0.5;
    }
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const pt of ordered) {
      vMin = Math.min(vMin, pt.cl, pt.cd);
      vMax = Math.max(vMax, pt.cl, pt.cd);
    }
    const pad = Math.max(0.1, (vMax - vMin) * 0.12);
    vMin -= pad;
    vMax += pad;
    const xFor = (angle: number) => ((angle - aMin) / (aMax - aMin)) * w;
    const yFor = (value: number) =>
      h - 4 - ((Math.max(vMin, Math.min(vMax, value)) - vMin) / Math.max(vMax - vMin, 1e-4)) * (h - 8);
    const path = (pick: (pt: SweepPoint3D) => number) =>
      ordered
        .map((pt, i) => `${i === 0 ? 'M' : 'L'}${xFor(pt.angleDeg).toFixed(1)},${yFor(pick(pt)).toFixed(1)}`)
        .join(' ');
    return { pathCl: path((pt) => pt.cl), pathCd: path((pt) => pt.cd), aMin, aMax, vMin, vMax };
  })();

  const zeroNorm = (0 - minV) / Math.max(maxV - minV, 1e-4);
  const zeroY = h - 4 - Math.max(0, Math.min(1, zeroNorm)) * (h - 8);

  return (
    <div className="liquid-glass mt-2 w-full rounded-2xl px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[10px]">
        <div className="flex min-w-0 items-center gap-2 font-mono">
          <div className="inline-flex shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
            {([
              { id: 'trace', label: '3D Forces' },
              { id: 'fft', label: 'FFT PSD' },
              { id: 'polar', label: '3D Polar' },
            ] as const).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`whitespace-nowrap rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  tab === item.id
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {tab === 'trace' ? (
            <>
              <span className="telemetry-num flex items-center gap-1 whitespace-nowrap text-[var(--accent-cobalt-hi)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-cobalt-hi)]" />
                C<sub>D</sub> {cdLegend}
              </span>
              <span className="telemetry-num flex items-center gap-1 whitespace-nowrap text-[var(--status-settled)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-settled)]" />
                C<sub>L</sub> {clLegend}
              </span>
              <span className="telemetry-num flex items-center gap-1 whitespace-nowrap text-[var(--status-warn)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warn)]" />
                C<sub>S</sub> {csLegend}
              </span>
            </>
          ) : tab === 'fft' ? (
            <span className="telemetry-num text-[var(--text-secondary)]">
              Hann FFT · Peak St{' '}
              <strong className="text-[var(--accent-cobalt-hi)]">
                {snapshot?.strouhal !== null && snapshot?.strouhal !== undefined
                  ? snapshot.strouhal.toFixed(3)
                  : 'steady'}
              </strong>
            </span>
          ) : (
            <span className="telemetry-num text-[var(--text-secondary)]">
              {sweepAxis ? `${sweepAxis.toUpperCase()} Sweep` : '3D Polar'} ({sweepPoints.length} pts
              {polar ? ` · ${polar.aMin.toFixed(0)}…${polar.aMax.toFixed(0)}°` : ''})
            </span>
          )}
        </div>

        <div className="telemetry-num flex shrink-0 items-center gap-2.5 whitespace-nowrap text-[var(--text-secondary)]">
          <span>
            L/D <strong className="font-medium text-[var(--text-primary)]">{ldLegend}</strong>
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

      <div className="relative mt-1.5 h-14 w-full overflow-hidden rounded-lg border border-white/75 bg-white/60 backdrop-blur-md">
        {tab === 'trace' ? (
          <>
            <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="h-full w-full">
              <line x1={0} y1={h * 0.5} x2={w} y2={h * 0.5} stroke="rgba(12, 34, 68, 0.1)" strokeWidth={1} />
              <line x1={0} y1={zeroY} x2={w} y2={zeroY} stroke="rgba(12, 34, 68, 0.2)" strokeWidth={1} />
              <path d={makePath(series.map((s) => s.cd), minV, maxV)} fill="none" stroke="#3B82F6" strokeWidth="1.6" />
              <path d={makePath(series.map((s) => s.cl), minV, maxV)} fill="none" stroke="#10B981" strokeWidth="1.4" />
              <path d={makePath(series.map((s) => s.cs), minV, maxV)} fill="none" stroke="#F59E0B" strokeWidth="1.2" opacity="0.88" />
            </svg>
            <div className="telemetry-num pointer-events-none absolute inset-y-0.5 right-1.5 flex flex-col justify-between text-right text-[8.5px] leading-none text-[var(--text-muted)]">
              <span>{maxV.toFixed(1)}</span>
              <span>{minV.toFixed(1)}</span>
            </div>
          </>
        ) : tab === 'fft' ? (
          spectrum.length > 1 ? (
            <>
              <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="h-full w-full">
                <line x1={0} y1={h * 0.5} x2={w} y2={h * 0.5} stroke="rgba(12, 34, 68, 0.12)" strokeWidth={1} />
                <path
                  d={makePath(spectrum.map((b) => Math.log10(Math.max(b.power, 1e-9))), -7, 0)}
                  fill="none"
                  stroke="#3B82F6"
                  strokeWidth="1.5"
                />
              </svg>
              <div className="telemetry-num pointer-events-none absolute inset-y-0.5 right-1.5 flex flex-col justify-between text-right text-[8.5px] leading-none text-[var(--text-muted)]">
                <span>0 dB</span>
                <span>−7</span>
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center font-mono text-[10px] text-[var(--text-muted)]">
              Accumulating 3D time series for Hann spectral transform…
            </div>
          )
        ) : polar ? (
          <>
            <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="h-full w-full">
              <line
                x1={0}
                y1={
                  h -
                  4 -
                  Math.max(0, Math.min(1, (0 - polar.vMin) / Math.max(polar.vMax - polar.vMin, 1e-4))) *
                    (h - 8)
                }
                x2={w}
                y2={
                  h -
                  4 -
                  Math.max(0, Math.min(1, (0 - polar.vMin) / Math.max(polar.vMax - polar.vMin, 1e-4))) *
                    (h - 8)
                }
                stroke="rgba(12, 34, 68, 0.16)"
                strokeWidth={1}
              />
              <path d={polar.pathCl} fill="none" stroke="#10B981" strokeWidth="1.7" />
              <path d={polar.pathCd} fill="none" stroke="#3B82F6" strokeWidth="1.4" />
            </svg>
            <div className="telemetry-num pointer-events-none absolute inset-y-0.5 right-1.5 flex flex-col justify-between text-right text-[8.5px] leading-none text-[var(--text-muted)]">
              <span>{polar.vMax.toFixed(1)}</span>
              <span>{polar.vMin.toFixed(1)}</span>
            </div>
          </>
        ) : (
          <div className="flex h-full items-center justify-center font-mono text-[10px] text-[var(--text-muted)]">
            Run Pitch (α) or Yaw (β) Sweep from Left Panel to trace 3D polar…
          </div>
        )}
      </div>
    </div>
  );
}
