import { PHYSICS, type FlowProbe, type ViewMode } from '../types/simulation';
import { Icon } from './Icons';

export function FlowOverlay({
  viewMode,
  probe,
  snapFrozen,
  pinReady,
  baselinePinned,
  onToggleSnap,
  onPinBaseline,
  onFlush,
}: {
  readonly viewMode: ViewMode;
  readonly probe: FlowProbe | null;
  readonly snapFrozen: boolean;
  readonly pinReady: boolean;
  readonly baselinePinned: boolean;
  readonly onToggleSnap: () => void;
  readonly onPinBaseline: () => void;
  readonly onFlush: () => void;
}) {
  const isVelocity = viewMode === 'velocity-wake';
  const isPressure = viewMode === 'pressure-cp';
  const maxSpeedRatio = (PHYSICS.speedLimit / PHYSICS.inletSpeed).toFixed(2);

  return (
    <div className="mt-2 flex w-full shrink-0 flex-wrap items-center justify-between gap-2">
      {/* Compact horizontal colorbar scale (matched to WebGL2/WebGPU shaders) */}
      <div className="hidden items-center gap-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 sm:flex">
        <span className="font-mono text-[10px] font-medium text-[var(--text-secondary)]">
          {isVelocity ? (
            <>u / u<sub>0</sub></>
          ) : isPressure ? (
            <>c<sub>p</sub></>
          ) : (
            <>ω<sub>z</sub></>
          )}
        </span>
        <span className="telemetry-num text-[10px] text-[var(--text-secondary)]">
          {isVelocity ? '0.0' : isPressure ? '−1.5' : '−ω'}
        </span>
        <div
          className="h-1.5 w-24 rounded-full"
          style={{
            background: isVelocity
              ? 'linear-gradient(to right, #03070D 0%, #0F3D5C 52%, #8CDBFA 100%)'
              : isPressure
                ? 'linear-gradient(to right, #2EB8FA 0%, #0A1A2E 50%, #FA6B38 100%)'
                : 'linear-gradient(to right, #2EC9FF 0%, #16202C 50%, #FF9E38 100%)',
          }}
        />
        <span className="telemetry-num text-[10px] text-[var(--text-secondary)]">
          {isVelocity ? maxSpeedRatio : isPressure ? '+1.0' : '+ω'}
        </span>
        {isVelocity ? (
          <>
            <span aria-hidden="true" className="h-3 w-px bg-[var(--border-subtle)]" />
            <span className="flex items-center gap-1.5 font-mono text-[10px] text-[var(--text-secondary)]">
              <span className="h-2 w-2 rounded-full bg-[#D12E61]" />
              u<sub>x</sub> &lt; 0 wake
            </span>
          </>
        ) : null}
      </div>

      {/* Live Tunnel Point Probe Readout */}
      <div className="hidden items-center gap-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 font-mono text-[10px] text-[var(--text-secondary)] md:flex">
        {probe ? (
          probe.solid ? (
            <span className="telemetry-num">
              Probe ({probe.x}, {probe.y}) ·{' '}
              <span className="text-[var(--accent-cobalt-hi)]">SOLID BOUNDARY</span>
            </span>
          ) : (
            <>
              <span className="telemetry-num">
                ({probe.x},{probe.y})
              </span>
              <span className="telemetry-num">
                |u|/u<sub>0</sub>{' '}
                <strong className="font-medium text-[var(--text-primary)]">
                  {probe.speedRatio.toFixed(2)}
                </strong>
              </span>
              <span className="telemetry-num hidden xl:inline">
                u ({probe.uxRatio.toFixed(2)},{probe.uyRatio >= 0 ? '+' : ''}
                {probe.uyRatio.toFixed(2)})
              </span>
              <span className="telemetry-num">
                c<sub>p</sub>{' '}
                <strong
                  className={`font-medium ${
                    probe.cp >= 0
                      ? 'text-[var(--status-warn)]'
                      : 'text-[var(--accent-cobalt-hi)]'
                  }`}
                >
                  {probe.cp >= 0 ? '+' : '−'}
                  {Math.abs(probe.cp).toFixed(2)}
                </strong>
              </span>
              <span className="telemetry-num">
                ω<sub>z</sub>{' '}
                <strong className="font-medium text-[var(--text-primary)]">
                  {probe.vorticity >= 0 ? '+' : '−'}
                  {Math.abs(probe.vorticity).toFixed(3)}
                </strong>
              </span>
            </>
          )
        ) : (
          <span>
            Hover tunnel to probe |u|/u<sub>0</sub> · c<sub>p</sub> · ω<sub>z</sub>
          </span>
        )}
      </div>

      {/* Mobile-only compact 3-action strip */}
      <div className="mx-auto flex items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 sm:hidden">
        <button
          type="button"
          onClick={onToggleSnap}
          className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-medium transition-colors ${
            snapFrozen
              ? 'bg-[var(--accent-cobalt)] text-white'
              : 'text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]'
          }`}
        >
          <Icon name="snowflake" className="h-3.5 w-3.5" />
          {snapFrozen ? 'Live' : 'Freeze'}
        </button>
        <button
          type="button"
          onClick={onPinBaseline}
          disabled={!pinReady}
          className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-medium transition-colors ${
            baselinePinned
              ? 'bg-[var(--status-settled)] text-[var(--bg-viewport)]'
              : pinReady
                ? 'text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]'
                : 'cursor-not-allowed text-[var(--text-muted)] opacity-55'
          }`}
        >
          <Icon name="pin" className="h-3.5 w-3.5" />
          Pin A
        </button>
        <button
          type="button"
          onClick={onFlush}
          aria-label="Flush flow"
          className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          <Icon name="refresh" className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
