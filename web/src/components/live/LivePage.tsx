"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Activity, ChevronDown, LayoutGrid, Plus, Square } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { fmtInt, fmtTick, POLICY_LABEL, speedLabel } from "@/lib/format";
import type { RunConfig } from "@/lib/types";
import { isActiveStatus, loadRunConfig, selectEngineState, useLive } from "@/store/live";
import { loadPresets, useStatic } from "@/store/static";
import { Button } from "@/components/ui/Button";
import { PolicyBadge, StatusBadge, Tag } from "@/components/ui/Badges";
import { InlineAlert } from "@/components/ui/Feedback";
import { PageHeader } from "@/components/ui/Layout";
import { Menu } from "@/components/ui/Menu";
import { control, useStartRun } from "./actions";
import { quickDemoConfig, SPEED_OPTIONS } from "./config";
import { CurrentRun } from "./CurrentRun";
import { ActivityFeed, GlobalQueue, KpiStrip, LiveEmpty, RunSummary, ThroughputChart } from "./LivePanels";
import { RunSetup } from "./RunSetup";
import { WorkerCard } from "./WorkerCard";

function WorkerGrid({ wide }: { wide: boolean }) {
  const ids = useLive((s) => s.workerIds);
  const alive = useLive((s) => s.workerIds.filter((id) => s.workers[id]?.state !== "dead").length);
  const runId = useLive((s) => s.run?.run_id);
  const controllable = useLive((s) => s.run?.source === "live" && (s.run.status === "running" || s.run.status === "stalled"));
  const max = useStatic((s) => s.system?.max_workers ?? 16);
  return (
    <section aria-labelledby="workers-title" className="min-w-0">
      <div className="mb-3 flex items-center gap-3">
        <LayoutGrid className="h-4 w-4 text-muted" aria-hidden />
        <h2 id="workers-title" className="text-sm font-semibold text-fg">
          Workers
        </h2>
        <span className="text-xs text-muted">
          <span className="num text-fg-2">{alive}</span> alive of {fmtInt(ids.length)}
        </span>
        <div className="ml-auto flex items-center">
          <Button
            size="sm"
            icon={<Plus className="h-3.5 w-3.5" />}
            disabled={!controllable || alive >= max}
            onClick={() => runId && control("Add worker", () => api.addWorker(runId, 1), "Worker added at full speed")}
            className="rounded-r-none"
          >
            Add worker
          </Button>
          <Menu
            label="Add worker with a different speed"
            align="right"
            triggerClassName="h-8 w-7 rounded-l-none border border-l-0 border-border bg-surface"
            trigger={<ChevronDown className="h-3.5 w-3.5" />}
            items={SPEED_OPTIONS.map((s) => ({
              key: String(s),
              label: `Add at ${speedLabel(s).toLowerCase()} speed`,
              disabled: !controllable || alive >= max,
              onSelect: () => runId && control("Add worker", () => api.addWorker(runId, s), `Worker added at ${speedLabel(s).toLowerCase()} speed`),
            }))}
          />
        </div>
      </div>
      <div
        className={cn(
          "grid grid-cols-1 gap-3 stagger sm:grid-cols-2",
          wide ? "xl:grid-cols-3 min-[1760px]:grid-cols-4" : "2xl:grid-cols-3 min-[1800px]:grid-cols-4",
        )}
      >
        {ids.map((id) => (
          <WorkerCard key={id} id={id} />
        ))}
      </div>
    </section>
  );
}

function demoNote(c: RunConfig) {
  const kill = c.faults[0];
  const fault = kill ? `, and worker ${kill.worker} is killed after ${fmtTick(kill.at_ms)}` : "";
  return `Quick demo: ${c.workers.length} workers of mixed speed, ${POLICY_LABEL[c.policy].toLowerCase()}, ${fmtInt(c.workload.count)} jobs${fault}.`;
}

export function LivePage() {
  const run = useLive((s) => s.run);
  const conn = useLive((s) => s.conn);
  const engine = useLive(selectEngineState);
  const presets = useStatic((s) => s.presets);
  const system = useStatic((s) => s.system);
  const { start, starting } = useStartRun();
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    void loadPresets();
  }, []);

  const active = !!run && isActiveStatus(run.status);
  const busy = active || engine === "experiment";
  const fromExperiment = run?.source === "experiment";
  const runId = run && active ? run.run_id : undefined;
  const demo = quickDemoConfig(presets, system);

  useEffect(() => {
    if (runId) void loadRunConfig(runId);
  }, [runId]);

  return (
    <>
      <PageHeader
        icon={<Activity className="h-5 w-5" />}
        title="Live"
        description="Run the scheduler and watch every worker in real time."
        meta={
          run ? (
            <>
              <span className="text-sm font-medium text-fg">{run.name}</span>
              <StatusBadge status={run.status} />
              <PolicyBadge policy={run.policy} />
              {fromExperiment && <Tag>experiment</Tag>}
            </>
          ) : undefined
        }
        actions={
          active && !fromExperiment ? (
            <Button
              icon={<Square className="h-3.5 w-3.5" />}
              loading={stopping}
              onClick={async () => {
                setStopping(true);
                await control("Stop", () => api.stopRun(run!.run_id));
                setStopping(false);
              }}
            >
              Stop run
            </Button>
          ) : undefined
        }
      />

      <div className={cn("grid gap-5", !busy && "xl:grid-cols-[340px_minmax(0,1fr)]")}>
        {!busy && (
          <div className="order-last min-w-0 xl:sticky xl:top-20 xl:order-none xl:self-start">
            <RunSetup />
          </div>
        )}

        <div className="flex min-w-0 flex-col gap-5">
          {conn === "closed" && (
            <InlineAlert tone="error">
              The TaskGrid API is offline. The dashboard reconnects on its own as soon as it is back.
            </InlineAlert>
          )}
          {fromExperiment && active && (
            <InlineAlert
              tone="info"
              action={
                run?.experiment_id ? (
                  <Link href={`/experiments/${run.experiment_id}`} className="shrink-0 text-xs font-medium text-fg underline underline-offset-2">
                    Open experiment
                  </Link>
                ) : undefined
              }
            >
              You are watching a run from an experiment. Worker controls are off so the measurements stay fair.
            </InlineAlert>
          )}
          {busy && !active && (
            <InlineAlert tone="info">An experiment is using the engine. Each of its runs appears here as it starts.</InlineAlert>
          )}
          {run?.status === "stalled" && (
            <InlineAlert tone="error">No worker is alive. Add a worker to continue; the queued jobs are safe.</InlineAlert>
          )}

          <RunSummary />

          {active && <CurrentRun />}

          {run ? (
            <>
              <KpiStrip />
              <GlobalQueue />
              <WorkerGrid wide={busy} />
              <div className={cn("grid min-w-0 gap-5", busy ? "xl:grid-cols-2" : "2xl:grid-cols-2")}>
                <ThroughputChart />
                <ActivityFeed />
              </div>
            </>
          ) : (
            <LiveEmpty
              starting={starting}
              disabled={conn !== "open" || engine !== "idle"}
              note={demoNote(demo)}
              onDemo={() => start({ name: "Quick demo", ...demo })}
            />
          )}
        </div>
      </div>
    </>
  );
}
