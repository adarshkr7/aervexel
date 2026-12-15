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
          tunnelMode === '3d' ? 'lg:w-[272px]' : 'lg:w-[264px]'
        }`}
      >
        <div className="hidden items-center gap-1.5 pr-1.5 lg:flex" aria-hidden="true">
          <span className="h-2.5 w-2.5 rounded-full bg-[#FF5F57] shadow-inner" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#FEBC2E] shadow-inner" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#28C840] shadow-inner" />
        </div>
        <a
          href="/"
          title="Aervexel home"
          className="group flex items-center gap-2 rounded-lg py-0.5 pr-1 transition-opacity hover:opacity-90"
        >
          <div className="relative flex h-[30px] w-[30px] shrink-0 items-center justify-center overflow-hidden rounded-lg border border-white/75 bg-white/80 shadow-sm transition-colors group-hover:border-[var(--accent-cobalt)]">
            <img
              src="/logo.png"
              alt="Aervexel streamline mark"
              width={30}
              height={30}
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
        className="flex shrink-0 items-center gap-0.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5"
      >
        <button
          type="button"
          onClick={() => onTunnelModeChange('2d')}
          aria-pressed={tunnelMode === '2d'}
          className={`whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium transition-colors xl:px-2.5 ${
            tunnelMode === '2d'
              ? 'bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)] shadow-[inset_0_0_0_1px_rgba(59,130,246,0.45)]'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span className="xl:hidden">2D</span>
          <span className="hidden xl:inline">2D Section</span>
        </button>
        <button
          type="button"
          onClick={() => onTunnelModeChange('3d')}
          aria-pressed={tunnelMode === '3d'}
          className={`whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium transition-colors xl:px-2.5 ${
            tunnelMode === '3d'
              ? 'bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)] shadow-[inset_0_0_0_1px_rgba(59,130,246,0.45)]'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span className="xl:hidden">3D CAD</span>
          <span className="hidden xl:inline">3D CAD Tunnel</span>
        </button>
      </div>

      {/* Center: Segmented View + Grid + Lattice (2D mode) or 3D Engine Descriptor */}
      {tunnelMode === '2d' ? (
        <nav
          aria-label="Tunnel view and resolution"
          className="hidden min-w-0 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5 md:flex"
        >
          <button
            type="button"
            onClick={() => onViewChange('smoke-vorticity')}
            title="Smoke + Vorticity view (1)"
            className={`whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium transition-colors xl:px-2.5 ${
              viewMode === 'smoke-vorticity'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span className="2xl:hidden">Smoke</span>
            <span className="hidden 2xl:inline">Smoke + Vorticity</span>
          </button>

          <button
            type="button"
            onClick={() => onViewChange('velocity-wake')}
            title="Velocity + Wake view (2)"
            className={`whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium transition-colors xl:px-2.5 ${
              viewMode === 'velocity-wake'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span className="2xl:hidden">Velocity</span>
            <span className="hidden 2xl:inline">Velocity + Wake</span>
          </button>

          <button
            type="button"
            onClick={() => onViewChange('pressure-cp')}
            title="Pressure coefficient c_p view (3)"
            className={`whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium transition-colors xl:px-2.5 ${
              viewMode === 'pressure-cp'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span className="xl:hidden">
              c<sub>p</sub>
            </span>
            <span className="hidden xl:inline">
              Pressure c<sub>p</sub>
            </span>
          </button>

          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-[var(--border-subtle)]" />

          <button
            type="button"
            onClick={() => onGridChange(nextGridId)}
            title={
              backendKind === 'webgpu-compute'
                ? 'Cycle grid (256×128 / 384×192 / 512×256 / 768×384)'
                : 'Cycle grid (256×128 / 384×192 / 512×256)'
            }
            className="telemetry-num flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)]"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                gridId === 'ultra'
                  ? 'bg-[var(--status-danger)]'
                  : gridId === 'fine'
                    ? 'bg-[var(--status-warn)]'
                    : gridId === 'standard'
                      ? 'bg-[var(--accent-cobalt-hi)]'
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
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
              gridVisible
                ? 'bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Icon name="grid" className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">Lattice</span>
          </button>

          <button
            type="button"
            onClick={onToggleParticles}
            title="Toggle 2,048 GPU Lagrangian tracer particles (T)"
            aria-label="Toggle Lagrangian tracer particles"
            aria-pressed={particlesEnabled}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
              particlesEnabled
                ? 'bg-[#10B981]/15 text-[var(--status-settled)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Icon name="wave" className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">Tracers</span>
          </button>
        </nav>
      ) : (
        <div className="hidden items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 font-mono text-[10px] text-[var(--text-secondary)] xl:flex">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-cobalt-hi)]" />
          <span>WebGPU D3Q19 RR-LBM · A-A In-Place</span>
        </div>
      )}

      {/* Right: Status + Quick Controls + Docs + Mobile Results drawer */}
      <div className="flex shrink-0 items-center gap-1.5 lg:pr-4">
        <div className="hidden h-7 items-center gap-2 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 sm:flex">
          <span className={`flex items-center gap-1.5 text-[11px] font-medium ${status.toneClass}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`} />
            {status.label}
          </span>
          <span className="h-3 w-px bg-[var(--border-subtle)]" />
          <span className="telemetry-num text-[11px] text-[var(--text-secondary)]">
            {fps !== null ? Math.round(fps) : '—'} FPS
          </span>
          {mcellsPerSec !== null ? (
            <>
              <span className="hidden h-3 w-px bg-[var(--border-subtle)] 2xl:block" />
              <span className="telemetry-num hidden text-[11px] text-[var(--accent-cobalt-hi)] 2xl:inline">
                {mcellsPerSec.toFixed(1)} Mc/s
              </span>
            </>
          ) : null}
        </div>

        <a
          href="/docs/index.html"
          title="Aervexel field guide & documentation"
          className="hidden h-7 items-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] sm:inline-flex"
        >
          Docs
        </a>

        <button
          type="button"
          data-scope-trigger
          onClick={() => onToggleScope(!scopeOpen)}
          title={tunnelMode === '3d' ? '3D physics scope & shortcuts' : '2D physics scope & shortcuts'}
          aria-label="Physics scope and shortcuts"
          aria-expanded={scopeOpen}
          className={`flex h-7 w-7 items-center justify-center rounded-md border transition-colors ${
            scopeOpen
              ? 'border-[#3B82F6]/55 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
              : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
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
          className={`flex h-7 w-7 items-center justify-center rounded-md border transition-colors ${
            paused
              ? 'border-[#EF4444]/50 bg-[#EF4444]/15 text-[var(--status-danger)]'
              : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Icon name={paused ? 'play' : 'pause'} className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onCopyLabLink}
          title="Copy reproducible URL with active solver parameters"
          aria-label="Copy reproducible lab link"
          className={`hidden h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors sm:flex ${
            copiedLink
              ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[var(--status-settled)]'
              : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Icon name={copiedLink ? 'check' : 'link'} className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">{copiedLink ? 'Copied' : 'Copy Link'}</span>
        </button>

        <button
          type="button"
          onClick={onFlush}
          title="Flush flow (R)"
          aria-label="Flush flow"
          className="hidden h-7 w-7 items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] sm:flex"
        >
          <Icon name="refresh" className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onToggleRight}
          aria-label="Toggle telemetry panel"
          aria-expanded={rightOpen}
          className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors lg:hidden ${
            rightOpen
              ? 'border-[#3B82F6]/50 bg-[var(--accent-cobalt-tint)] text-[var(--accent-cobalt-hi)]'
              : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--border-strong)]'
          }`}
        >
          <Icon name="gauge" className="h-3.5 w-3.5 text-[var(--accent-cobalt-hi)]" />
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
