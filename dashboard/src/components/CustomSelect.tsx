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
  const [activeIndex, setActiveIndex] = useState(0);
  const activeIndexRef = useRef(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selectedIndex = Math.max(0, options.findIndex((opt) => opt.value === value));
  const selected = options[selectedIndex];

  useEffect(() => {
    if (open) {
      activeIndexRef.current = selectedIndex;
      setActiveIndex(selectedIndex);
    }
  }, [open, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const len = Math.max(options.length, 1);
      if (event.key === 'Escape') {
        setOpen(false);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        const next = (activeIndexRef.current + 1) % len;
        activeIndexRef.current = next;
        setActiveIndex(next);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const next = (activeIndexRef.current - 1 + len) % len;
        activeIndexRef.current = next;
        setActiveIndex(next);
      } else if (event.key === 'Home') {
        event.preventDefault();
        activeIndexRef.current = 0;
        setActiveIndex(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        const last = Math.max(0, options.length - 1);
        activeIndexRef.current = last;
        setActiveIndex(last);
      } else if (event.key === 'Enter' && options[activeIndexRef.current]) {
        event.preventDefault();
        onChange(options[activeIndexRef.current].value);
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onChange, open, options]);

  return (
    <div ref={rootRef} className={`relative ${open ? 'z-40' : ''}`}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[12.5px] font-medium backdrop-blur-md transition-all duration-150 ${
          open
            ? 'border-[var(--accent-cobalt)] bg-white/85 text-[var(--text-primary)] shadow-[0_0_0_3px_rgba(0,122,255,0.18),inset_0_1px_0_rgba(255,255,255,1)]'
            : 'border-white/75 bg-white/55 text-[var(--text-primary)] shadow-[0_2px_8px_rgba(10,32,72,0.06),inset_0_1px_0_rgba(255,255,255,0.85)] hover:border-white hover:bg-white/80'
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {leadingIcon ? (
            <Icon name={leadingIcon} className="h-3.5 w-3.5 shrink-0 text-[var(--accent-cobalt)]" />
          ) : null}
          <span className="truncate">{selected?.label ?? value}</span>
        </span>
        <Icon
          name="chevron"
          className={`h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] transition-transform duration-150 ${
            open ? 'rotate-180 text-[var(--accent-cobalt)]' : ''
          }`}
        />
      </button>

      {open ? (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="panel-scroll absolute left-0 right-0 top-[calc(100%+6px)] z-50 max-h-64 overflow-y-auto rounded-2xl border border-white/95 bg-white/95 p-1.5 shadow-[0_22px_54px_rgba(10,32,72,0.22),inset_0_1px_0_rgba(255,255,255,1)] backdrop-blur-2xl"
        >
          {options.map((option, idx) => {
            const isSelected = option.value === value;
            const isFocused = idx === activeIndex;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => {
                  activeIndexRef.current = idx;
                  setActiveIndex(idx);
                }}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors duration-150 ${
                  isSelected
                    ? 'bg-[#007AFF] text-white shadow-[0_2px_8px_rgba(0,122,255,0.32)]'
                    : isFocused
                      ? 'bg-[rgba(0,122,255,0.12)] text-[var(--text-primary)]'
                      : 'text-[var(--text-primary)] hover:bg-[rgba(0,122,255,0.1)]'
                }`}
              >
                <span className="min-w-0">
                  <span className="block truncate text-[12.5px] font-medium">{option.label}</span>
                  {option.detail ? (
                    <span
                      className={`block truncate text-[11px] ${
                        isSelected ? 'text-white/85' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {option.detail}
                    </span>
                  ) : null}
                </span>
                {isSelected ? (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-white" />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
