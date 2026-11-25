"use client";

import { useEffect, useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/cn";

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
  className,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
  htmlFor?: string;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <label htmlFor={htmlFor} className="mb-1.5 block text-xs font-medium text-fg-2">
        {label}
      </label>
      {children}
      {error ? (
        <p className="mt-1 text-xs text-state-text-dead">{error}</p>
      ) : hint ? (
        <p className="mt-1 text-xs text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

export const inputClass =
  "h-9 w-full rounded border border-border bg-surface px-3 text-sm text-fg placeholder:text-subtle transition-colors duration-150 hover:border-border-strong focus:border-border-strong focus:outline-none focus-visible:outline-2 focus-visible:outline-focus";

export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(inputClass, className)} {...rest} />;
}

/** Number input with stepper buttons. Commits on blur/Enter and clamps to [min, max]. */
export function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix,
  hint,
  className,
  decimals = 0,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  hint?: ReactNode;
  className?: string;
  decimals?: number;
}) {
  const id = useId();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const clamp = (n: number) => Math.min(max, Math.max(min, +n.toFixed(decimals)));
  const commit = () => {
    const n = Number(draft);
    if (Number.isFinite(n)) onChange(clamp(n));
    else setDraft(String(value));
  };
  return (
    <Field label={label} hint={hint} htmlFor={id} className={className}>
      <div className="flex h-9 items-stretch overflow-hidden rounded border border-border bg-surface transition-colors hover:border-border-strong focus-within:border-border-strong">
        <button
          type="button"
          aria-label={`Decrease ${label}`}
          onClick={() => onChange(clamp(value - step))}
          disabled={value <= min}
          className="flex w-8 shrink-0 items-center justify-center text-muted hover:bg-panel hover:text-fg disabled:opacity-40"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <input
          id={id}
          inputMode={decimals ? "decimal" : "numeric"}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && commit()}
          className="min-w-0 flex-1 bg-transparent text-center font-mono text-sm text-fg focus:outline-none"
        />
        {suffix && <span className="flex items-center pr-1 text-xs text-muted">{suffix}</span>}
        <button
          type="button"
          aria-label={`Increase ${label}`}
          onClick={() => onChange(clamp(value + step))}
          disabled={value >= max}
          className="flex w-8 shrink-0 items-center justify-center text-muted hover:bg-panel hover:text-fg disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
    </Field>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  description?: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <label htmlFor={id} className="block text-xs font-medium text-fg-2">
          {label}
        </label>
        {description && <p className="mt-0.5 text-xs text-muted">{description}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-200",
          checked ? "border-transparent bg-primary" : "border-border-strong bg-panel",
        )}
      >
        <span
          className={cn(
            "inline-block h-3.5 w-3.5 rounded-full shadow-card transition-transform duration-200 ease-out",
            checked ? "translate-x-[18px] bg-primary-fg" : "translate-x-[2px] bg-surface",
          )}
        />
      </button>
    </div>
  );
}

export function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs font-medium transition-colors duration-150",
        active ? "border-primary bg-primary text-primary-fg" : "border-border bg-surface text-fg-2 hover:border-border-strong hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}
