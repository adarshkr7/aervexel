import type { GridPresetId, SolverBackendKind, ViewMode } from '../types/simulation';
import type { TunnelMode } from '../types/simulation3d';
import { Icon } from './Icons';
import { PhysicsScopePopover } from './PhysicsScopePopover';

export interface StatusInfo {
  readonly label: string;
  readonly toneClass: string;
  readonly dotClass: string;
}

export function TopBar({
  tunnelMode,
  onTunnelModeChange,
  viewMode,
  gridId,
  backendKind,
  gridVisible,
  particlesEnabled,
  status,
  fps,
  mcellsPerSec,
  paused,
  scopeOpen,
  leftOpen,
  rightOpen,
  onToggleLeft,
  onToggleRight,
  onViewChange,
  onGridChange,
  onToggleGrid,
  onToggleParticles,
  onTogglePause,
  onFlush,
  onToggleScope,
  copiedLink,
  onCopyLabLink,
}: {
  readonly viewMode: ViewMode;
  readonly tunnelMode: TunnelMode;
  readonly onTunnelModeChange: (next: TunnelMode) => void;
  readonly gridId: GridPresetId;
  readonly backendKind: SolverBackendKind;
  readonly gridVisible: boolean;
  readonly particlesEnabled: boolean;
  readonly status: StatusInfo;
  readonly fps: number | null;
  readonly mcellsPerSec: number | null;
  readonly paused: boolean;
  readonly scopeOpen: boolean;
  readonly leftOpen: boolean;
  readonly rightOpen: boolean;
  readonly copiedLink: boolean;
  readonly onToggleLeft: () => void;
  readonly onToggleRight: () => void;
  readonly onViewChange: (next: ViewMode) => void;
  readonly onGridChange: (next: GridPresetId) => void;
  readonly onToggleGrid: () => void;
  readonly onToggleParticles: () => void;
  readonly onTogglePause: () => void;
  readonly onFlush: () => void;
  readonly onToggleScope: (next: boolean) => void;
  readonly onCopyLabLink: () => void;
}) {
  const nextGridId: GridPresetId =
    gridId === 'fast'
      ? 'standard'
      : gridId === 'standard'
        ? 'fine'
        : gridId === 'fine' && backendKind === 'webgpu-compute'
          ? 'ultra'
          : 'fast';
  const gridBadge =
    gridId === 'ultra'
      ? '768×384'
      : gridId === 'fine'
        ? '512×256'
        : gridId === 'fast'
          ? '256×128'
          : '384×192';

  return (
    <header className="liquid-glass relative z-30 mx-2.5 mt-2.5 flex h-14 shrink-0 items-center justify-between gap-2 rounded-2xl px-3 sm:px-4 lg:px-0">
      {/* Left: Architectural Brand Lockup aligned to Left Rail */}
      <div
        className={`flex items-center gap-2 lg:h-full lg:shrink-0 lg:border-r lg:border-[var(--border-default)] lg:px-3.5 ${
          tunnelMode === '3d' ? 'lg:w-[288px]' : 'lg:w-[280px]'
        }`}
      >
        <a
          href="/"
          title="Aervexel home"
          className="group flex items-center gap-2 rounded-lg py-0.5 pr-1 transition-opacity hover:opacity-90"
        >
          <div className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white/85 shadow-sm">
            <img
              src="/logo.png"
              alt="Aervexel streamline mark"
              width={40}
              height={40}
              className="h-full w-full object-cover"
            />
          </div>
          <span className="font-display text-[17px] font-semibold tracking-[-0.025em] text-[var(--text-primary)] sm:text-[18px]">
            Aervexel
          </span>
        </a>

        <button
          type="button"
          onClick={onToggleLeft}
          aria-label="Toggle controls panel"
          aria-expanded={leftOpen}
          className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors lg:hidden ${
            leftOpen
              ? 'border-[#3B82F6]/50 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
              : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Icon name="sliders" className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Controls</span>
        </button>
      </div>

      {/* Mode Switch: 2D Section vs 3D CAD Tunnel */}
      <div
        role="group"
        aria-label="Simulation dimension"
        className="flex h-9 shrink-0 items-center gap-0.5 rounded-full border border-white/75 bg-white/45 p-1 shadow-[inset_0_1px_2px_rgba(10,32,72,0.06)] backdrop-blur-md"
      >
        <button
          type="button"
          onClick={() => onTunnelModeChange('2d')}
          aria-pressed={tunnelMode === '2d'}
          className={`flex h-7 items-center whitespace-nowrap rounded-full px-3 text-[12px] transition-all duration-150 ${
            tunnelMode === '2d'
              ? 'bg-white font-semibold text-[var(--text-primary)] shadow-[0_2px_8px_rgba(10,32,72,0.12)]'
              : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span className="min-[1360px]:hidden">2D</span>
          <span className="hidden min-[1360px]:inline">2D Section</span>
        </button>
        <button
          type="button"
          onClick={() => onTunnelModeChange('3d')}
          aria-pressed={tunnelMode === '3d'}
          className={`flex h-7 items-center whitespace-nowrap rounded-full px-2.5 text-[12px] transition-all duration-150 min-[1360px]:px-3 ${
            tunnelMode === '3d'
              ? 'bg-white font-semibold text-[var(--text-primary)] shadow-[0_2px_8px_rgba(10,32,72,0.12)]'
              : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span className="min-[1360px]:hidden">3D CAD</span>
          <span className="hidden min-[1360px]:inline">3D CAD Tunnel</span>
        </button>
      </div>

      {/* Center: Segmented View + Grid + Lattice (2D mode) or 3D Engine Descriptor */}
      {tunnelMode === '2d' ? (
        <nav
          aria-label="Tunnel view and resolution"
          className="hidden h-9 shrink-0 items-center gap-0.5 rounded-full border border-white/75 bg-white/45 p-1 shadow-[inset_0_1px_2px_rgba(10,32,72,0.06)] backdrop-blur-md md:flex"
        >
          <button
            type="button"
            onClick={() => onViewChange('smoke-vorticity')}
            title="Smoke + Vorticity view (1)"
            className={`flex h-7 items-center whitespace-nowrap rounded-full px-3 text-[12px] transition-all duration-150 ${
              viewMode === 'smoke-vorticity'
                ? 'bg-white font-semibold text-[var(--text-primary)] shadow-[0_2px_8px_rgba(10,32,72,0.12)]'
                : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span className="2xl:hidden">Smoke</span>
            <span className="hidden 2xl:inline">Smoke + Vorticity</span>
          </button>

          <button
            type="button"
            onClick={() => onViewChange('velocity-wake')}
            title="Velocity + Wake view (2)"
            className={`flex h-7 items-center whitespace-nowrap rounded-full px-3 text-[12px] transition-all duration-150 ${
              viewMode === 'velocity-wake'
                ? 'bg-white font-semibold text-[var(--text-primary)] shadow-[0_2px_8px_rgba(10,32,72,0.12)]'
                : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span className="2xl:hidden">Velocity</span>
            <span className="hidden 2xl:inline">Velocity + Wake</span>
          </button>

          <button
            type="button"
            onClick={() => onViewChange('pressure-cp')}
            title="Pressure coefficient c_p view (3)"
            className={`flex h-7 items-center whitespace-nowrap rounded-full px-2.5 text-[12px] transition-all duration-150 2xl:px-3 ${
              viewMode === 'pressure-cp'
                ? 'bg-white font-semibold text-[var(--text-primary)] shadow-[0_2px_8px_rgba(10,32,72,0.12)]'
                : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span className="min-[1400px]:hidden">
              c<sub>p</sub>
            </span>
            <span className="hidden min-[1400px]:inline">
              Pressure c<sub>p</sub>
            </span>
          </button>

          <span aria-hidden="true" className="mx-1 h-4 w-px bg-[var(--border-default)]" />

          <button
            type="button"
            onClick={() => onGridChange(nextGridId)}
            title={
              backendKind === 'webgpu-compute'
                ? 'Cycle grid (256×128 / 384×192 / 512×256 / 768×384)'
                : 'Cycle grid (256×128 / 384×192 / 512×256)'
            }
            className="telemetry-num flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-white/75"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                gridId === 'ultra'
                  ? 'bg-[var(--status-danger)]'
                  : gridId === 'fine'
                    ? 'bg-[var(--status-warn)]'
                    : gridId === 'standard'
                      ? 'bg-[var(--accent-cobalt)]'
                      : 'bg-[var(--status-settled)]'
              }`}
            />
            {gridBadge}
          </button>

          <button
            type="button"
            onClick={onToggleGrid}
            title="Toggle lattice overlay (G)"
            aria-label="Toggle lattice overlay"
            aria-pressed={gridVisible}
            className={`flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-medium transition-all duration-150 ${
              gridVisible
                ? 'bg-white text-[var(--accent-cobalt)] shadow-[0_2px_6px_rgba(10,32,72,0.1)]'
                : 'text-[var(--text-secondary)] hover:bg-white/60 hover:text-[var(--text-primary)]'
            }`}
          >
            <Icon name="grid" className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">Lattice</span>
          </button>

          <button
            type="button"
            onClick={onToggleParticles}
            title="Toggle 4,096 GPU Lagrangian tracer particles (T)"
            aria-label="Toggle Lagrangian tracer particles"
            aria-pressed={particlesEnabled}
            className={`flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-medium transition-all duration-150 ${
              particlesEnabled
                ? 'bg-white text-[var(--accent-cobalt)] shadow-[0_2px_6px_rgba(10,32,72,0.1)]'
                : 'text-[var(--text-secondary)] hover:bg-white/60 hover:text-[var(--text-primary)]'
            }`}
          >
            <Icon name="wave" className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">Tracers</span>
          </button>
        </nav>
      ) : (
        <div className="hidden h-9 items-center gap-2 rounded-full border border-white/75 bg-white/55 px-3.5 text-[12px] font-medium text-[var(--text-secondary)] shadow-sm backdrop-blur-md xl:flex">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-cobalt)]" />
          <span>WebGPU D3Q19 RR-LBM · A-A In-Place</span>
        </div>
      )}

      {/* Right: Status + Quick Controls + Docs + Mobile Results drawer */}
      <div className="flex shrink-0 items-center gap-1.5 lg:pr-3">
        <div className="hidden h-9 items-center gap-2 whitespace-nowrap rounded-full border border-white/75 bg-white/55 px-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] backdrop-blur-md sm:flex">
          <span
            className={`telemetry-num flex min-w-[116px] items-center gap-1.5 text-[12px] font-medium ${status.toneClass}`}
          >
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dotClass}`} />
            <span>{status.label}</span>
          </span>
          <span className="h-3.5 w-px shrink-0 bg-[var(--border-default)]" />
          <span className="telemetry-num inline-block w-[54px] text-right text-[12px] font-medium text-[var(--text-primary)]">
            {fps !== null ? Math.round(fps) : '—'} FPS
          </span>
          {mcellsPerSec !== null ? (
            <>
              <span className="hidden h-3.5 w-px shrink-0 bg-[var(--border-default)] 2xl:block" />
              <span className="telemetry-num hidden w-[74px] text-right text-[12px] font-semibold text-[var(--accent-cobalt)] 2xl:inline-block">
                {mcellsPerSec.toFixed(1)} Mc/s
              </span>
            </>
          ) : null}
        </div>

        <a
          href="/docs/index.html"
          title="Aervexel field guide & documentation"
          className="hidden h-9 items-center rounded-full border border-white/75 bg-white/60 px-3.5 text-[12px] font-medium text-[var(--text-primary)] shadow-[0_2px_8px_rgba(10,32,72,0.06)] backdrop-blur-md transition-all hover:bg-white sm:inline-flex"
        >
          Docs
        </a>

        <div className="flex h-9 items-center gap-0.5 rounded-full border border-white/75 bg-white/45 p-1 shadow-[inset_0_1px_2px_rgba(10,32,72,0.06)] backdrop-blur-md">
          <button
            type="button"
            data-scope-trigger
            onClick={() => onToggleScope(!scopeOpen)}
            title={tunnelMode === '3d' ? '3D physics scope & shortcuts' : '2D physics scope & shortcuts'}
            aria-label="Physics scope and shortcuts"
            aria-expanded={scopeOpen}
            className={`flex h-7 w-7 items-center justify-center rounded-full transition-all ${
              scopeOpen
                ? 'bg-white text-[var(--accent-cobalt)] shadow-sm'
                : 'text-[var(--text-secondary)] hover:bg-white/70 hover:text-[var(--text-primary)]'
            }`}
          >
            <Icon name="info" className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onTogglePause}
            title={paused ? 'Resume simulation (P)' : 'Pause simulation (P)'}
            aria-label={paused ? 'Resume simulation' : 'Pause simulation'}
            aria-pressed={paused}
            className={`flex h-7 w-7 items-center justify-center rounded-full transition-all ${
              paused
                ? 'bg-[#DC2626] text-white shadow-sm'
                : 'text-[var(--text-secondary)] hover:bg-white/70 hover:text-[var(--text-primary)]'
            }`}
          >
            <Icon name={paused ? 'play' : 'pause'} className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onCopyLabLink}
            title="Copy reproducible URL with active solver parameters"
            aria-label="Copy reproducible lab link"
            className={`hidden h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition-all sm:flex ${
              copiedLink
                ? 'bg-[var(--status-settled)] text-white shadow-sm'
                : 'text-[var(--text-primary)] hover:bg-white/75'
            }`}
          >
            <Icon name={copiedLink ? 'check' : 'link'} className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden min-w-[64px] text-center min-[1360px]:inline">{copiedLink ? 'Copied' : 'Copy Link'}</span>
          </button>

          <button
            type="button"
            onClick={onFlush}
            title="Flush flow (R)"
            aria-label="Flush flow"
            className="hidden h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] transition-all hover:bg-white/70 hover:text-[var(--text-primary)] sm:flex"
          >
            <Icon name="refresh" className="h-3.5 w-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={onToggleRight}
          aria-label="Toggle telemetry panel"
          aria-expanded={rightOpen}
          className={`flex h-9 items-center gap-1.5 rounded-full border border-white/75 px-3 text-[12px] font-medium backdrop-blur-md transition-all lg:hidden ${
            rightOpen
              ? 'bg-white text-[var(--accent-cobalt)] shadow-sm'
              : 'bg-white/60 text-[var(--text-primary)] hover:bg-white'
          }`}
        >
          <Icon name="gauge" className="h-3.5 w-3.5 text-[var(--accent-cobalt)]" />
          <span className="hidden sm:inline">Results</span>
        </button>
      </div>

      <PhysicsScopePopover
        open={scopeOpen}
        tunnelMode={tunnelMode}
        onClose={() => onToggleScope(false)}
      />
    </header>
  );
}
