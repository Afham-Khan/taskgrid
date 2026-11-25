"use client";

import { memo } from "react";
import Link from "next/link";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import {
  ArrowLeftRight,
  ArrowRight,
  Clock,
  Gauge,
  Inbox,
  ListChecks,
  Repeat2,
  ScrollText,
  ShieldCheck,
  Timer,
  TrendingUp,
  X,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { droppedJobs, fmtClock, fmtInt, fmtMs, fmtNum, niceTicks } from "@/lib/format";
import { useLive } from "@/store/live";
import { Dot, STATE_DOT } from "@/components/ui/Badges";
import { EmptyState } from "@/components/ui/Feedback";
import { Section } from "@/components/ui/Layout";
import { IconButton } from "@/components/ui/Button";
import { TileRow } from "./Tiles";

function Kpi({
  icon,
  label,
  children,
  sub,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
  sub?: React.ReactNode;
  tone?: "good" | "brand";
}) {
  return (
    <div className="min-w-0 px-4 py-3">
      <div className="flex items-center gap-1.5 text-xs text-muted">
        <span
          className={cn(
            "flex h-5 w-5 items-center justify-center rounded",
            tone === "good" ? "text-state-text-completed" : tone === "brand" ? "text-brand-text" : "text-subtle",
          )}
          aria-hidden
        >
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-1.5 truncate num text-xl font-medium leading-tight tracking-[-0.02em] text-fg">{children}</div>
      {sub && <div className="mt-1 truncate text-xs text-muted">{sub}</div>}
    </div>
  );
}

export function KpiStrip() {
  const run = useLive((s) => s.run);
  const finished = useLive((s) => s.finished);
  if (!run) return null;
  const t = run.totals;
  const pct = t.total ? t.completed / t.total : 0;
  const liveLost = Math.max(0, t.total - t.pending - t.queued - t.running - t.completed);
  const active = run.status === "running" || run.status === "starting";
  const stopped = run.status === "stopped";
  const final = finished?.run_id === run.run_id ? finished.metrics : null;
  const lost = final ? (stopped ? droppedJobs(final) : final.lost) : liveLost;
  return (
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border shadow-card sm:grid-cols-4 min-[1700px]:grid-cols-7 [&>*]:bg-surface">
      <div className="order-first col-span-2 min-w-0 min-[1700px]:order-none min-[1700px]:col-span-1">
        <Kpi
          icon={<ListChecks className="h-3.5 w-3.5" />}
          label="Completed"
          sub={
            <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-panel">
              <span
                className="block h-full origin-left rounded-full bg-state-completed transition-transform duration-300 ease-out"
                style={{ transform: `scaleX(${pct})` }}
              />
            </span>
          }
        >
          {fmtInt(t.completed)}
          <span className="text-sm text-muted"> / {fmtInt(t.total)}</span>
        </Kpi>
      </div>
      <Kpi icon={<Clock className="h-3.5 w-3.5" />} label="Elapsed" tone={active ? "brand" : undefined}>
        {fmtClock(run.elapsed_ms)}
      </Kpi>
      <Kpi icon={<TrendingUp className="h-3.5 w-3.5" />} label="Throughput" sub="jobs per second">
        {fmtNum(run.throughput_jps, 1)}
      </Kpi>
      <Kpi icon={<Timer className="h-3.5 w-3.5" />} label="p95 latency" sub={`p50 ${fmtMs(run.latency_ms.p50)}`}>
        {fmtMs(run.latency_ms.p95)}
      </Kpi>
      <Kpi icon={<Repeat2 className="h-3.5 w-3.5" />} label="Reassigned" sub={`${fmtInt(t.failures)} worker failures`}>
        {fmtInt(t.reassigned)}
      </Kpi>
      <Kpi icon={<ArrowLeftRight className="h-3.5 w-3.5" />} label="Steals" sub={t.duplicates ? `${t.duplicates} duplicate results ignored` : "idle workers helping"}>
        {fmtInt(t.steals)}
      </Kpi>
      {stopped ? (
        <Kpi icon={<ShieldCheck className="h-3.5 w-3.5" />} label="Not run" sub="dropped when the run was stopped">
          {fmtInt(lost)}
        </Kpi>
      ) : (
        <Kpi
          icon={<ShieldCheck className="h-3.5 w-3.5" />}
          label="Lost jobs"
          tone={lost === 0 ? "good" : undefined}
          sub={lost === 0 ? "every job accounted for" : "jobs unaccounted for"}
        >
          <span className={lost === 0 ? "text-state-text-completed" : "text-state-text-dead"}>{fmtInt(lost)} lost</span>
        </Kpi>
      )}
    </div>
  );
}

export function GlobalQueue() {
  const items = useLive((s) => s.globalQueue);
  const len = useLive((s) => s.globalQueueLen);
  const pending = useLive((s) => s.run?.totals.pending ?? 0);
  const stolen = useLive((s) => s.stolen);
  const policy = useLive((s) => s.run?.policy);
  return (
    <div className="card flex min-w-0 flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
      <div className="flex shrink-0 items-center gap-2">
        <Inbox className="h-4 w-4 text-muted" aria-hidden />
        <span className="text-sm font-semibold text-fg">Global queue</span>
        <span className="num text-sm text-muted">{fmtInt(len)}</span>
        {policy === "least_loaded" && len > 0 && <span className="text-xs text-muted">waiting for a free slot</span>}
      </div>
      <TileRow
        className="min-w-0 flex-1"
        items={items}
        total={len}
        stolen={stolen}
        empty={pending ? `Empty. ${fmtInt(pending)} jobs have not arrived yet.` : "Empty. Every job is with a worker."}
      />
      <div className="hidden shrink-0 items-center gap-3 text-2xs text-muted lg:flex" aria-hidden>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-3 rounded-[2px] border border-fg/15 bg-fg/[0.09]" /> queued
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-3 rounded-[2px] border border-state-stolen/60 bg-state-stolen/35" /> stolen
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className={cn("h-2 w-3 rounded-[2px]", STATE_DOT.busy)} /> running
        </span>
      </div>
    </div>
  );
}

export const ThroughputChart = memo(function ThroughputChart() {
  const data = useLive((s) => s.throughput);
  const avg = useLive((s) => s.run?.throughput_jps ?? 0);
  const has = data.length > 1;
  return (
    <Section
      title="Throughput"
      description="Jobs finished per second, last 30 s"
      icon={<Gauge className="h-4 w-4" />}
      actions={
        <span className="inline-flex items-center gap-1.5 text-xs text-muted">
          <span className="h-px w-4 border-t border-dashed border-fg-2" aria-hidden /> average {fmtNum(avg, 1)}
        </span>
      }
      bodyClassName="px-2 pb-2 pt-3"
    >
      <div className="h-[200px]" role="img" aria-label={`Throughput chart. Average ${fmtNum(avg, 1)} jobs per second.`}>
        {has ? (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 6, right: 12, bottom: 0, left: -12 }}>
              <CartesianGrid vertical={false} strokeDasharray="0" />
              <XAxis
                dataKey="t"
                type="number"
                domain={[data[0].t, data[data.length - 1].t]}
                ticks={niceTicks(data[0].t, data[data.length - 1].t, 6, 1000)}
                tickFormatter={(v: number) => `${Math.round(v / 1000)} s`}
                tickLine={false}
                axisLine={false}
                interval={0}
              />
              <YAxis tickLine={false} axisLine={false} width={44} allowDecimals={false} />
              <RTooltip
                cursor={{ stroke: "rgb(var(--border-strong))" }}
                contentStyle={{
                  background: "rgb(var(--elevated))",
                  border: "1px solid rgb(var(--border))",
                  borderRadius: 8,
                  fontSize: 12,
                  color: "rgb(var(--fg))",
                }}
                labelFormatter={(v) => fmtClock(Number(v))}
                formatter={(v) => [`${fmtNum(Number(v), 1)} jobs/s`, "Throughput"]}
              />
              <ReferenceLine y={avg} stroke="rgb(var(--fg-2))" strokeDasharray="4 4" strokeWidth={1} />
              <Area
                type="monotone"
                dataKey="jps"
                stroke="rgb(var(--state-busy))"
                strokeWidth={2}
                fill="rgb(var(--state-busy))"
                fillOpacity={0.14}
                isAnimationActive={false}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-subtle">Collecting samples…</div>
        )}
      </div>
    </Section>
  );
});

const TONE_DOT = {
  neutral: "idle",
  busy: "busy",
  suspect: "suspect",
  dead: "dead",
  frozen: "frozen",
  stolen: "stolen",
  completed: "completed",
} as const;

export const ActivityFeed = memo(function ActivityFeed() {
  const feed = useLive((s) => s.feed);
  return (
    <Section title="Activity" description="Notable events, newest first" icon={<ScrollText className="h-4 w-4" />} bodyClassName="p-0">
      {feed.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-subtle">Worker failures, steals and restarts appear here.</p>
      ) : (
        <ol role="log" aria-label="Activity" className="max-h-[300px] overflow-y-auto py-1.5">
          {feed.map((f) => (
            <li key={f.id} className="flex items-start gap-3 px-4 py-1.5 animate-fade">
              <span className="w-12 shrink-0 pt-px num text-2xs text-subtle">{fmtClock(f.t)}</span>
              <Dot state={TONE_DOT[f.tone]} className="mt-[5px]" />
              <span className="min-w-0 flex-1 text-[13px] leading-snug text-fg-2">{f.text}</span>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
});

export function RunSummary() {
  const finished = useLive((s) => s.finished);
  const dismiss = useLive((s) => s.dismissFinished);
  if (!finished) return null;
  const m = finished.metrics;
  const ok = finished.status === "completed";
  const stopped = finished.status === "stopped";
  return (
    <section aria-label="Run result" className="card animate-enter">
      <div className="flex flex-wrap items-start gap-3 p-4">
        <span
          className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border",
            ok
              ? "border-state-completed/30 bg-state-completed/10 text-state-text-completed"
              : "border-border bg-panel text-muted",
          )}
          aria-hidden
        >
          <ShieldCheck className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0 flex-1 basis-56">
          <h2 className="text-[15px] font-semibold text-fg">
            {finished.name} {ok ? "completed" : finished.status}
            {m && <span className="font-normal text-muted"> in {fmtMs(m.makespan_ms)}</span>}
          </h2>
          <p className="mt-0.5 text-sm text-muted">
            {m && stopped
              ? `${fmtInt(m.completed)} jobs finished before the stop; the other ${fmtInt(droppedJobs(m))} were dropped, not lost.`
              : m
              ? `${fmtInt(m.completed)} jobs, ${fmtInt(m.lost)} lost, ${fmtInt(m.reassigned)} reassigned after ${fmtInt(m.failures)} ${m.failures === 1 ? "failure" : "failures"}.`
              : finished.status === "failed"
                ? "It ended without results, for example because the API restarted while it was running."
                : "No metrics were recorded."}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Link
            href={`/runs/${finished.run_id}`}
            className="inline-flex h-9 items-center gap-1.5 rounded bg-primary px-3.5 text-sm font-medium text-primary-fg transition-colors hover:bg-primary-hover"
          >
            View run details <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
          <IconButton label="Dismiss result" onClick={dismiss}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>
      </div>
      {m && (
        <dl className="grid grid-cols-3 gap-3 border-t border-border px-4 py-3 sm:grid-cols-5">
          {[
            ["Throughput", `${fmtNum(m.throughput_jps, 1)}/s`],
            ["p95 latency", fmtMs(m.latency_ms.p95)],
            ["Imbalance", fmtNum(m.imbalance, 2)],
            ["Steals", fmtInt(m.steals)],
            stopped ? ["Not run", fmtInt(droppedJobs(m))] : ["Lost", fmtInt(m.lost)],
          ].map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-2xs text-muted">{k}</dt>
              <dd className={cn("truncate num text-sm text-fg", k === "Lost" && m.lost === 0 && "text-state-text-completed")}>{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

export function LiveEmpty({ onDemo, starting, disabled, note }: { onDemo: () => void; starting: boolean; disabled: boolean; note: string }) {
  return (
    <div className="card">
      <EmptyState
        icon={<Gauge className="h-5 w-5" />}
        title="No run in progress"
        body={
          <>
            TaskGrid hands CPU-heavy jobs to worker processes of different speeds and balances the load between them.
            <br />
            Kill or freeze a worker mid-run and watch its jobs move to the others, with none lost.
          </>
        }
        action={
          <button
            type="button"
            onClick={onDemo}
            disabled={disabled || starting}
            className="inline-flex h-9 items-center gap-2 rounded bg-primary px-4 text-sm font-medium text-primary-fg transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {starting ? "Starting…" : "Start quick demo"}
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </button>
        }
      />
      <p className="border-t border-border px-4 py-3 text-center text-xs text-muted">
        {note}
      </p>
    </div>
  );
}
