import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

const BUTTON_BASE =
  'inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium transition ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ' +
  'disabled:cursor-not-allowed disabled:opacity-50';

const BUTTON_VARIANTS = {
  primary: 'bg-amber-400 text-stone-950 hover:bg-amber-300',
  secondary: 'bg-stone-800 text-stone-100 hover:bg-stone-700',
  ghost: 'text-stone-300 hover:bg-stone-800 hover:text-stone-100',
  danger: 'bg-red-950 text-red-200 hover:bg-red-900',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof BUTTON_VARIANTS;
}

export function Button({ variant = 'secondary', className = '', type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={`${BUTTON_BASE} ${BUTTON_VARIANTS[variant]} ${className}`} {...props} />;
}

export const INPUT_CLASS =
  'w-full rounded-lg border border-stone-700 bg-stone-900 px-3 py-2.5 text-sm text-stone-100 ' +
  'placeholder:text-stone-500 focus:border-amber-400 focus:outline-none';

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`${INPUT_CLASS} ${className}`} {...props} />;
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" aria-label={label} className="flex items-center justify-center p-8">
      <div className="size-7 animate-spin rounded-full border-2 border-stone-700 border-t-amber-400" />
    </div>
  );
}

export function Wordmark({ className = '' }: { className?: string }) {
  return <span className={`font-display font-semibold tracking-tight text-amber-400 ${className}`}>Replay</span>;
}

/** A centred card on an otherwise empty page, for sign-in and similar screens. */
export function CenteredPage({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-5 py-10">
      <div className="w-full max-w-sm">{children}</div>
    </main>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-lg bg-red-950/60 px-3 py-2 text-sm text-red-200">
      {children}
    </p>
  );
}

interface SegmentedProps<T extends string> {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}

/** A row of buttons of which exactly one is pressed. */
export function Segmented<T extends string>({ label, options, value, onChange }: SegmentedProps<T>) {
  return (
    <div role="group" aria-label={label} className="flex rounded-lg bg-stone-900 p-0.5 text-sm">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={`rounded-md px-3 py-1.5 transition ${
            value === option.value ? 'bg-stone-700 text-stone-100' : 'text-stone-400 hover:text-stone-100'
          }`}
        >
          {option.label}
        </button>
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
