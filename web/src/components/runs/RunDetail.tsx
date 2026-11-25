"use client";

import { memo, useMemo, useState } from "react";
import Link from "next/link";
import { Bar, BarChart, CartesianGrid, ReferenceLine, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import {
  ArrowLeft,
  ArrowLeftRight,
  BarChart3,
  Clock,
  FileCog,
  GanttChart,
  HeartPulse,
  Pencil,
  Repeat2,
  Scale,
  ScrollText,
  ShieldCheck,
  Timer,
  TrendingUp,
} from "lucide-react";
import { api, describeError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { describeEvent } from "@/lib/explain";
import {
  droppedJobs,
  fmtDate,
  fmtInt,
  fmtMs,
  fmtNum,
  fmtSpeed,
  fmtTick,
  KIND_LABEL,
  niceStep,
  POLICY_LABEL,
  shortId,
} from "@/lib/format";
import type { EngineEvent, Run, RunEvent, RunJob } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";
import { useWidth } from "@/lib/useWidth";
import { useLive } from "@/store/live";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, TextInput } from "@/components/ui/Fields";
import { Dot, PolicyBadge, StatusBadge, Tag } from "@/components/ui/Badges";
import { EmptyState, ErrorState, Skeleton, SkeletonCard } from "@/components/ui/Feedback";
import { KeyValue, MetricCard, PageHeader, Section } from "@/components/ui/Layout";
import { CountUp } from "@/components/ui/CountUp";
import { toast } from "@/components/ui/Toast";
import { Gantt } from "./Gantt";

const TONE_DOT = {
  neutral: "idle",
  busy: "busy",
  suspect: "suspect",
  dead: "dead",
  frozen: "frozen",
  stolen: "stolen",
  completed: "completed",
} as const;

const LatencyHistogram = memo(function LatencyHistogram({ jobs, p50, p95 }: { jobs: RunJob[]; p50?: number; p95?: number }) {
  const [ref, chartW] = useWidth();
  const { bins, width, labelEvery } = useMemo(() => {
    const lat = jobs
      .filter((j) => j.completed_ms != null && j.submitted_ms != null)
      .map((j) => Math.max(0, j.completed_ms! - j.submitted_ms));
    if (!lat.length) return { bins: [], width: 1, labelEvery: 1 };
    const max = lat.reduce((a, b) => Math.max(a, b), 1);
    const width = Math.max(1, niceStep(max, 24));
    const n = Math.max(1, Math.ceil((max + 1) / width));
    const bins = Array.from({ length: n }, (_, i) => ({ from: i * width, count: 0 }));
    for (const l of lat) bins[Math.min(n - 1, Math.floor(l / width))].count++;
    const labelEvery = [1, 2, 4, 5, 10, 20].find((k) => n / k <= 7) ?? Math.ceil(n / 6);
    return { bins, width, labelEvery };
  }, [jobs]);
  if (!bins.length) return <p className="py-10 text-center text-sm text-subtle">No completed jobs.</p>;
  return (
    <div ref={ref} className="h-[240px]" role="img" aria-label={`Latency histogram. p50 ${fmtMs(p50)}, p95 ${fmtMs(p95)}.`}>
      {chartW > 0 && (
        <BarChart width={chartW} height={240} data={bins} margin={{ top: 18, right: 12, bottom: 0, left: -12 }} barCategoryGap={1}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="from" tickFormatter={(v: number) => fmtTick(v)} tickLine={false} axisLine={false} interval={labelEvery - 1} />
          <YAxis tickLine={false} axisLine={false} width={44} allowDecimals={false} />
          <RTooltip
            cursor={{ fill: "rgb(var(--panel))" }}
            contentStyle={{
              background: "rgb(var(--elevated))",
              border: "1px solid rgb(var(--border))",
              borderRadius: 8,
              fontSize: 12,
              color: "rgb(var(--fg))",
            }}
            labelFormatter={(v) => `${fmtMs(Number(v))} – ${fmtMs(Number(v) + width)}`}
            formatter={(v) => [fmtInt(Number(v)), "Jobs"]}
          />
          <Bar dataKey="count" fill="rgb(var(--fg-2))" fillOpacity={0.55} radius={[2, 2, 0, 0]} isAnimationActive={false} />
          {p50 != null && (
            <ReferenceLine
              x={Math.min(bins.length - 1, Math.floor(p50 / width)) * width}
              stroke="rgb(var(--state-completed))"
              strokeDasharray="3 3"
              label={{ value: "p50", position: "top", fill: "rgb(var(--state-completed-text))", fontSize: 10 }}
            />
          )}
          {p95 != null && (
            <ReferenceLine
              x={Math.min(bins.length - 1, Math.floor(p95 / width)) * width}
              stroke="rgb(var(--state-suspect))"
              strokeDasharray="3 3"
              label={{ value: "p95", position: "top", fill: "rgb(var(--state-suspect-text))", fontSize: 10 }}
            />
          )}
        </BarChart>
      )}
    </div>
  );
});

function ignoredSummary(duplicates: number, late = 0) {
  const parts = [duplicates ? `${fmtInt(duplicates)} duplicate ${duplicates === 1 ? "result" : "results"}` : "", late ? `${fmtInt(late)} late ${late === 1 ? "message" : "messages"}` : ""].filter(Boolean);
  return parts.length ? `exactly once; ignored ${parts.join(", ")}` : "exactly once";
}

function EventTimeline({ events }: { events: RunEvent[] }) {
  const items = events
    .map((e) => ({ e, d: describeEvent({ type: e.type, t: e.t_ms, ...e.payload } as EngineEvent) }))
    .filter((x) => x.d);
  if (!items.length) return <p className="py-8 text-center text-sm text-subtle">No notable events in this run.</p>;
  return (
    <ol className="relative max-h-[420px] overflow-y-auto pl-1">
      {items.map(({ e, d }) => (
        <li key={e.id} className="relative flex gap-3 pb-3 last:pb-0">
          <span className="w-14 shrink-0 pt-px text-right num text-2xs text-subtle">{fmtMs(e.t_ms)}</span>
          <span className="relative flex w-2 shrink-0 justify-center">
            <span className="absolute bottom-[-12px] top-3 w-px bg-border" aria-hidden />
            <Dot state={TONE_DOT[d!.tone]} className="relative mt-[5px]" />
          </span>
          <span className="min-w-0 flex-1 text-[13px] leading-snug text-fg-2">{d!.text}</span>
        </li>
      ))}
    </ol>
  );
}

function ConfigSummary({ run }: { run: Run }) {
  const c = run.config;
  const w = c.workload;
  return (
    <div className="space-y-5">
      <KeyValue
        items={[
          { k: "Policy", v: POLICY_LABEL[c.policy] },
          { k: "Workers", v: <span className="num">{c.workers.length}</span> },
          { k: "Job kind", v: KIND_LABEL[w.kind] },
          { k: "Jobs", v: <span className="num">{fmtInt(w.count)}</span> },
          { k: "Size distribution", v: w.size_dist },
          { k: "Mean size", v: <span className="num">{w.mean_units} units</span> },
          { k: "Arrival", v: w.arrival === "stream" ? `stream, ${w.rate} jobs/s` : "burst" },
          { k: "Seed", v: <span className="num">{w.seed}</span> },
          { k: "Heartbeat", v: <span className="num">{c.heartbeat_ms} ms</span> },
          { k: "Timeout", v: <span className="num">{fmtInt(c.timeout_ms)} ms</span> },
          { k: "Auto-restart", v: c.auto_restart ? "On" : "Off" },
          { k: "Checksum", v: <span className="font-mono text-xs">{run.metrics?.checksum ?? "–"}</span> },
        ]}
      />
      <div>
        <p className="label mb-2">Worker speeds</p>
        <div className="flex flex-wrap gap-1.5">
          {c.workers.map((wk, i) => (
            <Tag key={i}>
              W{i + 1} {fmtSpeed(wk.speed)}
            </Tag>
          ))}
        </div>
      </div>
      {c.faults.length > 0 && (
        <div>
          <p className="label mb-2">Scheduled faults</p>
          <ul className="space-y-1 text-[13px] text-fg-2">
            {c.faults.map((f, i) => (
              <li key={i}>
                <span className="num">{fmtMs(f.at_ms)}</span>: {f.action === "kill" ? "kill" : "freeze"} {f.worker}
                {f.seconds ? ` for ${f.seconds} s` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function RenameDialog({ run, open, onClose, onSaved }: { run: Run; open: boolean; onClose: () => void; onSaved: (r: Run) => void }) {
  const [name, setName] = useState(run.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const save = async () => {
    const v = name.trim();
    if (!v) return setError("Name cannot be empty.");
    setSaving(true);
    try {
      const r = await api.renameRun(run.id, v);
      onSaved(r);
      toast.success("Run renamed");
      onClose();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Rename run"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Name" htmlFor="rename" error={error}>
          <TextInput
            id="rename"
            data-autofocus
            value={name}
            maxLength={80}
            onChange={(e) => {
              setName(e.target.value);
              setError(undefined);
            }}
          />
        </Field>
      </form>
    </Dialog>
  );
}

export function RunDetail({ id }: { id: string }) {
  const runSeq = useLive((s) => (s.finished?.run_id === id ? s.runSeq : 0));
  const { data, error, loading, reload } = useAsync(
    () => Promise.all([api.getRun(id), api.runJobs(id), api.runEvents(id)]),
    [id, runSeq],
  );
  const [renamed, setRenamed] = useState<Run | null>(null);
  const [renaming, setRenaming] = useState(false);

  const back = (
    <Link href="/runs" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
      <ArrowLeft className="h-4 w-4" aria-hidden /> All runs
    </Link>
  );

  if (error && !data) {
    return (
      <>
        {back}
        <div className="card">
          <ErrorState error={error} onRetry={reload} />
        </div>
      </>
    );
  }

  if (!data) {
    return (
      <>
        {back}
        <div className="mb-6 flex items-center gap-3" aria-busy="true">
          <Skeleton className="h-10 w-10 rounded-lg" />
          <div className="space-y-2">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-3 w-64" />
          </div>
        </div>
        <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <SkeletonCard key={i} lines={1} />
          ))}
        </div>
        <SkeletonCard lines={6} />
      </>
    );
  }

  const [fetched, jobs, events] = data;
  const run = renamed && renamed.id === fetched.id ? { ...fetched, name: renamed.name } : fetched;
  const m = run.metrics;
  const workers = run.workers ?? [];

  return (
    <div className={cn(loading && "opacity-90")}>
      {back}
      <PageHeader
        icon={<GanttChart className="h-5 w-5" />}
        title={
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <span className="truncate">{run.name}</span>
            <IconButton label="Rename run" size="sm" onClick={() => setRenaming(true)}>
              <Pencil className="h-3.5 w-3.5" />
            </IconButton>
          </span>
        }
        description={`Started ${fmtDate(run.created_at)}${run.finished_at ? `, finished ${fmtDate(run.finished_at)}` : ""}`}
        meta={
          <>
            <StatusBadge status={run.status} />
            <PolicyBadge policy={run.policy} />
            <Tag className="font-mono font-normal">{shortId(run.id)}</Tag>
            {run.source === "experiment" && run.experiment_id ? (
              <Link href={`/experiments/${run.experiment_id}`} className="text-xs text-muted underline underline-offset-2 hover:text-fg">
                From an experiment
              </Link>
            ) : run.source === "experiment" ? (
              <Tag>experiment</Tag>
            ) : null}
          </>
        }
      />
      <RenameDialog key={String(renaming)} run={run} open={renaming} onClose={() => setRenaming(false)} onSaved={setRenamed} />

      {!m ? (
        <div className="card mb-5">
          <EmptyState
            icon={<BarChart3 className="h-5 w-5" />}
            title={run.status === "running" ? "Run in progress" : "No metrics recorded"}
            body={run.status === "running" ? "Metrics appear when the run finishes. Watch it on the Live page." : "This run ended before metrics were written."}
          />
        </div>
      ) : (
        <div className="mb-5 grid grid-cols-2 gap-3 stagger md:grid-cols-4">
          <MetricCard icon={<Clock className="h-3.5 w-3.5" />} label="Makespan" value={<CountUp value={m.makespan_ms} format={fmtMs} />} sub="first submit to last completion" />
          <MetricCard icon={<TrendingUp className="h-3.5 w-3.5" />} label="Throughput" value={<CountUp value={m.throughput_jps} format={(n) => `${fmtNum(n, 1)}/s`} />} sub={`${fmtInt(m.completed)} jobs completed`} />
          <MetricCard icon={<Timer className="h-3.5 w-3.5" />} label="p95 latency" value={fmtMs(m.latency_ms.p95)} sub={`p50 ${fmtMs(m.latency_ms.p50)} · p99 ${fmtMs(m.latency_ms.p99)}`} />
          <MetricCard icon={<Scale className="h-3.5 w-3.5" />} label="Imbalance" value={fmtNum(m.imbalance, 2)} sub="max ÷ mean busy time (1.00 = perfect)" />
          {run.status === "stopped" ? (
            <MetricCard icon={<ShieldCheck className="h-3.5 w-3.5" />} label="Not run" value={fmtInt(droppedJobs(m))} sub="dropped when the run was stopped" />
          ) : (
            <MetricCard icon={<ShieldCheck className="h-3.5 w-3.5" />} label="Lost jobs" tone={m.lost === 0 ? "good" : "bad"} value={<span className={m.lost === 0 ? "text-state-text-completed" : "text-state-text-dead"}>{fmtInt(m.lost)}</span>} sub={ignoredSummary(m.duplicates, m.late_ignored)} />
          )}
          <MetricCard icon={<Repeat2 className="h-3.5 w-3.5" />} label="Reassigned" value={fmtInt(m.reassigned)} sub={`after ${fmtInt(m.failures)} worker failures`} />
          <MetricCard icon={<ArrowLeftRight className="h-3.5 w-3.5" />} label="Steals" value={fmtInt(m.steals)} sub={`${fmtInt(m.stolen_jobs)} jobs moved`} />
          <MetricCard
            icon={<HeartPulse className="h-3.5 w-3.5" />}
            label="Detection / recovery"
            value={m.detection_ms ? `${fmtMs(m.detection_ms.mean)}` : "–"}
            sub={m.recovery_ms ? `recovered in ${fmtMs(m.recovery_ms.mean)}` : "no failures"}
          />
        </div>
      )}

      <Section
        title="Worker timeline"
        description="Each bar is one job on the worker that finished it. Hover a bar for details."
        icon={<GanttChart className="h-4 w-4" />}
        className="mb-5"
        bodyClassName="px-0 pb-3 pt-4"
      >
        {workers.length && jobs.length ? (
          <Gantt jobs={jobs} workers={workers} />
        ) : (
          <p className="py-8 text-center text-sm text-subtle">No job data stored for this run.</p>
        )}
      </Section>

      <div className="mb-5 grid min-w-0 gap-5 lg:grid-cols-2">
        <Section title="Latency" description="Time from submit to completion, per job" icon={<BarChart3 className="h-4 w-4" />} bodyClassName="px-2 pb-2 pt-3">
          <LatencyHistogram jobs={jobs} p50={m?.latency_ms.p50} p95={m?.latency_ms.p95} />
        </Section>
        <Section title="Events" description="Failures, steals and restarts in order" icon={<ScrollText className="h-4 w-4" />}>
          <EventTimeline events={events} />
        </Section>
      </div>

      <Section title="Configuration" icon={<FileCog className="h-4 w-4" />}>
        <ConfigSummary run={run} />
      </Section>
    </div>
  );
}
