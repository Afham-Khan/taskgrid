import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export function PageHeader({
  icon,
  title,
  description,
  actions,
  meta,
}: {
  icon: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <header className="mb-6 flex flex-col gap-4 animate-enter sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 items-start gap-3.5">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-fg shadow-card">
          {icon}
        </div>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-[-0.01em] text-fg">{title}</h1>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
          {meta && <div className="mt-2 flex flex-wrap items-center gap-2">{meta}</div>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Section({
  title,
  icon,
  description,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title: ReactNode;
  icon?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("card min-w-0", className)}>
      <div className="flex min-h-[52px] items-center gap-3 border-b border-border px-4 py-2.5">
        {icon && <span className="text-muted">{icon}</span>}
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-fg">{title}</h2>
          {description && <p className="text-xs text-muted">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      <div className={cn("p-4", bodyClassName)}>{children}</div>
    </section>
  );
}

export function MetricCard({
  icon,
  label,
  value,
  sub,
  tone,
  className,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: "good" | "warn" | "bad" | "brand";
  className?: string;
}) {
  return (
    <div className={cn("card min-w-0 p-3.5", className)}>
      <div className="flex items-center gap-2 text-muted">
        <span
          className={cn(
            "flex h-6 w-6 items-center justify-center rounded border border-border bg-panel",
            tone === "good" && "border-state-completed/30 bg-state-completed/10 text-state-text-completed",
            tone === "warn" && "border-state-suspect/30 bg-state-suspect/10 text-state-text-suspect",
            tone === "bad" && "border-state-dead/30 bg-state-dead/10 text-state-text-dead",
            tone === "brand" && "border-brand/40 bg-brand/15 text-brand-text",
          )}
          aria-hidden
        >
          {icon}
        </span>
        <span className="truncate text-xs font-medium">{label}</span>
      </div>
      <div className="mt-2.5 truncate font-mono text-[22px] font-medium leading-none tracking-[-0.02em] text-fg">{value}</div>
      {sub && <div className="mt-1.5 truncate text-xs text-muted">{sub}</div>}
    </div>
  );
}

export function KeyValue({ items, className }: { items: { k: string; v: ReactNode }[]; className?: string }) {
  return (
    <dl className={cn("grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2", className)}>
      {items.map((it) => (
        <div key={it.k} className="flex min-w-0 items-baseline justify-between gap-3 border-b border-border/60 pb-2">
          <dt className="shrink-0 text-[13px] text-muted">{it.k}</dt>
          <dd className="min-w-0 truncate text-right text-[13px] text-fg">{it.v}</dd>
        </div>
      ))}
    </dl>
  );
}
