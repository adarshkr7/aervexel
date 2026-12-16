import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { PHYSICS } from '../types/simulation';
import { PHYSICS_3D, type TunnelMode } from '../types/simulation3d';
import { Icon } from './Icons';

export function PhysicsScopePopover({
  open,
  tunnelMode = '2d',
  onClose,
}: {
  readonly open: boolean;
  readonly tunnelMode?: TunnelMode;
  readonly onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-scope-trigger]')) return;
      if (panelRef.current && !panelRef.current.contains(target)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const is3D = tunnelMode === '3d';

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Physics scope and keyboard shortcuts"
      className="pointer-events-auto fixed right-3 top-[4.75rem] z-[60] w-[min(calc(100vw-1.5rem),22.5rem)] rounded-2xl border border-white/95 bg-[linear-gradient(155deg,rgba(255,255,255,0.96)_0%,rgba(238,247,255,0.93)_100%)] p-4 text-[12px] leading-5 text-[var(--text-secondary)] shadow-[0_24px_64px_rgba(10,32,72,0.24),0_2px_10px_rgba(10,32,72,0.08),inset_0_1.5px_0_rgba(255,255,255,1)] backdrop-blur-2xl"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-default)] pb-2.5">
        <div className="flex items-center gap-2 font-display text-[12px] font-semibold text-[var(--text-primary)]">
          <Icon name="info" className="h-3.5 w-3.5 text-[var(--accent-cobalt-hi)]" />
          <span>{is3D ? '3D CAD Physics Scope' : '2D Physics Scope'}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="icon-ghost"
          aria-label="Close physics scope"
        >
          <Icon name="x" className="h-3.5 w-3.5" />
        </button>
      </div>

      {is3D ? (
        <>
          <div className="mt-3 space-y-2.5">
            <p className="text-[var(--text-primary)]">
              Coarse-grid WebGPU D3Q19 RR-LBM with A-A in-place streaming and optional Smagorinsky
              LES (
              <span className="telemetry-num">
                τ<sub>0</sub> ≥ {PHYSICS_3D.tauFloor.toFixed(3)}
              </span>
              ,{' '}
              <span className="telemetry-num">
                C<sub>s</sub> = {PHYSICS_3D.smagorinskyCs.toFixed(2)}
              </span>
              ).
            </p>
            <p>
              Integrates 3-axis forces (
              <span className="font-mono text-[var(--text-primary)]">C<sub>D</sub></span>,{' '}
              <span className="font-mono text-[var(--text-primary)]">C<sub>L</sub></span>,{' '}
              <span className="font-mono text-[var(--text-primary)]">C<sub>S</sub></span>) and
              pitch/yaw/roll moments on voxelized STL/OBJ/GLB/STEP geometry for relative A/B design
              sweeps.
            </p>
            <p>
              <span className="text-[var(--status-settled)]">Settled</span> unlocks at{' '}
              <span className="telemetry-num text-[var(--text-primary)]">
                t* ≥ {PHYSICS_3D.steadyMinConvectiveTime}
              </span>{' '}
              steady ({PHYSICS_3D.unsteadyMinConvectiveTime} shedding) with an 8-sample window.
            </p>
          </div>

          <div className="mt-3 border-t border-[var(--border-default)] pt-2.5">
            <p className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              Shortcuts &amp; Orbit
            </p>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[10px]">
              <span>
                <kbd className="text-[var(--text-primary)]">P</kbd> Pause / Play
              </span>
              <span>
                <kbd className="text-[var(--text-primary)]">R</kbd> Flush Flow
              </span>
              <span>
                <kbd className="text-[var(--text-primary)]">F</kbd> Fullscreen
              </span>
              <span>
                <kbd className="text-[var(--text-primary)]">Esc</kbd> Exit Fullscreen
              </span>
              <span>
                <kbd className="text-[var(--text-primary)]">Drag</kbd> Orbit Camera
              </span>
              <span>
                <kbd className="text-[var(--text-primary)]">R-Drag</kbd> Pan · Scroll Zoom
              </span>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="mt-3 space-y-2.5">
            <p className="text-[var(--text-primary)]">
              2D extruded-section D2Q9 MRT + wall-safe Smagorinsky LES (
              <span className="telemetry-num">Re ≈ 150–900</span>,{' '}
              <span className="telemetry-num">τ<sub>0</sub> ≥ {PHYSICS.tauFloor.toFixed(3)}</span>,{' '}
              <span className="telemetry-num">C<sub>s</sub> = {PHYSICS.smagorinskyCs.toFixed(2)}</span>).
            </p>
            <p>
              Reports lowercase 2D section indices (
              <span className="font-mono text-[var(--text-primary)]">c<sub>d</sub></span>,{' '}
              <span className="font-mono text-[var(--text-primary)]">c<sub>l</sub></span>) for wake
              dynamics and relative A/B shape comparisons — not 3D aircraft{' '}
              <span className="font-mono text-[var(--text-primary)]">C<sub>L</sub>/C<sub>D</sub></span>.
            </p>
            <p>
              Forces use pressure-offset Ladd momentum exchange via async triple-buffered PBO +{' '}
              <span className="font-mono">fenceSync</span> (or WebGPU compute staging).{' '}
              <span className="text-[var(--status-settled)]">Settled</span> unlocks at{' '}
              <span className="telemetry-num text-[var(--text-primary)]">
                t* ≥ {PHYSICS.steadyMinConvectiveTime}
              </span>{' '}
              steady ({PHYSICS.unsteadyMinConvectiveTime} shedding; averaging window starts at t* ≥{' '}
              {PHYSICS.convectiveSettleTime});{' '}
              <span className="text-[var(--text-primary)]">Matched scale</span> allows{' '}
              <span className="telemetry-num text-[var(--text-primary)]">
                |ΔBlockage| ≤ {PHYSICS.matchedScaleTolerancePct} pts
              </span>
              .
            </p>
          </div>

          <div className="mt-3 border-t border-[var(--border-default)] pt-2.5">
            <p className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              Shortcuts
            </p>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[10px]">
              <span>
                <kbd className="text-[var(--text-primary)]">Space</kbd> Snap / Live
              </span>
              <span>
                <kbd className="text-[var(--text-primary)]">B</kbd> Pin Baseline A
              </span>
              <span>
                <kbd className="text-[var(--text-primary)]">P</kbd> Pause / Play
              </span>
              <span>
                <kbd className="text-[var(--text-primary)]">R</kbd> Flush Flow
              </span>
              <span>
                <kbd className="text-[var(--text-primary)]">1 / 2 / 3</kbd> Views
              </span>
              <span>
                <kbd className="text-[var(--text-primary)]">G / T</kbd> Lattice / Tracers
              </span>
              <span>
                <kbd className="text-[var(--text-primary)]">C / F</kbd> Calibrate / Full
              </span>
            </div>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
