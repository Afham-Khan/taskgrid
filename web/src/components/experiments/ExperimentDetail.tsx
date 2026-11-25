"use client";

import { useState } from "react";
import Link from "next/link";
import { Activity, ArrowLeft, Clock, Cpu, FlaskConical, Gauge, Scale, ShieldCheck, Sigma, Table2, TrendingUp, X } from "lucide-react";
import { api, describeError } from "@/lib/api";
import { cn } from "@/lib/cn";
import {
  explainEfficiency,
  explainFaults,
  explainKarpFlatt,
  explainPolicies,
  explainSpeedup,
} from "@/lib/explain";
import { coreCounts, fmtDate, fmtInt, fmtMs, fmtNum, fmtPct, KIND_LABEL, plural, POLICY_BG, POLICY_LABEL, PROFILE_LABEL } from "@/lib/format";
import type { DisplayState, Experiment, FaultsResults, Policy, PoliciesResults, ScalabilityResults } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";
import { useLive } from "@/store/live";
import { useStatic } from "@/store/static";
import { Button } from "@/components/ui/Button";
import { displayKey, STATE_DOT, Tag } from "@/components/ui/Badges";
import { EmptyState, ErrorState, Skeleton, SkeletonCard } from "@/components/ui/Feedback";
import { MetricCard, PageHeader, Section } from "@/components/ui/Layout";
import { toast } from "@/components/ui/Toast";
import { DataTable, EfficiencyChart, FaultBars, LegendRow, PolicyBars, Reading, SpeedupChart } from "./Charts";
import { ExpStatus, ProgressBar } from "./ExperimentsPage";
import { KIND_META } from "./meta";

const pm = (v: number, std?: number | null, f: (n: number) => string = fmtMs) => (std ? `${f(v)} ± ${f(std)}` : f(v));

function ScalabilityView({ r }: { r: ScalabilityResults }) {
  const best = r.points.reduce((a, b) => (b.speedup > a.speedup ? b : a));
  const cores = coreCounts(r, useStatic((s) => s.system?.cpu_physical));
  return (
    <>
      <div className="mb-5 grid grid-cols-2 gap-3 stagger md:grid-cols-4">
        <MetricCard icon={<Clock className="h-3.5 w-3.5" />} label="Serial time" value={fmtMs(r.serial_ms)} sub="one process, no messaging" />
        <MetricCard icon={<TrendingUp className="h-3.5 w-3.5" />} label="Best speedup" value={`${fmtNum(best.speedup, 2)}×`} sub={`with ${best.p} workers`} tone="brand" />
        <MetricCard icon={<Sigma className="h-3.5 w-3.5" />} label="Serial fraction f" value={fmtPct(r.amdahl.f, 1)} sub={`Amdahl limit ${fmtNum(1 / r.amdahl.f, 1)}×`} />
        <MetricCard icon={<Cpu className="h-3.5 w-3.5" />} label="Physical cores" value={fmtInt(cores.physical)} sub={`the hardware ceiling; ${fmtInt(cores.logical)} logical CPUs with hyper-threading`} />
      </div>
      <div className="mb-5 grid min-w-0 gap-5 xl:grid-cols-2">
        <Section title="Speedup" description="T(serial) ÷ T(p) against the ideal line and the fitted Amdahl curve" icon={<TrendingUp className="h-4 w-4" />} bodyClassName="px-2 pb-4 pt-3">
          <SpeedupChart r={r} cores={cores} />
          <div className="px-2">
            <Reading>{explainSpeedup(r, cores)}</Reading>
          </div>
        </Section>
        <Section title="Efficiency" description="Speedup ÷ workers: how much of each added worker is used" icon={<Gauge className="h-4 w-4" />} bodyClassName="px-2 pb-4 pt-3">
          <EfficiencyChart r={r} />
          <div className="px-2">
            <Reading>{explainEfficiency(r)}</Reading>
          </div>
        </Section>
      </div>
      <Section title="Karp–Flatt" description="Measured serial fraction e = (1/S − 1/p) ÷ (1 − 1/p)" icon={<Table2 className="h-4 w-4" />}>
        <DataTable
          head={["Workers", "Time", "Speedup", "Efficiency", "Karp–Flatt e"]}
          align={["l", "r", "r", "r", "r"]}
          rows={[...r.points]
            .sort((a, b) => a.p - b.p)
            .map((p) => [
              <span key="p" className="num">{p.p}</span>,
              pm(p.t_ms, p.t_ms_std),
              `${fmtNum(p.speedup, 2)}×`,
              fmtPct(p.efficiency, 0),
              p.karp_flatt == null ? "–" : fmtNum(p.karp_flatt, 3),
            ])}
        />
        <Reading>{explainKarpFlatt(r)}</Reading>
      </Section>
    </>
  );
}

function PoliciesView({ r }: { r: PoliciesResults }) {
  const policies = Array.from(new Set(r.rows.map((x) => x.policy))) as Policy[];
  const metrics = [
    { key: "makespan_ms", title: "Makespan", desc: "Total time, lower is better", icon: <Clock className="h-4 w-4" /> },
    { key: "p95_ms", title: "p95 latency", desc: "Tail wait for a job, lower is better", icon: <Activity className="h-4 w-4" /> },
    { key: "imbalance", title: "Imbalance", desc: "Max ÷ mean busy time, 1.00 is perfect", icon: <Scale className="h-4 w-4" /> },
  ] as const;
  return (
    <>
      <div className="mb-3">
        <LegendRow
          items={policies.map((p) => ({ label: POLICY_LABEL[p], swatch: <span className={cn("h-2.5 w-2.5 rounded-[2px]", POLICY_BG[p])} /> }))}
        />
      </div>
      <div className="mb-5 grid min-w-0 gap-5 xl:grid-cols-3">
        {metrics.map((m) => (
          <Section key={m.key} title={m.title} description={m.desc} icon={m.icon} bodyClassName="px-2 pb-4 pt-3">
            <PolicyBars rows={r.rows} metric={m.key} />
            <div className="px-2">
              <Reading>{explainPolicies(r.rows, m.key)}</Reading>
            </div>
          </Section>
        ))}
      </div>
      <Section title="All results" description={r.workers ? `${r.workers} workers per run, mean ± standard deviation` : "Mean ± standard deviation"} icon={<Table2 className="h-4 w-4" />}>
        <DataTable
          head={["Profile", "Policy", "Makespan", "p95", "Imbalance", "Steals"]}
          align={["l", "l", "r", "r", "r", "r"]}
          rows={r.rows.map((x) => [
            PROFILE_LABEL[x.profile],
            <span key="p" className="inline-flex items-center gap-1.5">
              <span className={cn("h-2 w-2 rounded-[2px]", POLICY_BG[x.policy])} aria-hidden />
              {POLICY_LABEL[x.policy]}
            </span>,
            pm(x.makespan_ms, x.makespan_ms_std),
            pm(x.p95_ms, x.p95_ms_std),
            fmtNum(x.imbalance, 2),
            fmtInt(x.steals),
          ])}
        />
      </Section>
    </>
  );
}

function FaultsView({ r }: { r: FaultsResults }) {
  const lost = r.rows.reduce((a, x) => a + x.lost, 0);
  const faults = r.rows.filter((x) => x.scenario !== "no_fault");
  const det = faults.flatMap((x) => (x.detection_ms == null ? [] : [x.detection_ms]));
  const rec = faults.flatMap((x) => (x.recovery_ms == null ? [] : [x.recovery_ms]));
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const atMs = Array.isArray(r.at_ms) ? r.at_ms[0] : r.at_ms;
  return (
    <>
      <div className="mb-5 grid grid-cols-2 gap-3 stagger md:grid-cols-4">
        <MetricCard
          icon={<ShieldCheck className="h-3.5 w-3.5" />}
          label="Jobs lost"
          tone={lost === 0 ? "good" : "bad"}
          value={<span className={lost === 0 ? "text-state-text-completed" : "text-state-text-dead"}>{fmtInt(lost)}</span>}
          sub="across every scenario"
        />
        <MetricCard icon={<Activity className="h-3.5 w-3.5" />} label="Detection" value={fmtMs(avg(det))} sub="fault → declared dead" />
        <MetricCard icon={<Clock className="h-3.5 w-3.5" />} label="Recovery" value={fmtMs(avg(rec))} sub={rec.length ? "dead → its jobs done elsewhere" : "no jobs had to be recovered"} />
        <MetricCard
          icon={<TrendingUp className="h-3.5 w-3.5" />}
          label="Worst overhead"
          value={`${fmtNum(Math.max(0, ...faults.map((x) => x.overhead_pct)), 1)}%`}
          sub={atMs != null ? `kill at ${fmtMs(atMs)}` : "extra time vs no fault"}
        />
      </div>
      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Section title="Makespan" description="Total time per scenario" icon={<Clock className="h-4 w-4" />} bodyClassName="px-2 pb-4 pt-3">
          <FaultBars rows={r.rows} />
          <div className="px-2">
            <Reading>{explainFaults(r.rows)}</Reading>
          </div>
        </Section>
        <Section title="Scenarios" description={r.workers ? `${r.workers} workers, mean ± standard deviation` : "Mean ± standard deviation"} icon={<Table2 className="h-4 w-4" />}>
          <DataTable
            head={["Scenario", "Makespan", "Overhead", "Detection", "Recovery", "Moved", "Lost", "Dupes"]}
            align={["l", "r", "r", "r", "r", "r", "r", "r"]}
            rows={r.rows.map((x) => [
              x.scenario === "no_fault" ? "No fault" : `Kill ${x.scenario.replace("kill_", "")}`,
              pm(x.makespan_ms, x.makespan_ms_std),
              x.scenario === "no_fault" ? "baseline" : `+${fmtNum(x.overhead_pct, 1)}%`,
              x.detection_ms == null ? "–" : pm(x.detection_ms, x.detection_ms_std),
              x.recovery_ms == null ? "–" : pm(x.recovery_ms, x.recovery_ms_std),
              x.reassigned == null ? "–" : fmtNum(x.reassigned, x.reassigned % 1 ? 1 : 0),
              <span key="l" className={x.lost === 0 ? "text-state-text-completed" : "text-state-text-dead"}>
                {x.lost}
              </span>,
              fmtInt(x.duplicates),
            ])}
          />
          <p className="mt-3 text-xs text-muted">Duplicates are late results from a worker declared dead; the scheduler ignores them, so each job counts exactly once.</p>
        </Section>
      </div>
    </>
  );
}

function CurrentRun({ experimentId }: { experimentId: string }) {
  const run = useLive((s) => (s.run?.experiment_id === experimentId ? s.run : null));
  const states = useLive((s) => s.workerIds.map((w) => s.workers[w]?.state ?? "idle").join(","));
  if (!run) return null;
  const pct = run.totals.total ? run.totals.completed / run.totals.total : 0;
  return (
    <section aria-label="Current run" className="card mt-4 flex flex-col gap-3 p-4 animate-fade sm:flex-row sm:items-center sm:gap-6">
      <div className="min-w-0 sm:w-64">
        <p className="label">Current run</p>
        <p className="mt-1 truncate text-sm font-medium text-fg">{run.name}</p>
      </div>
      <div className="flex flex-wrap gap-1" aria-label="Worker states">
        {states.split(",").map((st, i) => (
          <span
            key={i}
            title={st}
            className={cn("h-3 w-3 rounded-[3px]", STATE_DOT[displayKey(st as DisplayState)])}
          />
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex justify-between text-xs text-muted">
          <span>
            <span className="num text-fg-2">{fmtInt(run.totals.completed)}</span> / {fmtInt(run.totals.total)} jobs
          </span>
          <span className="num">{fmtNum(run.throughput_jps, 1)}/s</span>
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-panel">
          <div className="h-full origin-left rounded-full bg-state-completed transition-transform duration-300" style={{ transform: `scaleX(${pct})` }} />
        </div>
      </div>
    </section>
  );
}

function paramsSummary(e: Experiment): string[] {
  const w = e.params.workload;
  const base = [`${fmtInt(w.count)} ${KIND_LABEL[w.kind].toLowerCase()} jobs`, `${w.size_dist} sizes`, plural(e.params.repeats, "repeat")];
  if (e.kind === "scalability") return [`p = ${e.params.worker_counts.join(", ")}`, POLICY_LABEL[e.params.policy ?? "least_loaded"], ...base];
  if (e.kind === "policies")
    return [`${e.params.workers ?? 4} workers`, e.params.profiles.map((p) => PROFILE_LABEL[p]).join(" / "), ...base];
  return [`up to ${plural(e.params.kill_count, "kill")} at ${Math.round(e.params.at_fraction * 100)}%`, POLICY_LABEL[e.params.policy], `${e.params.workers ?? 4} workers`, ...base];
}

export function ExperimentDetail({ id }: { id: string }) {
  const progress = useLive((s) => s.experiments[id]);
  const finishedSeq = useLive((s) => (s.experiments[id] && !s.experiments[id].active ? s.experimentSeq : 0));
  const { data: exp, error, reload } = useAsync(() => api.getExperiment(id), [id, finishedSeq]);
  const [cancelling, setCancelling] = useState(false);

  const back = (
    <Link href="/experiments" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
      <ArrowLeft className="h-4 w-4" aria-hidden /> All experiments
    </Link>
  );

  if (error && !exp)
    return (
      <>
        {back}
        <div className="card">
          <ErrorState error={error} onRetry={reload} />
        </div>
      </>
    );

  if (!exp)
    return (
      <>
        {back}
        <div className="mb-6 flex items-center gap-3" aria-busy="true">
          <Skeleton className="h-10 w-10 rounded-lg" />
          <Skeleton className="h-5 w-56" />
        </div>
        <div className="grid gap-5 xl:grid-cols-2">
          <SkeletonCard lines={8} />
          <SkeletonCard lines={8} />
        </div>
      </>
    );

  const running = (exp.status === "running" || exp.status === "queued") && progress?.active !== false;
  const p = progress?.active ? progress : exp.progress;

  return (
    <>
      {back}
      <PageHeader
        icon={<FlaskConical className="h-5 w-5" />}
        title={KIND_META[exp.kind].title}
        description={KIND_META[exp.kind].proves}
        meta={
          <>
            <ExpStatus exp={running ? exp : { status: progress?.status ?? exp.status }} />
            <span className="text-xs text-muted">{fmtDate(exp.created_at)}</span>
            {paramsSummary(exp).map((s) => (
              <Tag key={s}>{s}</Tag>
            ))}
          </>
        }
        actions={
          running ? (
            <Button
              icon={<X className="h-3.5 w-3.5" />}
              loading={cancelling}
              onClick={async () => {
                setCancelling(true);
                try {
                  await api.cancelExperiment(id);
                } catch (e) {
                  toast.error("Cancel failed", describeError(e));
                }
                setCancelling(false);
              }}
            >
              Cancel
            </Button>
          ) : undefined
        }
      />

      {running ? (
        <div className="card p-5">
          <ProgressBar done={p?.done ?? 0} total={p?.total ?? 0} label={p?.label} />
          <p className="mt-4 text-sm text-muted">
            Each run uses the whole engine, one at a time, so results are not disturbed.{" "}
            <Link href="/" className="font-medium text-fg underline underline-offset-2">
              Watch the current run live
            </Link>
            .
          </p>
        </div>
      ) : exp.status === "failed" ? (
        <div className="card">
          <EmptyState icon={<X className="h-5 w-5" />} title="Experiment failed" body={exp.error ?? "The engine reported an error."} />
        </div>
      ) : !exp.results ? (
        <div className="card">
          <EmptyState
            icon={<FlaskConical className="h-5 w-5" />}
            title={exp.status === "cancelled" ? "Experiment cancelled" : "No results"}
            body={exp.status === "cancelled" ? `Stopped after ${p?.done ?? 0} of ${p?.total ?? 0} runs. Start it again from the Experiments page.` : "Results are not available yet."}
          />
        </div>
      ) : exp.kind === "scalability" ? (
        <ScalabilityView r={exp.results} />
      ) : exp.kind === "policies" ? (
        <PoliciesView r={exp.results} />
      ) : (
        <FaultsView r={exp.results} />
      )}

      {running && <CurrentRun experimentId={id} />}

      {!running && exp.run_ids && exp.run_ids.length > 0 && (
        <p className="mt-5 text-xs text-muted">
          Built from <span className="num text-fg-2">{exp.run_ids.length}</span> stored {exp.run_ids.length === 1 ? "run" : "runs"}. Find them on the{" "}
          <Link href="/runs" className="text-fg underline underline-offset-2">
            Runs
          </Link>{" "}
          page with the Experiment filter.
        </p>
      )}
    </>
  );
}
