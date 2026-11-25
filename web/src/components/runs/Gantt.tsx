"use client";

import { memo, useMemo, useState } from "react";
import { fmtMs, fmtPct, fmtTick, KIND_LABEL, niceTicks } from "@/lib/format";
import { useWidth } from "@/lib/useWidth";
import type { JobKind, RunJob, RunWorker } from "@/lib/types";
import { SegmentedControl } from "@/components/ui/SegmentedControl";

const KIND_FILL: Record<JobKind, string> = {
  hash: "rgb(var(--kind-hash))",
  primes: "rgb(var(--kind-primes))",
  montecarlo: "rgb(var(--kind-montecarlo))",
  matmul: "rgb(var(--kind-matmul))",
};

const ROW = 26;
const BAR = 16;
const LABEL_W = 84;
const PAD_R = 20;
const AXIS_H = 22;
/** Below this width the chart scrolls inside its card instead of squeezing the bars. */
const MIN_W = 560;

/** Per-worker timeline of job execution. Bars by kind or by attempt; retries, steals and deaths marked. */
export const Gantt = memo(function Gantt({ jobs, workers }: { jobs: RunJob[]; workers: RunWorker[] }) {
  const [mode, setMode] = useState<"kind" | "attempt">("kind");
  const [wrapRef, measured] = useWidth();
  const width = Math.max(MIN_W, measured);

  const { end, byWorker } = useMemo(() => {
    let end = 1;
    const byWorker = new Map<string, RunJob[]>();
    for (const j of jobs) {
      if (j.completed_ms != null) end = Math.max(end, j.completed_ms);
      if (!j.worker_id || j.started_ms == null || j.completed_ms == null) continue;
      const list = byWorker.get(j.worker_id) ?? [];
      list.push(j);
      byWorker.set(j.worker_id, list);
    }
    for (const w of workers) if (w.died_at_ms != null) end = Math.max(end, w.died_at_ms);
    return { end, byWorker };
  }, [jobs, workers]);

  const plotW = width - LABEL_W - PAD_R;
  const x = (t: number) => LABEL_W + (t / end) * plotW;
  const ticks = niceTicks(0, end, Math.max(3, Math.floor(plotW / 96)));
  const height = AXIS_H + workers.length * ROW + 6;

  const retries = jobs.filter((j) => j.attempts > 1).length;
  const stolen = jobs.filter((j) => j.steals > 0).length;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 px-4">
        <SegmentedControl
          size="sm"
          label="Color bars by"
          value={mode}
          onChange={setMode}
          options={[
            { value: "kind", label: "By kind" },
            { value: "attempt", label: "By attempt" },
          ]}
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" aria-label="Legend">
          {mode === "kind" ? (
            (Object.keys(KIND_FILL) as JobKind[]).map((k) => (
              <span key={k} className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-[2px]" style={{ background: KIND_FILL[k] }} aria-hidden />
                {KIND_LABEL[k]}
              </span>
            ))
          ) : (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-[2px] bg-state-completed" aria-hidden /> First try
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-[2px] bg-state-suspect" aria-hidden /> Retried ({retries})
              </span>
            </>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-0.5 bg-state-stolen" aria-hidden /> Stolen ({stolen})
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-0.5 bg-state-dead" aria-hidden /> Worker died
          </span>
        </div>
      </div>
      <div ref={wrapRef} className="scroll-x">
        {measured > 0 && (
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={`Timeline of ${jobs.length} jobs on ${workers.length} workers over ${fmtMs(end)}`}
            className="block"
          >
            {ticks.map((t) => (
              <g key={t}>
                <line x1={x(t)} x2={x(t)} y1={AXIS_H - 4} y2={height} stroke="rgb(var(--border))" />
                <text
                  x={x(t)}
                  y={12}
                  textAnchor={x(t) > width - PAD_R - 16 ? "end" : t === 0 ? "start" : "middle"}
                  fontSize={10.5}
                  fill="rgb(var(--muted))"
                  className="tabular-nums"
                >
                  {fmtTick(t)}
                </text>
              </g>
            ))}
            {workers.map((w, i) => {
              const y = AXIS_H + i * ROW;
              const list = byWorker.get(w.worker_id) ?? [];
              const born = Math.max(0, w.died_at_ms != null ? w.died_at_ms - w.alive_ms : end - w.alive_ms);
              const util = w.alive_ms > 0 ? w.busy_ms / w.alive_ms : 0;
              return (
                <g key={w.worker_id}>
                  <rect x={0} y={y} width={width} height={ROW} fill={i % 2 ? "rgb(var(--panel) / 0.45)" : "transparent"} />
                  <text x={16} y={y + ROW / 2 + 4} fontSize={11} fontWeight={600} fill="rgb(var(--fg))" className="font-mono">
                    {w.worker_id}
                  </text>
                  <text x={LABEL_W - 12} y={y + ROW / 2 + 4} textAnchor="end" fontSize={10.5} fill="rgb(var(--muted))" className="tabular-nums">
                    {fmtPct(util)}
                  </text>
                  {born > 0 && (
                    <rect x={LABEL_W} y={y + 4} width={Math.max(0, x(born) - LABEL_W)} height={ROW - 8} fill="rgb(var(--panel))" opacity={0.7} />
                  )}
                  {list.map((j) => {
                    const x0 = x(j.started_ms!);
                    const wPx = Math.max(1, x(j.completed_ms!) - x0);
                    const fill =
                      mode === "kind"
                        ? KIND_FILL[j.kind]
                        : j.attempts > 1
                          ? "rgb(var(--state-suspect))"
                          : "rgb(var(--state-completed))";
                    return (
                      <g key={j.job_id}>
                        <rect x={x0} y={y + (ROW - BAR) / 2} width={wPx} height={BAR} rx={1.5} fill={fill} opacity={0.9}>
                          <title>
                            {`#${j.job_id} ${KIND_LABEL[j.kind]}, ${j.units} units\n${fmtMs(j.started_ms)} → ${fmtMs(j.completed_ms)}\nattempts ${j.attempts}${j.steals ? `, stolen ${j.steals}×` : ""}`}
                          </title>
                        </rect>
                        {j.steals > 0 && <rect x={x0} y={y + (ROW - BAR) / 2} width={1.5} height={BAR} fill="rgb(var(--state-stolen))" />}
                        {mode === "kind" && j.attempts > 1 && (
                          <rect x={x0} y={y + (ROW - BAR) / 2 - 2} width={wPx} height={2} fill="rgb(var(--state-suspect))" />
                        )}
                      </g>
                    );
                  })}
                  {w.died_at_ms != null && (
                    <g>
                      <rect
                        x={x(w.died_at_ms)}
                        y={y + 4}
                        width={Math.max(0, LABEL_W + plotW - x(w.died_at_ms))}
                        height={ROW - 8}
                        fill="rgb(var(--state-dead) / 0.06)"
                      />
                      <line x1={x(w.died_at_ms)} x2={x(w.died_at_ms)} y1={y + 2} y2={y + ROW - 2} stroke="rgb(var(--state-dead))" strokeWidth={2} />
                      <text x={x(w.died_at_ms) + 5} y={y + ROW / 2 + 3.5} fontSize={10} fill="rgb(var(--state-dead-text))">
                        {w.cause === "killed" ? "killed" : "timed out"} at {fmtMs(w.died_at_ms)}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
});
