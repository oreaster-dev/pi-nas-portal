/** Reusable design-system primitives. */
import {
  ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes,
  TextareaHTMLAttributes, useEffect, useRef, useState,
} from "react";
import { Loader2, X } from "lucide-react";

// ---------------------------------------------------------------- button
type BtnVariant = "primary" | "secondary" | "ghost" | "danger" | "outline";
export function Button({
  variant = "primary", size = "md", loading, className = "", children, disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: BtnVariant; size?: "sm" | "md" | "xs"; loading?: boolean;
}) {
  const base =
    "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition " +
    "focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/50 " +
    "disabled:opacity-50 disabled:pointer-events-none select-none";
  const variants: Record<BtnVariant, string> = {
    primary: "bg-accent-600 text-white hover:bg-accent-500 active:bg-accent-700 shadow-sm",
    secondary:
      "bg-slate-200/80 text-slate-700 hover:bg-slate-300/70 dark:bg-slate-700/70 " +
      "dark:text-slate-200 dark:hover:bg-slate-600/70",
    outline:
      "border border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-600 " +
      "dark:text-slate-200 dark:hover:bg-slate-800",
    ghost:
      "text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700/60",
    danger: "bg-rose-600 text-white hover:bg-rose-500 active:bg-rose-700 shadow-sm",
  };
  const sizes = { xs: "text-xs px-2 py-1", sm: "text-sm px-2.5 py-1.5", md: "text-sm px-3.5 py-2" };
  return (
    <button className={`${base} ${variants[variant]} ${sizes[size]} ${className}`}
      disabled={disabled || loading} {...rest}>
      {loading && <Loader2 size={15} className="animate-spin" />}
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- inputs
export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`input ${props.className ?? ""}`} />;
}
export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`input font-mono ${props.className ?? ""}`} />;
}
export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`input ${props.className ?? ""}`} />;
}
export function Field({ label, children, hint }: {
  label: string; children: ReactNode; hint?: string;
}) {
  return (
    <div>
      <label className="label">{label}</label>
      {children}
      {hint && <p className="mt-1 text-xs text-slate-400">{hint}</p>}
    </div>
  );
}

export function Switch({ checked, onChange, disabled }: {
  checked: boolean; onChange: (v: boolean) => void; disabled?: boolean;
}) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-5.5 h-6 w-11 rounded-full transition-colors
        ${checked ? "bg-accent-600" : "bg-slate-300 dark:bg-slate-600"}
        disabled:opacity-50`}
    >
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all
        ${checked ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}

// ---------------------------------------------------------------- layout
export function Card({ children, className = "", title, actions }: {
  children: ReactNode; className?: string; title?: ReactNode; actions?: ReactNode;
}) {
  return (
    <div className={`card ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <h3 className="text-sm font-semibold">{title}</h3>
          <div className="flex items-center gap-2">{actions}</div>
        </div>
      )}
      <div className="p-4">{children}</div>
    </div>
  );
}

export function Badge({ children, tone = "slate" }: {
  children: ReactNode; tone?: "slate" | "green" | "red" | "amber" | "blue";
}) {
  const tones = {
    slate: "bg-slate-200/70 text-slate-600 dark:bg-slate-700/60 dark:text-slate-300",
    green: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400",
    red: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400",
    amber: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400",
    blue: "bg-accent-100 text-accent-700 dark:bg-accent-500/15 dark:text-accent-300",
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}

export function ProgressBar({ value, tone = "accent" }: {
  value: number; tone?: "accent" | "green" | "amber" | "red";
}) {
  const colors = {
    accent: "bg-accent-500", green: "bg-emerald-500",
    amber: "bg-amber-500", red: "bg-rose-500",
  };
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700/70">
      <div className={`h-full rounded-full transition-all ${colors[tone]}`}
        style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Spinner({ size = 20 }: { size?: number }) {
  return <Loader2 size={size} className="animate-spin text-slate-400" />;
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-slate-200 dark:bg-slate-800 ${className}`} />;
}

export function EmptyState({ icon, title, hint, action }: {
  icon: ReactNode; title: string; hint?: string; action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      <div className="text-slate-300 dark:text-slate-600">{icon}</div>
      <div className="text-sm font-medium text-slate-500 dark:text-slate-400">{title}</div>
      {hint && <div className="max-w-sm text-xs text-slate-400">{hint}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- modal
export function Modal({ open, onClose, title, children, wide, footer }: {
  open: boolean; onClose: () => void; title: ReactNode; children: ReactNode;
  wide?: boolean; footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-6"
      role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-slate-950/50 backdrop-blur-[2px] animate-fade-in"
        onClick={onClose} />
      <div className={`relative card w-full ${wide ? "sm:max-w-3xl" : "sm:max-w-md"}
        max-h-[92vh] flex flex-col rounded-b-none sm:rounded-b-xl animate-slide-up`}>
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <h2 className="text-sm font-semibold">{title}</h2>
          <button onClick={onClose} aria-label="Close"
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
            <X size={17} />
          </button>
        </div>
        <div className="overflow-y-auto p-5">{children}</div>
        {footer && (
          <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5 dark:border-slate-800">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function ConfirmDialog({ open, onClose, onConfirm, title, body, danger, confirmText, loading }: {
  open: boolean; onClose: () => void; onConfirm: () => void; title: string;
  body?: ReactNode; danger?: boolean; confirmText?: string; loading?: boolean;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant={danger ? "danger" : "primary"} onClick={onConfirm} loading={loading}>
            {confirmText ?? "Confirm"}
          </Button>
        </>
      }>
      <div className="text-sm text-slate-600 dark:text-slate-300">{body}</div>
    </Modal>
  );
}

// ---------------------------------------------------------------- menus
export interface MenuItem {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  divider?: boolean;
}

export function Dropdown({ trigger, items, align = "right" }: {
  trigger: ReactNode; items: MenuItem[]; align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  return (
    <div className="relative" ref={ref}>
      <div onClick={() => setOpen((o) => !o)}>{trigger}</div>
      {open && (
        <div style={{ width: 224, maxWidth: "calc(100vw - 16px)" }}
          className={`absolute z-40 mt-1 card p-1 shadow-pop animate-fade-in
          ${align === "right" ? "right-0" : "left-0"}`}>
          {items.map((it, i) =>
            it.divider ? (
              <div key={i} className="my-1 border-t border-slate-100 dark:border-slate-800" />
            ) : (
              <button key={i} disabled={it.disabled}
                onClick={() => { setOpen(false); it.onClick?.(); }}
                className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2.5 text-left text-sm
                  disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800
                  ${it.danger ? "text-rose-600 dark:text-rose-400" : ""}`}>
                {it.icon}
                {it.label}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

export function ContextMenu({ x, y, items, onClose }: {
  x: number; y: number; items: MenuItem[]; onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", esc);
    };
  }, [onClose]);
  const style: React.CSSProperties = {
    left: Math.min(x, window.innerWidth - 220),
    top: Math.min(y, window.innerHeight - items.length * 36 - 16),
  };
  return (
    <div ref={ref} style={style}
      className="fixed z-[80] min-w-[200px] card p-1 shadow-pop animate-fade-in">
      {items.map((it, i) =>
        it.divider ? (
          <div key={i} className="my-1 border-t border-slate-100 dark:border-slate-800" />
        ) : (
          <button key={i} disabled={it.disabled}
            onClick={() => { onClose(); it.onClick?.(); }}
            className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm
              disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800
              ${it.danger ? "text-rose-600 dark:text-rose-400" : ""}`}>
            {it.icon}
            {it.label}
          </button>
        ))}
    </div>
  );
}

export function Tabs({ tabs, active, onChange }: {
  tabs: { id: string; label: string; icon?: ReactNode }[];
  active: string; onChange: (id: string) => void;
}) {
  return (
    <div className="flex gap-1 overflow-x-auto rounded-xl bg-slate-200/60 p-1 dark:bg-slate-800/60">
      {tabs.map((t) => (
        <button key={t.id} onClick={() => onChange(t.id)}
          className={`flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition
            ${active === t.id
              ? "bg-white text-slate-800 shadow-sm dark:bg-slate-900 dark:text-slate-100"
              : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"}`}>
          {t.icon}
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function UsageBar({ used, total, label }: {
  used: number; total: number; label?: string;
}) {
  const pct = total > 0 ? (used / total) * 100 : 0;
  const tone = pct > 90 ? "red" : pct > 75 ? "amber" : "accent";
  return (
    <div className="space-y-1">
      {label && (
        <div className="flex justify-between text-xs text-slate-500 dark:text-slate-400">
          <span>{label}</span>
          <span>{pct.toFixed(0)}%</span>
        </div>
      )}
      <ProgressBar value={pct} tone={tone} />
    </div>
  );
}
