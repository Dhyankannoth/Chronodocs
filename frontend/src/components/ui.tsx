import {
  useEffect,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { AlertCircle, CheckCircle2, Info, Loader2, X } from "lucide-react";

const AMBIENT_VIDEO_URL =
  "https://assets.21st.dev/42nd/studio/e7a55714bccaf7e89812e8793442a0b795a2a041a01051a4490ef5392799b56d/assets/glass.mp4";

export const DS_CARD =
  "rounded-ui-lg border border-hairline bg-layer-2/82 backdrop-blur-md";

export const DS_CARD_INSET =
  "rounded-ui-md border border-hairline-subtle bg-layer-3/85";

export const DS_INPUT =
  "h-9 w-full rounded-ui-sm border border-hairline bg-layer-1 px-3 text-sm text-ink-body placeholder:text-ink-muted transition-[border-color] duration-[140ms] ease-signature hover:border-hairline-strong focus:border-hairline-emphasis focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2";

export const DS_TEXTAREA =
  "w-full rounded-ui-sm border border-hairline bg-layer-1 px-3 py-2.5 text-sm leading-relaxed text-ink-body placeholder:text-ink-muted transition-[border-color] duration-[140ms] ease-signature hover:border-hairline-strong focus:border-hairline-emphasis focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2";

export const DS_SELECT =
  "h-9 rounded-ui-sm border border-hairline bg-layer-1 px-2.5 text-xs font-medium text-ink-body transition-[border-color] duration-[140ms] ease-signature hover:border-hairline-strong focus:border-hairline-emphasis focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2";

type ButtonVariant = "primary" | "teal" | "secondary" | "danger" | "ghost";
type ButtonSize = "sm" | "md";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    "bg-ink-display text-ink-inverse border-transparent hover:bg-ink-body active:opacity-90",
  teal:
    "bg-accent-teal-solid text-ink-inverse border-transparent hover:opacity-90 active:opacity-80",
  secondary:
    "bg-layer-4 text-ink-body border-hairline hover:border-hairline-strong hover:text-ink-display active:bg-layer-3",
  danger:
    "bg-status-danger-bg text-status-danger-fg border-status-danger-border hover:bg-red-500/25 active:bg-red-500/30",
  ghost:
    "bg-transparent text-ink-secondary border-transparent hover:bg-layer-3 hover:text-ink-display active:bg-layer-4",
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: "h-8 px-2.5 text-xs gap-1.5",
  md: "h-9 px-3.5 text-[13px] gap-2",
};

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  disabled,
  className = "",
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`inline-flex items-center justify-center rounded-ui-md border font-medium whitespace-nowrap transition-[background-color,border-color,color,opacity] duration-[140ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 disabled:opacity-45 disabled:cursor-not-allowed ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...rest}
    >
      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

type BadgeTone = "neutral" | "teal" | "green" | "red" | "amber";

const badgeTones: Record<BadgeTone, string> = {
  neutral: "bg-layer-4 text-ink-secondary border-hairline",
  teal: "bg-accent-teal-bg text-accent-teal-fg border-accent-teal-border",
  green: "bg-status-success-bg text-status-success-fg border-status-success-border",
  red: "bg-status-danger-bg text-status-danger-fg border-status-danger-border",
  amber: "bg-status-warning-bg text-status-warning-fg border-status-warning-border",
};

export function Badge({
  tone = "neutral",
  className = "",
  children,
}: {
  tone?: BadgeTone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-ui-sm border px-2 py-0.5 text-xs font-medium whitespace-nowrap ${badgeTones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function SyncModeDot({ mode }: { mode: "auto" | "manual" }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-secondary whitespace-nowrap">
      <span
        className={`h-[7px] w-[7px] rounded-full ${
          mode === "auto" ? "bg-accent-teal-solid" : "bg-ink-muted"
        }`}
        aria-hidden="true"
      />
      {mode === "auto" ? "Auto-synced" : "Manual"}
    </span>
  );
}

type AlertTone = "info" | "success" | "error" | "warning";

const alertStyles: Record<AlertTone, { box: string; icon: typeof Info }> = {
  info: {
    box: "bg-status-info-bg border-status-info-border text-status-info-fg",
    icon: Info,
  },
  success: {
    box: "bg-status-success-bg border-status-success-border text-status-success-fg",
    icon: CheckCircle2,
  },
  error: {
    box: "bg-status-danger-bg border-status-danger-border text-status-danger-fg",
    icon: AlertCircle,
  },
  warning: {
    box: "bg-status-warning-bg border-status-warning-border text-status-warning-fg",
    icon: AlertCircle,
  },
};

export function AlertBanner({
  tone = "info",
  title,
  children,
  onDismiss,
  className = "",
}: {
  tone?: AlertTone;
  title?: string;
  children: ReactNode;
  onDismiss?: () => void;
  className?: string;
}) {
  const { box, icon: Icon } = alertStyles[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px] ${box} ${className}`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {title && <p className="font-medium">{title}</p>}
        <div className={title ? "mt-0.5 text-xs leading-relaxed opacity-95" : ""}>
          {children}
        </div>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss message"
          className="rounded-lg p-0.5 opacity-80 transition-opacity duration-[140ms] hover:opacity-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.5} />
        </button>
      )}
    </div>
  );
}

export function Modal({
  open,
  title,
  description,
  onClose,
  maxWidth = "max-w-lg",
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  maxWidth?: string;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        className={`w-full ${maxWidth} max-h-[90vh] overflow-y-auto rounded-[20px] border border-white/[0.11] bg-[#070c18]/92 p-7 text-ink-body shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08),0_28px_70px_-18px_rgba(0,0,0,0.9)] backdrop-blur-2xl sm:p-8`}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2
              id="modal-title"
              className="text-[20px] leading-snug font-medium tracking-[-0.03em] text-white"
            >
              {title}
            </h2>
            {description && (
              <p className="mt-1.5 text-[13px] leading-relaxed text-slate-400">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors duration-[150ms] ease-signature hover:bg-white/[0.06] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>
        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  actions,
  ambient = true,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  actions?: ReactNode;
  ambient?: boolean;
}) {
  return (
    <div className="relative flex flex-col items-center justify-center overflow-hidden rounded-ui-lg border border-hairline bg-layer-0 px-6 py-12 text-center">
      {ambient && (
        <>
          <video
            src={AMBIENT_VIDEO_URL}
            autoPlay
            muted
            loop
            playsInline
            aria-hidden="true"
            className="ambient-backdrop-video"
          />
          <div className="ambient-backdrop-crt" aria-hidden="true" />
        </>
      )}
      <div className="relative z-10 flex flex-col items-center">
        {icon && <div className="mb-3 text-ink-muted">{icon}</div>}
        <h3 className="text-[15px] font-medium tracking-[-0.02em] text-ink-display">
          {title}
        </h3>
        <p className="mt-1 max-w-md text-[13px] leading-relaxed text-ink-secondary">
          {description}
        </p>
        {actions && (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <div
      className="flex items-center justify-center gap-2 py-12 text-[13px] text-ink-muted"
      role="status"
      aria-live="polite"
    >
      <Loader2
        className="h-4 w-4 animate-spin text-accent-teal-solid"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <span>{label}</span>
    </div>
  );
}
