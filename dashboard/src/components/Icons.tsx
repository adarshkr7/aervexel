export type IconName =
  | 'sliders'
  | 'x'
  | 'gauge'
  | 'location'
  | 'camera'
  | 'check'
  | 'plus'
  | 'snowflake'
  | 'pin'
  | 'refresh'
  | 'pause'
  | 'play'
  | 'grid'
  | 'eye'
  | 'target'
  | 'brush'
  | 'chevron'
  | 'alert'
  | 'layers'
  | 'wave'
  | 'upload'
  | 'arrow-up-right'
  | 'info'
  | 'expand'
  | 'compress'
  | 'link'
  | 'download'
  | 'zap'
  | 'rotate-left'
  | 'rotate-right'
  | 'arrow-up'
  | 'arrow-down'
  | 'flip-vertical'
  | 'flip-horizontal';

export function Icon({
  name,
  className = 'h-4 w-4',
}: {
  readonly name: IconName;
  readonly className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === 'sliders' ? (
        <>
          <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h10M18 18h2" />
          <circle cx="16" cy="6" r="2" />
          <circle cx="10" cy="12" r="2" />
          <circle cx="16" cy="18" r="2" />
        </>
      ) : null}
      {name === 'x' ? <path d="M6 6l12 12M18 6L6 18" /> : null}
      {name === 'gauge' ? (
        <>
          <path d="M4 15a8 8 0 1 1 16 0" />
          <path d="M12 15l3.5-3.5" />
          <circle cx="12" cy="15" r="1.2" />
        </>
      ) : null}
      {name === 'location' ? (
        <>
          <path d="M12 21s6-5.2 6-10a6 6 0 1 0-12 0c0 4.8 6 10 6 10z" />
          <circle cx="12" cy="11" r="2.2" />
        </>
      ) : null}
      {name === 'camera' ? (
        <>
          <path d="M4 8h3l1.5-2h7L17 8h3v10H4z" />
          <circle cx="12" cy="13" r="3" />
        </>
      ) : null}
      {name === 'check' ? <path d="M5 12.5l4 4L19 7" /> : null}
      {name === 'plus' ? <path d="M12 5v14M5 12h14" /> : null}
      {name === 'snowflake' ? (
        <>
          <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9" />
          <path d="M9.5 4.5L12 6l2.5-1.5M9.5 19.5L12 18l2.5 1.5" />
        </>
      ) : null}
      {name === 'pin' ? (
        <>
          <path d="M9 3h6l-1 5 3 3v2H7v-2l3-3-1-5z" />
          <path d="M12 13v8" />
        </>
      ) : null}
      {name === 'refresh' ? (
        <>
          <path d="M20 11a8 8 0 1 0-2.3 6.3" />
          <path d="M20 4v7h-7" />
        </>
      ) : null}
      {name === 'pause' ? <path d="M9 5v14M15 5v14" /> : null}
      {name === 'play' ? <path d="M8 5l11 7-11 7z" /> : null}
      {name === 'grid' ? (
        <path d="M4 4h16v16H4zM4 9.3h16M4 14.7h16M9.3 4v16M14.7 4v16" />
      ) : null}
      {name === 'eye' ? (
        <>
          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" />
          <circle cx="12" cy="12" r="2.5" />
        </>
      ) : null}
      {name === 'target' ? (
        <>
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="3.5" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </>
      ) : null}
      {name === 'brush' ? (
        <>
          <path d="M4 20l4-1 10-10-3-3L5 16z" />
          <path d="M14 6l3 3" />
        </>
      ) : null}
      {name === 'chevron' ? <path d="M6 9l6 6 6-6" /> : null}
      {name === 'alert' ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v5M12 16h.01" />
        </>
      ) : null}
      {name === 'layers' ? (
        <>
          <path d="M12 3l9 5-9 5-9-5z" />
          <path d="M3 13l9 5 9-5" />
        </>
      ) : null}
      {name === 'wave' ? <path d="M3 12c2-4 4-4 6 0s4 4 6 0 4-4 6 0" /> : null}
      {name === 'upload' ? (
        <>
          <path d="M12 15V4M7.5 8.5L12 4l4.5 4.5" />
          <path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16" />
        </>
      ) : null}
      {name === 'arrow-up-right' ? <path d="M7 17L17 7M8 7h9v9" /> : null}
      {name === 'info' ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5M12 8h.01" />
        </>
      ) : null}
      {name === 'expand' ? (
        <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
      ) : null}
      {name === 'compress' ? (
        <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7" />
      ) : null}
      {name === 'link' ? (
        <>
          <path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1" />
          <path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1" />
        </>
      ) : null}
      {name === 'download' ? (
        <>
          <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5" />
          <path d="M4 17v2.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V17" />
        </>
      ) : null}
      {name === 'zap' ? <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" /> : null}
      {name === 'rotate-left' ? (
        <>
          <path d="M4 11a8 8 0 1 0 2.3-5.7" />
          <path d="M4 4v7h7" />
        </>
      ) : null}
      {name === 'rotate-right' ? (
        <>
          <path d="M20 11a8 8 0 1 1-2.3-5.7" />
          <path d="M20 4v7h-7" />
        </>
      ) : null}
      {name === 'arrow-up' ? (
        <path d="M12 19V5M6 11l6-6 6 6" />
      ) : null}
      {name === 'arrow-down' ? (
        <path d="M12 5v14M6 13l6 6 6-6" />
      ) : null}
      {name === 'flip-vertical' ? (
        <>
          <path d="M4 12h16" />
          <path d="M12 3v5M9 6l3-3 3 3M12 21v-5M9 18l3 3 3-3" />
        </>
      ) : null}
      {name === 'flip-horizontal' ? (
        <>
          <path d="M12 4v16" />
          <path d="M3 12h5M6 9l-3 3 3 3M21 12h-5M18 9l3 3-3 3" />
        </>
      ) : null}
    </svg>
  );
}
