"use client";

import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Info, TriangleAlert, X } from "lucide-react";

export function SettingsToggle({
  id,
  label,
  description,
  checked,
  disabled = false,
  onChange,
}: {
  id?: string;
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const descriptionId = `${controlId}-description`;

  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={controlId} className="text-[14px] leading-5 font-medium text-settings-ink">
          {label}
        </label>
        {description ? (
          <p id={descriptionId} className="max-w-[512px] text-[13px] leading-[18px] text-settings-muted">
            {description}
          </p>
        ) : null}
      </div>
      <button
        id={controlId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={description ? descriptionId : undefined}
        disabled={disabled}
        title={disabled ? "Only owners and admins can change these settings." : undefined}
        onClick={() => onChange(!checked)}
        className="settings-toggle mt-0.5 inline-flex h-6 w-10 shrink-0 items-center rounded-full border-2 border-transparent disabled:cursor-not-allowed disabled:opacity-45"
      >
        <span className={`settings-toggle-knob h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-[120ms] ease-out ${checked ? "translate-x-4" : "translate-x-0"}`} />
      </button>
    </div>
  );
}

export function SettingsBanner({
  tone = "indigo",
  children,
  action,
}: {
  tone?: "amber" | "indigo";
  children: ReactNode;
  action?: ReactNode;
}) {
  const tones = tone === "amber"
    ? "border-settings-banner-amber-outline bg-settings-banner-amber text-settings-banner-amber-ink"
    : "border-settings-banner-indigo-outline bg-settings-banner-indigo text-settings-banner-indigo-ink";
  const BannerIcon = tone === "amber" ? TriangleAlert : Info;
  return (
    <div role="status" className={`settings-banner flex items-center justify-between gap-3 rounded-md border px-4 py-2 text-[13px] leading-[18px] ${tones}`}>
      <div className="flex min-w-0 items-start gap-2">
        <BannerIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <div>{children}</div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

export function SettingsActionModal({
  open,
  title,
  onClose,
  children,
  footer,
  widthClass = "max-w-[448px]",
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  widthClass?: string;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const frame = window.requestAnimationFrame(() => {
      const firstControl = dialogRef.current?.querySelector<HTMLElement>("[data-autofocus]")
        ?? dialogRef.current?.querySelector<HTMLElement>(
          "input:not(:disabled), button:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]",
        );
      (firstControl ?? dialogRef.current)?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      previousFocus?.focus();
    };
  }, [open]);

  function trapFocus(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !dialogRef.current) return;
    const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(
      "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])",
    )];
    if (focusable.length === 0) {
      event.preventDefault();
      dialogRef.current.focus();
      return;
    }
    const first = focusable[0]!;
    const last = focusable.at(-1)!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-settings-overlay p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={trapFocus}
        className={`w-full ${widthClass} overflow-hidden rounded-xl border border-settings-outline bg-settings-surface shadow-[0_24px_64px_-16px_rgba(18,19,27,0.22)]`}
      >
        <header className="flex items-center justify-between gap-4 border-b border-settings-outline px-6 py-4">
          <h2 id={titleId} className="font-title text-[16px] leading-6 font-semibold text-settings-ink">{title}</h2>
          <button type="button" aria-label="Close dialog" onClick={onClose} className="settings-action rounded-md p-1 text-settings-muted hover:bg-settings-prefix">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </header>
        <div className="flex flex-col gap-4 p-6">{children}</div>
        {footer ? <footer className="flex justify-end gap-2 border-t border-settings-outline px-6 py-4">{footer}</footer> : null}
      </section>
    </div>
  );
}

export function SettingsToast({
  message,
  onDismiss,
  duration = 4_000,
}: {
  message: string | null;
  onDismiss: () => void;
  duration?: number;
}) {
  useEffect(() => {
    if (!message) return;
    const timeout = window.setTimeout(onDismiss, duration);
    return () => window.clearTimeout(timeout);
  }, [duration, message, onDismiss]);

  if (!message) return null;
  return (
    <div role="status" aria-live="polite" className="fixed bottom-6 right-6 z-50 rounded-md border border-settings-toast-outline bg-settings-toast px-4 py-2 text-[12px] leading-4 font-medium text-settings-toast-text shadow-lg">
      {message}
    </div>
  );
}

export interface SettingsTableColumn<Row> {
  key: string;
  header: ReactNode;
  render: (row: Row) => ReactNode;
  className?: string;
}

export function SettingsDataTable<Row>({
  rows,
  columns,
  rowKey,
  emptyMessage = "No items to show.",
  footer,
}: {
  rows: readonly Row[];
  columns: readonly SettingsTableColumn<Row>[];
  rowKey: (row: Row) => string;
  emptyMessage?: string;
  footer?: ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-settings-outline bg-settings-surface">
      <table className="w-full border-collapse text-left text-[13px] leading-[18px]">
        <thead className="bg-settings-table-head text-settings-muted">
          <tr>{columns.map((column) => <th key={column.key} scope="col" className={`px-3 py-2 font-medium ${column.className ?? ""}`}>{column.header}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-settings-outline">
          {rows.length ? rows.map((row) => (
            <tr key={rowKey(row)} className="h-11 text-settings-ink">
              {columns.map((column) => <td key={column.key} className={`px-3 py-2 ${column.className ?? ""}`}>{column.render(row)}</td>)}
            </tr>
          )) : <tr><td colSpan={columns.length} className="px-3 py-8 text-center text-settings-muted">{emptyMessage}</td></tr>}
        </tbody>
      </table>
      {footer ? <div className="border-t border-settings-outline px-3 py-2 text-[12px] leading-4 text-settings-muted">{footer}</div> : null}
    </div>
  );
}

export function SettingsSegmentedControl<Value extends string>({
  label,
  idPrefix,
  value,
  options,
  onChange,
}: {
  label: string;
  idPrefix?: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  onChange: (value: Value) => void;
}) {
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const currentIndex = options.findIndex((option) => option.value === value);
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const nextIndex = (currentIndex + direction + options.length) % options.length;
    const nextValue = options[nextIndex]!.value;
    onChange(nextValue);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-value="${nextValue}"]`)?.focus();
  }
  return (
    <div role="tablist" aria-label={label} onKeyDown={handleKeyDown} className="inline-flex items-center gap-1 rounded-lg border border-settings-outline bg-settings-segment p-1">
      {options.map((option) => {
        const active = option.value === value;
        return <button key={option.value} type="button" role="tab" aria-selected={active} aria-controls={idPrefix ? `${idPrefix}-${option.value}-panel` : undefined} id={idPrefix ? `${idPrefix}-${option.value}-tab` : undefined} tabIndex={active ? 0 : -1} data-value={option.value} onClick={() => onChange(option.value)} className={`rounded-md border px-2 py-1 text-[12px] leading-4 font-medium transition-colors duration-[120ms] ease-out ${active ? "border-settings-outline bg-settings-surface text-settings-ink" : "border-transparent text-settings-muted hover:bg-settings-hover"}`}>{option.label}</button>;
      })}
    </div>
  );
}

const STATUS_CLASSES = {
  ready: "border-settings-ready-outline bg-settings-ready text-settings-ready-ink",
  indexing: "border-settings-indexing-outline bg-settings-indexing text-settings-indexing-ink",
  amber: "border-settings-banner-amber-outline bg-settings-banner-amber text-settings-banner-amber-ink",
  owner: "border-settings-outline bg-settings-sidebar text-settings-ink",
  pending: "border-settings-indexing-outline bg-settings-indexing text-settings-indexing-ink",
  expired: "border-settings-banner-amber-outline bg-settings-banner-amber text-settings-banner-amber-ink",
  revoked: "border-settings-outline bg-settings-sidebar text-settings-muted",
} as const;

export function SettingsStatusBadge({
  status,
  children,
}: {
  status: keyof typeof STATUS_CLASSES;
  children: ReactNode;
}) {
  return <span className={`inline-flex items-center rounded-full border px-2 py-1 text-[12px] leading-4 font-medium ${STATUS_CLASSES[status]}`}>{children}</span>;
}

export function SettingsDefinitionList({ children }: { children: ReactNode }) {
  return <dl className="divide-y divide-settings-outline border-t border-settings-outline">{children}</dl>;
}

export function SettingsDefinitionRow({
  label,
  children,
  className = "",
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`grid grid-cols-1 gap-1 py-2 sm:grid-cols-[200px_minmax(0,1fr)] sm:gap-4 ${className}`}>
      <dt className="text-[14px] leading-5 font-medium text-settings-ink">{label}</dt>
      <dd className="min-w-0 text-[13px] leading-[18px] text-settings-muted">{children}</dd>
    </div>
  );
}

export function SettingsConfirmByTyping({
  id,
  label,
  expected,
  value,
  onChange,
}: {
  id: string;
  label: ReactNode;
  expected: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const hintId = `${id}-hint`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[12px] leading-4 font-medium text-settings-ink">{label}</label>
      <input id={id} value={value} onChange={(event) => onChange(event.target.value)} autoComplete="off" aria-describedby={hintId} className="settings-field min-h-9 rounded-md border border-settings-outline bg-settings-surface px-2 font-rt-mono text-[12px] leading-4 text-settings-ink" />
      <p id={hintId} className="sr-only">Type {expected} exactly to enable the confirmation button.</p>
    </div>
  );
}
