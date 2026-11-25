"use client";

import type { ReactNode } from "react";
import { AlertTriangle, CloudOff, Info, Lock, RefreshCw } from "lucide-react";
import { cn } from "@/lib/cn";
import { ApiError, describeError } from "@/lib/api";
import { Button } from "./Button";

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded bg-panel", className)} aria-hidden />;
}

export function SkeletonCard({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div className={cn("card p-4", className)} aria-busy="true" aria-label="Loading">
      <Skeleton className="mb-3 h-4 w-1/3" />
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cn("mb-2 h-3", i % 2 ? "w-2/3" : "w-5/6")} />
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  body,
  action,
  className,
}: {
  icon: ReactNode;
  title: string;
  body?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center px-6 py-12 text-center", className)}>
      <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-panel text-muted">
        {icon}
      </div>
      <h3 className="text-[15px] font-semibold text-fg">{title}</h3>
      {body && <div className="mt-1.5 max-w-md text-sm leading-relaxed text-muted">{body}</div>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** Backend offline, 409 engine busy, 404, or anything else, each with a clear sentence. */
export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  const e = error instanceof ApiError ? error : null;
  const offline = !e || e.offline;
  const busy = e?.code === "engine_busy";
  const notFound = e?.status === 404;
  const icon = offline ? <CloudOff className="h-5 w-5" /> : busy ? <Lock className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />;
  const title = offline && !e ? "Something went wrong" : offline ? "Backend offline" : busy ? "Engine busy" : notFound ? "Not found" : "Request failed";
  return (
    <EmptyState
      className={className}
      icon={icon}
      title={title}
      body={describeError(error)}
      action={
        onRetry && !notFound ? (
          <Button size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={onRetry}>
            Try again
          </Button>
        ) : undefined
      }
    />
  );
}

export function InlineAlert({
  tone = "warn",
  children,
  action,
  className,
}: {
  tone?: "warn" | "error" | "info";
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2.5 rounded-md border px-3 py-2.5 text-[13px] leading-snug",
        className,
        tone === "error" && "border-state-dead/30 bg-state-dead/[0.06] text-fg",
        tone === "warn" && "border-state-suspect/30 bg-state-suspect/[0.07] text-fg",
        tone === "info" && "border-border bg-panel text-fg-2",
      )}
    >
      {tone === "info" ? (
        <Info className="mt-px h-4 w-4 shrink-0 text-muted" aria-hidden />
      ) : (
        <AlertTriangle
          className={cn("mt-px h-4 w-4 shrink-0", tone === "error" ? "text-state-text-dead" : "text-state-text-suspect")}
          aria-hidden
        />
      )}
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}
