"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, FlaskConical, Gauge, Play, ShieldCheck, Shuffle, X } from "lucide-react";
import { api, describeError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { fmtDate, fmtInt, fmtRelative, plural, POLICY_LABEL, PROFILE_LABEL } from "@/lib/format";
import type { CreateExperimentBody, Experiment, ExperimentKind, Policy, WorkerProfileId, WorkloadSpec } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";
import { selectEngineState, useLive } from "@/store/live";
import { useStatic } from "@/store/static";
import { Button } from "@/components/ui/Button";
import { Chip, Dot } from "@/components/ui/Badges";
import { FilterChip, NumberField } from "@/components/ui/Fields";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/Feedback";
import { PageHeader, Section } from "@/components/ui/Layout";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { toast } from "@/components/ui/Toast";
import { EXP_STATUS, KIND_META } from "./meta";

const BASE_WORKLOAD: WorkloadSpec = { kind: "mixed", count: 2000, size_dist: "uniform", mean_units: 40, arrival: "burst", rate: 50, seed: 42 };
const POLICIES: Policy[] = ["round_robin", "least_loaded", "work_stealing"];
const PROFILES: WorkerProfileId[] = ["equal", "one_slow", "mixed", "slow_half"];
const ICON: Record<ExperimentKind, ReactNode> = {
  scalability: <Gauge className="h-[18px] w-[18px]" />,
  policies: <Shuffle className="h-[18px] w-[18px]" />,
  faults: <ShieldCheck className="h-[18px] w-[18px]" />,
};

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

export function ExpStatus({ exp }: { exp: Pick<Experiment, "status"> }) {
  const s = EXP_STATUS[exp.status];
  return (
    <Chip state={s.key}>
      <Dot state={s.key} pulse={exp.status === "running"} />
      {s.label}
    </Chip>
  );
}

export function ProgressBar({ done, total, label }: { done: number; total: number; label?: string }) {
  const pct = total ? done / total : 0;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2 text-xs">
        <span className="truncate text-fg-2">{label || "Preparing…"}</span>
        <span className="shrink-0 num text-muted">
          {done}/{total}
        </span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-panel"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-label="Experiment progress"
      >
        <div className="h-full origin-left rounded-full bg-state-busy transition-transform duration-500 ease-out" style={{ transform: `scaleX(${pct})` }} />
      </div>
    </div>
  );
}

function ExperimentCard({
  kind,
  children,
  summary,
  build,
  running,
}: {
  kind: ExperimentKind;
  children: ReactNode;
  summary: string;
  build: () => CreateExperimentBody | null;
  running: { id: string; done: number; total: number; label: string } | null;
}) {
  const router = useRouter();
  const engine = useLive(selectEngineState);
  const conn = useLive((s) => s.conn);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const meta = KIND_META[kind];

  const start = async () => {
    const body = build();
    if (!body) return;
    setStarting(true);
    try {
      const exp = await api.createExperiment(body);
      router.push(`/experiments/${exp.id}`);
    } catch (e) {
      toast.error("Experiment not started", describeError(e));
    } finally {
      setStarting(false);
    }
  };

  return (
    <article className="card flex min-w-0 flex-col">
      <div className="flex items-start gap-3 p-4 pb-3">
        <span
          className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border",
            running ? "border-brand/40 bg-brand/15 text-brand-text" : "border-border bg-panel text-fg-2",
          )}
          aria-hidden
        >
          {ICON[kind]}
        </span>
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-fg">{meta.title}</h2>
          <p className="mt-0.5 text-[13px] leading-snug text-muted">{meta.proves}</p>
        </div>
      </div>
      <div className="flex-1 space-y-4 border-t border-border px-4 py-4">{children}</div>
      <div className="border-t border-border p-4">
        {running ? (
          <div className="space-y-3">
            <ProgressBar done={running.done} total={running.total} label={running.label} />
            <div className="flex gap-2">
              <Link
                href={`/experiments/${running.id}`}
                className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded border border-border bg-surface text-[13px] font-medium text-fg hover:bg-panel"
              >
                Open <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
              <Button
                size="sm"
                variant="ghost"
                loading={cancelling}
                icon={<X className="h-3.5 w-3.5" />}
                onClick={async () => {
                  setCancelling(true);
                  try {
                    await api.cancelExperiment(running.id);
                  } catch (e) {
                    toast.error("Cancel failed", describeError(e));
                  }
                  setCancelling(false);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <>
            <p className="mb-3 text-xs text-muted">{summary}</p>
            <Button
              variant="primary"
              className="w-full"
              loading={starting}
              disabled={engine !== "idle" || conn !== "open"}
              icon={<Play className="h-3.5 w-3.5" />}
              onClick={start}
            >
              Run experiment
            </Button>
          </>
        )}
      </div>
    </article>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <span className="mb-1.5 block text-xs font-medium text-fg-2">{children}</span>;
}

export function ExperimentsPage() {
  const system = useStatic((s) => s.system);
  const live = useLive((s) => s.experiments);
  const expSeq = useLive((s) => s.experimentSeq);
  const engine = useLive(selectEngineState);
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useAsync(() => api.listExperiments(page, 10), [page, expSeq]);

  const maxW = system?.max_workers ?? 16;
  const countChoices = [1, 2, 4, 6, 8, 12, 16].filter((n) => n <= maxW);

  const [sCounts, setSCounts] = useState<number[]>([1, 2, 4, 6, 8]);
  const [sRepeats, setSRepeats] = useState(3);
  const [sJobs, setSJobs] = useState(2000);
  const [sPolicy, setSPolicy] = useState<Policy>("least_loaded");

  const [pProfiles, setPProfiles] = useState<WorkerProfileId[]>(["equal", "mixed"]);
  const [pPolicies, setPPolicies] = useState<Policy[]>(POLICIES);
  const [pWorkers, setPWorkers] = useState(4);
  const [pRepeats, setPRepeats] = useState(3);
  const [pJobs, setPJobs] = useState(2000);

  const [fKills, setFKills] = useState<"1" | "2" | "3">("2");
  const [fAt, setFAt] = useState(0.3);
  const [fPolicy, setFPolicy] = useState<Policy>("work_stealing");
  const [fRepeats, setFRepeats] = useState(3);
  const [fJobs, setFJobs] = useState(2000);

  const runningFor = (kind: ExperimentKind) => {
    const e = data?.data.find((x) => x.kind === kind && (x.status === "running" || x.status === "queued"));
    if (!e) return null;
    const lp = live[e.id];
    if (lp && !lp.active) return null;
    const p = lp ?? e.progress;
    return { id: e.id, done: p?.done ?? 0, total: p?.total ?? 0, label: p?.label ?? "" };
  };

  const policyOptions = POLICIES.map((p) => ({ value: p, label: POLICY_LABEL[p] }));

  return (
    <>
      <PageHeader
        icon={<FlaskConical className="h-5 w-5" />}
        title="Experiments"
        description="Repeatable measurements for the report: each one runs many times and averages the results."
      />

      {engine === "running" && (
        <p className="mb-4 rounded-md border border-border bg-panel px-3 py-2 text-[13px] text-fg-2">
          A live run is using the engine. Experiments can start when it finishes.
        </p>
      )}

      <div className="mb-8 grid gap-4 stagger lg:grid-cols-3">
        <ExperimentCard
          kind="scalability"
          running={runningFor("scalability")}
          summary={`${sCounts.length} worker counts × ${plural(sRepeats, "repeat")} = ${sCounts.length * sRepeats} runs, plus one serial run.`}
          build={() =>
            sCounts.length < 2
              ? (toast.error("Pick at least two worker counts"), null)
              : {
                  kind: "scalability",
                  params: { workload: { ...BASE_WORKLOAD, count: sJobs }, worker_counts: [...sCounts].sort((a, b) => a - b), repeats: sRepeats, policy: sPolicy },
                }
          }
        >
          <div>
            <Label>Worker counts</Label>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Worker counts">
              {countChoices.map((n) => (
                <FilterChip key={n} active={sCounts.includes(n)} onClick={() => setSCounts(toggle(sCounts, n))}>
                  <span className="num">{n}</span>
                </FilterChip>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Jobs" value={sJobs} onChange={setSJobs} min={100} max={5000} step={100} />
            <NumberField label="Repeats" value={sRepeats} onChange={setSRepeats} min={1} max={5} />
          </div>
          <Select label="Policy" value={sPolicy} onChange={setSPolicy} options={policyOptions} />
        </ExperimentCard>

        <ExperimentCard
          kind="policies"
          running={runningFor("policies")}
          summary={`${pProfiles.length} profiles × ${pPolicies.length} policies × ${plural(pRepeats, "repeat")} = ${pProfiles.length * pPolicies.length * pRepeats} runs on skewed jobs.`}
          build={() =>
            !pProfiles.length || !pPolicies.length
              ? (toast.error("Pick at least one profile and one policy"), null)
              : {
                  kind: "policies",
                  params: {
                    workload: { ...BASE_WORKLOAD, size_dist: "skewed", count: pJobs },
                    profiles: pProfiles,
                    policies: pPolicies,
                    repeats: pRepeats,
                    workers: pWorkers,
                  },
                }
          }
        >
          <div>
            <Label>Speed profiles</Label>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Speed profiles">
              {PROFILES.map((p) => (
                <FilterChip key={p} active={pProfiles.includes(p)} onClick={() => setPProfiles(toggle(pProfiles, p))}>
                  {PROFILE_LABEL[p]}
                </FilterChip>
              ))}
            </div>
          </div>
          <div>
            <Label>Policies</Label>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Policies">
              {POLICIES.map((p) => (
                <FilterChip key={p} active={pPolicies.includes(p)} onClick={() => setPPolicies(toggle(pPolicies, p))}>
                  {POLICY_LABEL[p]}
                </FilterChip>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Workers" value={pWorkers} onChange={setPWorkers} min={2} max={maxW} />
            <NumberField label="Repeats" value={pRepeats} onChange={setPRepeats} min={1} max={5} />
            <NumberField label="Jobs" value={pJobs} onChange={setPJobs} min={100} max={5000} step={100} />
          </div>
        </ExperimentCard>

        <ExperimentCard
          kind="faults"
          running={runningFor("faults")}
          summary={`${Number(fKills) + 1} scenarios × ${plural(fRepeats, "repeat")} = ${(Number(fKills) + 1) * fRepeats} runs. Kills happen at ${Math.round(fAt * 100)}% of the run.`}
          build={() => ({
            kind: "faults",
            params: { workload: { ...BASE_WORKLOAD, count: fJobs }, policy: fPolicy, kill_count: Number(fKills), at_fraction: fAt, repeats: fRepeats, workers: 4 },
          })}
        >
          <div>
            <Label>Workers killed</Label>
            <SegmentedControl
              label="Workers killed"
              value={fKills}
              onChange={setFKills}
              fill
              size="sm"
              options={[
                { value: "1", label: "Up to 1" },
                { value: "2", label: "Up to 2" },
                { value: "3", label: "Up to 3" },
              ]}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Kill at"
              value={fAt}
              onChange={setFAt}
              options={[0.2, 0.3, 0.5, 0.7].map((v) => ({ value: v, label: `${v * 100}% of run` }))}
            />
            <NumberField label="Repeats" value={fRepeats} onChange={setFRepeats} min={1} max={5} />
            <NumberField label="Jobs" value={fJobs} onChange={setFJobs} min={100} max={5000} step={100} />
            <Select label="Policy" value={fPolicy} onChange={setFPolicy} options={policyOptions} />
          </div>
        </ExperimentCard>
      </div>

      <Section title="History" description="Newest first" icon={<FlaskConical className="h-4 w-4" />} bodyClassName="p-0">
        {error && !data ? (
          <ErrorState error={error} onRetry={reload} />
        ) : !data ? (
          <div className="space-y-3 p-4" aria-busy="true">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : data.data.length === 0 ? (
          <EmptyState icon={<FlaskConical className="h-5 w-5" />} title="No experiments yet" body="Run one of the three experiments above. Results appear here." />
        ) : (
          <>
            <ul className={cn("divide-y divide-border", loading && "opacity-60")}>
              {data.data.map((e) => {
                const lp = live[e.id];
                const prog = lp?.active ? lp : e.progress;
                return (
                  <li key={e.id}>
                    <Link href={`/experiments/${e.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 transition-colors hover:bg-panel/60">
                      <span className="flex min-w-0 flex-1 items-center gap-3">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-panel text-muted" aria-hidden>
                          {ICON[e.kind]}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-fg">{KIND_META[e.kind].title}</span>
                          <span className="block text-xs text-muted" title={fmtDate(e.created_at)}>
                            {fmtRelative(e.created_at)}
                            {prog ? ` · ${fmtInt(prog.done)}/${fmtInt(prog.total)} runs` : ""}
                          </span>
                        </span>
                      </span>
                      <ExpStatus exp={lp && !lp.active && lp.status ? { status: lp.status } : e} />
                      <ArrowRight className="hidden h-4 w-4 text-subtle sm:block" aria-hidden />
                    </Link>
                  </li>
                );
              })}
            </ul>
            {data.meta.total > 10 && (
              <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-xs text-muted">
                <span>
                  Page <span className="num">{page}</span> of <span className="num">{Math.ceil(data.meta.total / 10)}</span>
                </span>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    Previous
                  </Button>
                  <Button size="sm" variant="ghost" disabled={page * 10 >= data.meta.total} onClick={() => setPage(page + 1)}>
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Section>
    </>
  );
}
