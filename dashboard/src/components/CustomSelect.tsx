import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icons';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly detail?: string;
}

export function CustomSelect<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  leadingIcon,
}: {
  readonly value: T;
  readonly options: readonly SelectOption<T>[];
  readonly onChange: (next: T) => void;
  readonly ariaLabel: string;
  readonly leadingIcon?: IconName;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selected = options.find((opt) => opt.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative ${open ? 'z-40' : ''}`}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[12px] font-medium transition-colors duration-150 ${
          open
            ? 'border-[var(--accent-cobalt-hi)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
            : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {leadingIcon ? (
            <Icon name={leadingIcon} className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : null}
          <span className="truncate">{selected?.label ?? value}</span>
        </span>
        <Icon
          name="chevron"
          className={`h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] transition-transform duration-150 ${
            open ? 'rotate-180 text-[var(--text-primary)]' : ''
          }`}
        />
      </button>

      {open ? (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="panel-scroll absolute left-0 right-0 top-[calc(100%+6px)] z-50 max-h-64 overflow-y-auto rounded-xl border border-[var(--border-default)] bg-[#0A0F18]/95 p-1 shadow-[0_18px_40px_rgba(0,0,0,0.78)] backdrop-blur-xl"
        >
          {options.map((option) => {
            const isSelected = option.value === value;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors duration-150 ${
                  isSelected
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span className="min-w-0">
                  <span className="block truncate text-[12px] font-medium">{option.label}</span>
                  {option.detail ? (
                    <span className="block truncate text-[10px] text-[var(--text-muted)]">
                      {option.detail}
                    </span>
                  ) : null}
                </span>
                {isSelected ? (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-cobalt-hi)]" />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
