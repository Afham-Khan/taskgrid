"use client";

import { memo, useLayoutEffect, useRef } from "react";
import { CheckCircle2, HeartPulse, MoreHorizontal, RotateCcw, Skull, Snowflake, Turtle } from "lucide-react";
import { cn } from "@/lib/cn";
import { api } from "@/lib/api";
import { fmtInt, fmtMs, fmtSpeed, KIND_LABEL } from "@/lib/format";
import type { CurrentJob, DisplayState } from "@/lib/types";
import { useLive } from "@/store/live";
import { STATE_LABEL, StateChip, Tag } from "@/components/ui/Badges";
import { Menu } from "@/components/ui/Menu";
import { Tooltip } from "@/components/ui/Tooltip";
import { control } from "./actions";
import { TileRow } from "./Tiles";

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Progress from started_ms/expected_ms, animated on the compositor until the job should end. */
function JobProgress({ job, paused, frozen }: { job: CurrentJob; paused: boolean; frozen: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const elapsed = useLive.getState().run?.elapsed_ms ?? job.started_ms;
    const done = Math.max(0, elapsed - job.started_ms);
    const p = Math.min(1, done / Math.max(1, job.expected_ms));
    el.style.transition = "none";
    el.style.transform = `scaleX(${p})`;
    if (paused || reducedMotion()) return;
    void el.offsetWidth;
    el.style.transition = `transform ${Math.max(0, job.expected_ms - done)}ms linear`;
    el.style.transform = "scaleX(1)";
  }, [job.id, job.started_ms, job.expected_ms, paused]);
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-panel" role="presentation">
      <div ref={ref} className={cn("h-full w-full origin-left rounded-full", frozen ? "bg-state-frozen" : paused ? "bg-state-suspect" : "bg-state-busy")} />
    </div>
  );
}

const baseSpeeds = new Map<string, number>();

export const WorkerCard = memo(function WorkerCard({ id }: { id: string }) {
  const w = useLive((s) => s.workers[id]);
  const stolen = useLive((s) => s.stolen);
  const runId = useLive((s) => s.run?.run_id ?? "");
  const controllable = useLive(
    (s) => s.run?.source === "live" && (s.run.status === "running" || s.run.status === "stalled"),
  );

  if (!w) return null;
  const key = `${runId}:${id}`;
  if (!baseSpeeds.has(key)) baseSpeeds.set(key, w.speed);
  const base = baseSpeeds.get(key)!;

  const state: DisplayState = w.state;
  const dead = state === "dead";
  const paused = state === "hung" || state === "suspect";
  const live = controllable && !dead;

  const hbTone = dead ? "text-state-text-dead" : w.heartbeat_age_ms > 500 ? "text-state-text-suspect" : "text-muted";

  return (
    <article
      aria-label={`Worker ${id}, ${STATE_LABEL[state]}`}
      className={cn(
        "card flex min-w-0 flex-col gap-3 p-3.5 transition-[opacity,border-color] duration-300",
        dead && "border-dashed bg-surface/60 opacity-70",
        state === "suspect" && "border-state-suspect/50",
        state === "hung" && "border-state-frozen/50",
      )}
    >
      <header className="flex items-center gap-2">
        <span className="font-mono text-[15px] font-semibold text-fg">{id}</span>
        <Tooltip content={`Speed ${fmtSpeed(w.speed)}${w.speed !== base ? ` (started at ${fmtSpeed(base)})` : ""}`}>
          <Tag className={cn(w.speed < 1 && "text-state-text-suspect")}>{fmtSpeed(w.speed)}</Tag>
        </Tooltip>
        <span className="truncate font-mono text-2xs text-subtle">{w.pid ? `pid ${w.pid}` : "no process"}</span>
        <span className="ml-auto" />
        <StateChip state={state} />
        <Menu
          label={`Actions for ${id}`}
          trigger={<MoreHorizontal className="h-4 w-4" />}
          items={[
            {
              key: "kill",
              label: "Kill process",
              icon: <Skull className="h-3.5 w-3.5" />,
              danger: true,
              disabled: !live,
              onSelect: () => control("Kill", () => api.killWorker(runId, id)),
            },
            {
              key: "freeze",
              label: "Freeze",
              hint: "no heartbeats",
              icon: <Snowflake className="h-3.5 w-3.5" />,
              disabled: !live || state === "hung",
              onSelect: () => control("Freeze", () => api.hangWorker(runId, id, null)),
            },
            {
              key: "slow",
              label: "Slow down",
              hint: fmtSpeed(Math.max(0.1, +(w.speed / 2).toFixed(2))),
              icon: <Turtle className="h-3.5 w-3.5" />,
              disabled: !live || w.speed <= 0.1,
              onSelect: () => control("Slow down", () => api.setSpeed(runId, id, Math.max(0.1, +(w.speed / 2).toFixed(2)))),
            },
            {
              key: "restore",
              label: "Restore speed",
              hint: fmtSpeed(base),
              icon: <RotateCcw className="h-3.5 w-3.5" />,
              disabled: !live || w.speed === base,
              onSelect: () => control("Restore speed", () => api.setSpeed(runId, id, base)),
            },
          ]}
        />
      </header>

      <div className="min-h-[38px]">
        {w.current ? (
          <>
            <div className="mb-1.5 flex items-baseline justify-between gap-2 text-xs">
              <span className="truncate text-fg-2">
                <span className="font-mono text-fg">#{w.current.id}</span> · {KIND_LABEL[w.current.kind]}
              </span>
              <span className="shrink-0 font-mono text-muted">{w.current.units} u</span>
            </div>
            <JobProgress job={w.current} paused={paused} frozen={state === "hung"} />
          </>
        ) : (
          <p className="pt-1 text-xs text-subtle">
            {dead ? "Declared dead. Its jobs went back to the queue." : state === "starting" ? "Starting up…" : "Waiting for work."}
          </p>
        )}
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between text-2xs">
          <span className="label">Local queue</span>
          <span className="font-mono text-muted">{fmtInt(w.queue_len)}</span>
        </div>
        <TileRow items={w.queue} total={w.queue_len} stolen={stolen} empty={dead ? "–" : "Empty"} className="min-h-[10px]" />
      </div>

      <footer className="mt-auto flex items-center gap-3 border-t border-border/70 pt-2.5 text-xs text-muted">
        <span className="inline-flex items-center gap-1" title="Jobs completed">
          <CheckCircle2 className="h-3.5 w-3.5 text-state-text-completed" aria-hidden />
          <span className="font-mono text-fg">{fmtInt(w.completed)}</span>
          <span className="sr-only">completed</span>
        </span>
        <span className="inline-flex items-center gap-1" title="Busy time">
          <span className="font-mono">{fmtMs(w.busy_ms)}</span> busy
        </span>
        <span className={cn("ml-auto inline-flex items-center gap-1", hbTone)} title="Time since last heartbeat">
          <HeartPulse className="h-3.5 w-3.5" aria-hidden />
          <span className="font-mono">{fmtMs(w.heartbeat_age_ms)}</span>
        </span>
      </footer>
    </article>
  );
});
