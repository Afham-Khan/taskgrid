"use client";

import { memo } from "react";
import { cn } from "@/lib/cn";
import { fmtInt, KIND_LABEL } from "@/lib/format";
import type { QueueItem } from "@/lib/types";

/** Tile width grows with job size (sqrt scale) so big jobs stand out in a queue. */
export function tileWidth(units: number) {
  return Math.round(Math.min(30, 5 + Math.sqrt(units) * 1.9));
}

export const JobTile = memo(function JobTile({ item, stolen }: { item: QueueItem; stolen?: boolean }) {
  return (
    <span
      title={`#${item.id} · ${KIND_LABEL[item.kind]} · ${item.units} units${stolen ? " · stolen" : ""}`}
      style={{ width: tileWidth(item.units) }}
      className={cn(
        "inline-block h-2.5 shrink-0 rounded-[2px] border transition-colors duration-300",
        stolen ? "border-state-stolen/60 bg-state-stolen/35" : "border-fg/15 bg-fg/[0.09]",
      )}
    />
  );
});

export function TileRow({
  items,
  total,
  stolen,
  empty,
  className,
}: {
  items: QueueItem[];
  total: number;
  stolen?: Record<number, true>;
  empty: string;
  className?: string;
}) {
  if (!total) return <p className={cn("text-xs text-subtle", className)}>{empty}</p>;
  return (
    <div className={cn("flex flex-wrap items-center gap-[3px]", className)} aria-label={`${total} jobs queued`}>
      {items.map((it) => (
        <JobTile key={it.id} item={it} stolen={!!stolen?.[it.id]} />
      ))}
      {total > items.length && (
        <span className="ml-1 font-mono text-2xs text-muted">+{fmtInt(total - items.length)}</span>
      )}
    </div>
  );
}
