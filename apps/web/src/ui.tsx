import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

const BUTTON_BASE =
  'inline-flex items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-medium ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'disabled:cursor-not-allowed disabled:opacity-50';

/** Ink border and a hard offset shadow, like a print glued onto a page. */
export const STICKER = 'border-[1.5px] border-ink shadow-hard-sm active:translate-x-px active:translate-y-px active:shadow-none';

const BUTTON_VARIANTS = {
  primary: `${STICKER} bg-accent text-white hover:bg-[#b32b19]`,
  secondary: `${STICKER} bg-page text-ink hover:bg-label/40`,
  ghost: 'text-ink hover:bg-label/40',
  /** Ghost for the darkroom (viewer and player), where the page is ink. */
  darkGhost: 'text-paper hover:bg-paper/15',
  danger: `${STICKER} bg-danger text-white hover:bg-[#9e2119]`,
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof BUTTON_VARIANTS;
}

export function Button({ variant = 'secondary', className = '', type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={`${BUTTON_BASE} ${BUTTON_VARIANTS[variant]} ${className}`} {...props} />;
}

export const INPUT_CLASS =
  'w-full rounded-md border-[1.5px] border-ink bg-page px-3 py-2.5 text-sm text-ink ' +
  'placeholder:text-pencil focus:border-accent focus:shadow-hard-sm focus:outline-none';

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`${INPUT_CLASS} ${className}`} {...props} />;
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" aria-label={label} className="flex items-center justify-center p-8">
      <div className="size-7 animate-spin rounded-full border-2 border-ink/25 border-t-accent" />
    </div>
  );
}

/**
 * The name of the app in red condensed caps on a mustard label. `plain` drops
 * the label for places that cannot carry one, such as a menu heading.
 */
export function Wordmark({ className = '', plain = false }: { className?: string; plain?: boolean }) {
  const text = 'font-display font-bold tracking-[0.04em] text-accent uppercase';
  if (plain) return <span className={`${text} ${className}`}>Replay</span>;
  return (
    <span className={`inline-block rounded-sm border-[1.5px] border-ink bg-label px-1.5 pt-px leading-none shadow-hard-sm ${text} ${className}`}>
      Replay
    </span>
  );
}

/** A centred card on an otherwise empty page, for sign-in and similar screens. */
export function CenteredPage({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-5 py-10">
      <div className="w-full max-w-sm">{children}</div>
    </main>
  );
}

/** A sheet of album page with an ink border: menus, cards, dialogs. */
export function Panel({ className = '', children }: { className?: string; children: ReactNode }) {
  return <div className={`rounded-md border-[1.5px] border-ink bg-page shadow-hard ${className}`}>{children}</div>;
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-md border-[1.5px] border-danger bg-page px-3 py-2 text-sm text-danger">
      {children}
    </p>
  );
}

/** Camcorder on-screen-display lettering for dates, durations and counters. */
export const OSD_CLASS = 'font-mono text-[11px] font-bold tracking-wider uppercase tabular-nums';

export function Osd({ className = '', children }: { className?: string; children: ReactNode }) {
  return <span className={`${OSD_CLASS} ${className}`}>{children}</span>;
}

const CHIP_BASE = 'inline-flex items-center gap-1.5 rounded border-[1.5px] border-ink px-2.5 py-1 text-sm font-medium shadow-hard-sm';

/** A sticker label. The active one is red and sits a degree off straight. */
export function chipClass(active: boolean, className = '') {
  return `${CHIP_BASE} ${active ? 'bg-accent text-white -rotate-1' : 'bg-label text-ink'} ${className}`;
}

interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
}

export function Chip({ active = false, className = '', type = 'button', ...props }: ChipProps) {
  return <button type={type} aria-pressed={active} className={chipClass(active, className)} {...props} />;
}

interface SegmentedProps<T extends string> {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}

/** A row of sticker chips of which exactly one is pressed. */
export function Segmented<T extends string>({ label, options, value, onChange }: SegmentedProps<T>) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((option) => (
        <Chip key={option.value} active={value === option.value} onClick={() => onChange(option.value)}>
          {option.label}
        </Chip>
      ))}
    </div>
  );
}

interface IconProps {
  className?: string;
}

const icon = (path: ReactNode) =>
  function Icon({ className = 'size-5' }: IconProps) {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
        {path}
      </svg>
    );
  };

export const SearchIcon = icon(<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>);
export const BackIcon = icon(<path d="M15 18 9 12l6-6" />);
export const PlayIcon = icon(<path d="M8 5.5v13l11-6.5-11-6.5Z" fill="currentColor" />);
export const PauseIcon = icon(<path d="M8 5v14M16 5v14" />);
export const CastIcon = icon(
  <><path d="M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6" /><path d="M2 12a8 8 0 0 1 8 8M2 16a4 4 0 0 1 4 4" /><path d="M2 20h.01" /></>,
);
export const CloseIcon = icon(<path d="M6 6l12 12M18 6 6 18" />);
export const NextIcon = icon(<path d="m9 6 6 6-6 6" />);
export const HeartIcon = icon(<path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2Z" />);
export const HeartFilledIcon = icon(
  <path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2Z" fill="currentColor" />,
);
export const DownloadIcon = icon(<><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" /><path d="M5 19h14" /></>);
export const TrashIcon = icon(<><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5" /></>);
export const EditIcon = icon(<><path d="M4 20h4L19 9l-4-4L4 16v4Z" /><path d="m13.5 6.5 4 4" /></>);
export const PlusIcon = icon(<path d="M12 5v14M5 12h14" />);
export const SettingsIcon = icon(
  <><circle cx="12" cy="12" r="3" /><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" /></>,
);
/** The concentric rings Apple uses for Live Photos. */
export const LiveIcon = icon(
  <><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="5.5" /><circle cx="12" cy="12" r="9" strokeDasharray="1.2 2.6" /></>,
);
export const PeopleIcon = icon(
  <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14a6.5 6.5 0 0 1 3 6" /></>,
);
export const FaceIcon = icon(<><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" /><circle cx="12" cy="11" r="3" /><path d="M8 17a4.5 4.5 0 0 1 8 0" /></>);
export const CheckIcon = icon(<path d="m5 12.5 4.5 4.5L19 7.5" />);
