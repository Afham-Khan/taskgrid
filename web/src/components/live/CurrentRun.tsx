"use client";

import type { ReactNode } from "react";
import { FileCog } from "lucide-react";
import { cn } from "@/lib/cn";
import { fmtInt, fmtSpeed, fmtTick, KIND_LABEL, POLICY_LABEL } from "@/lib/format";
import type { RunConfig } from "@/lib/types";
import { useLive } from "@/store/live";
import { PolicyBadge, Tag } from "@/components/ui/Badges";
import { Skeleton } from "@/components/ui/Feedback";

const SIZE_LABEL = { fixed: "fixed size", uniform: "uniform sizes", skewed: "skewed sizes" } as const;

function Item({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0 px-4 py-3", className)}>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 text-[13px] leading-5 text-fg">{children}</dd>
    </div>
  );
}

function Details({ c }: { c: RunConfig }) {
  const w = c.workload;
  return (
    <dl className="grid grid-flow-row-dense grid-cols-2 gap-px bg-border xl:grid-flow-row xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1.5fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] [&>*]:bg-surface">
      <Item label="Policy">
        <PolicyBadge policy={c.policy} />
      </Item>
      <Item label={`Started with ${c.workers.length} ${c.workers.length === 1 ? "worker" : "workers"}`} className="col-span-2 xl:col-span-1">
        <span className="flex flex-wrap gap-1">
          {c.workers.map((wk, i) => (
            <Tag key={i} className={cn(wk.speed < 1 && "text-state-text-suspect")}>
              <span className="mr-1 font-mono font-normal text-muted">W{i + 1}</span>
              {fmtSpeed(wk.speed)}
            </Tag>
          ))}
        </span>
      </Item>
      <Item label="Workload">
        <span className="num">{fmtInt(w.count)}</span> {KIND_LABEL[w.kind].toLowerCase()} jobs
        <span className="block text-muted">
          {SIZE_LABEL[w.size_dist]}, mean <span className="num">{w.mean_units}</span> units,{" "}
          {w.arrival === "stream" ? (
            <>
              stream of <span className="num">{fmtInt(w.rate ?? 0)}</span>/s
            </>
          ) : (
            "burst"
          )}
        </span>
      </Item>
      <Item label="Fault tolerance">
        Heartbeat <span className="num">{fmtTick(c.heartbeat_ms)}</span>
        <span className="block text-muted">
          Timeout <span className="num">{fmtTick(c.timeout_ms)}</span>, auto-restart {c.auto_restart ? "on" : "off"}
        </span>
      </Item>
      <Item label="Scheduled faults">
        {c.faults.length ? (
          <ul>
            {c.faults.map((f, i) => (
              <li key={i}>
                At <span className="num">{fmtTick(f.at_ms)}</span>: {f.action === "kill" ? "kill" : "freeze"}{" "}
                <span className="font-mono text-xs">{f.worker}</span>
                {f.seconds ? ` for ${f.seconds} s` : ""}
              </li>
            ))}
          </ul>
        ) : (
          <span className="text-muted">None</span>
        )}
      </Item>
    </dl>
  );
}

/** Read-only summary of the active run's config; replaces the setup form while the engine is busy. */
export function CurrentRun() {
  const runId = useLive((s) => s.run?.run_id);
  const policy = useLive((s) => s.run?.policy);
  const info = useLive((s) => (s.runConfig && s.runConfig.run_id === s.run?.run_id ? s.runConfig : null));
  if (!runId) return null;
  return (
    <section aria-labelledby="current-run-title" className="card min-w-0 overflow-hidden">
      <div className="flex items-center gap-2.5 border-b border-border px-4 py-2.5">
        <FileCog className="h-4 w-4 text-muted" aria-hidden />
        <h2 id="current-run-title" className="text-sm font-semibold text-fg">
          Current run
        </h2>
        <span className="ml-auto truncate text-xs text-muted">Setup returns when the run ends</span>
      </div>
      {info ? (
        <Details c={info.config} />
      ) : (
        <div className="grid gap-4 p-4 sm:grid-cols-3" aria-busy="true" aria-label={policy ? `Loading ${POLICY_LABEL[policy]} run settings` : "Loading run settings"}>
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      )}
    </section>
  );
}
