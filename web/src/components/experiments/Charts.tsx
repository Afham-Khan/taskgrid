"use client";

import { memo, type ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Lightbulb } from "lucide-react";
import { cn } from "@/lib/cn";
import { fmtMs, fmtNum, fmtTick, niceTicks, POLICY_COLOR, POLICY_LABEL, PROFILE_LABEL } from "@/lib/format";
import type { FaultRow, Policy, PolicyRow, ScalabilityResults } from "@/lib/types";

export const tooltipStyle = {
  background: "rgb(var(--elevated))",
  border: "1px solid rgb(var(--border))",
  borderRadius: 8,
  fontSize: 12,
  color: "rgb(var(--fg))",
  boxShadow: "0 8px 24px -6px rgb(var(--shadow) / 0.18)",
};

/** Time axis from 0 with evenly spaced round ticks. */
function msAxis(max: number) {
  const ticks = niceTicks(0, Math.max(1, max), 4);
  const last = ticks[ticks.length - 1];
  if (last < max) ticks.push(+(last + (ticks[1] ?? last)).toFixed(6));
  return { domain: [0, ticks[ticks.length - 1]] as [number, number], ticks, tickFormatter: (v: number) => fmtTick(v) };
}

export function Reading({ children }: { children: ReactNode }) {
  return (
    <p className="mt-3 flex gap-2 border-t border-border pt-3 text-[13px] leading-relaxed text-fg-2">
      <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

export function LegendRow({ items }: { items: { label: string; swatch: ReactNode }[] }) {
  return (
    <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 px-2 text-xs text-muted">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          {i.swatch}
          {i.label}
        </span>
      ))}
    </div>
  );
}

export const SpeedupChart = memo(function SpeedupChart({ r, cores }: { r: ScalabilityResults; cores: { physical: number; logical: number } }) {
  const maxP = Math.max(...r.points.map((p) => p.p));
  const marked = cores.physical <= maxP;
  const ideal = [
    { p: 1, ideal: 1 },
    { p: maxP, ideal: maxP },
  ];
  // Stay on the measured range: the fitted curve past it would stretch both axes.
  const curve = r.amdahl.curve.filter((c) => c.p <= maxP);
  const yTicks = niceTicks(0, Math.max(maxP, ...r.points.map((p) => p.speedup)), 5, 1);
  return (
    <>
      <LegendRow
        items={[
          { label: "Measured", swatch: <span className="h-2 w-2 rounded-full bg-fg" /> },
          { label: `Amdahl fit (f = ${fmtNum(r.amdahl.f * 100, 1)}%)`, swatch: <span className="w-4 border-t-2 border-dashed border-state-stolen" /> },
          { label: "Ideal (linear)", swatch: <span className="w-4 border-t border-dotted border-muted" /> },
          ...(marked
            ? [{ label: `${cores.physical} physical cores (${cores.logical} logical)`, swatch: <span className="w-4 border-t-2 border-dotted border-brand" /> }]
            : []),
        ]}
      />
      <div className="h-[280px]" role="img" aria-label="Speedup versus number of workers, with ideal line and Amdahl curve">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart margin={{ top: 10, right: 16, bottom: 4, left: -12 }}>
            <CartesianGrid strokeDasharray="0" />
            <XAxis dataKey="p" type="number" domain={[1, maxP]} ticks={r.points.map((p) => p.p)} allowDecimals={false} tickLine={false} label={{ value: "workers", position: "insideBottomRight", offset: -2, fontSize: 11, fill: "rgb(var(--muted))" }} />
            <YAxis type="number" domain={[0, yTicks[yTicks.length - 1]]} ticks={yTicks} allowDecimals={false} tickLine={false} width={44} />
            <Tooltip contentStyle={tooltipStyle} labelFormatter={(v) => `${v} workers`} formatter={(v, n) => [`${fmtNum(Number(v), 2)}×`, String(n)]} />
            {marked && <ReferenceLine x={cores.physical} stroke="rgb(var(--brand))" strokeDasharray="2 3" label={{ value: `${cores.physical} physical cores`, position: "insideTopLeft", fontSize: 10, fill: "rgb(var(--brand-text))" }} />}
            <Line data={ideal} dataKey="ideal" name="Ideal" stroke="rgb(var(--muted))" strokeDasharray="2 4" dot={false} isAnimationActive={false} />
            <Line data={curve} dataKey="speedup" name="Amdahl" stroke="rgb(var(--state-stolen))" strokeWidth={2} strokeDasharray="6 4" dot={false} isAnimationActive={false} />
            <Line data={r.points} dataKey="speedup" name="Measured" stroke="rgb(var(--fg))" strokeWidth={2} dot={{ r: 3.5, fill: "rgb(var(--fg))" }} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </>
  );
});

export const EfficiencyChart = memo(function EfficiencyChart({ r }: { r: ScalabilityResults }) {
  const data = r.points.map((p) => ({ p: String(p.p), eff: +(p.efficiency * 100).toFixed(1) }));
  return (
    <div className="h-[240px]" role="img" aria-label="Parallel efficiency per worker count">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 10, right: 32, bottom: 4, left: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="p" tickLine={false} label={{ value: "workers", position: "insideBottomRight", offset: -2, fontSize: 11, fill: "rgb(var(--muted))" }} />
          <YAxis domain={[0, 110]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} tickLine={false} width={48} />
          <Tooltip contentStyle={tooltipStyle} cursor={{ fill: "rgb(var(--panel))" }} labelFormatter={(v) => `${v} workers`} formatter={(v) => [`${v}%`, "Efficiency"]} />
          <ReferenceLine y={100} stroke="rgb(var(--muted))" strokeDasharray="2 4" />
          <ReferenceLine y={80} stroke="rgb(var(--state-completed))" strokeDasharray="4 4" label={{ value: "80%", position: "right", fontSize: 10, fill: "rgb(var(--state-completed-text))" }} />
          <Bar dataKey="eff" radius={[3, 3, 0, 0]} isAnimationActive={false} maxBarSize={44}>
            {data.map((d) => (
              <Cell key={d.p} fill={d.eff >= 80 ? "rgb(var(--fg-2))" : "rgb(var(--state-suspect))"} fillOpacity={d.eff >= 80 ? 0.6 : 0.75} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
});

type PolicyMetric = "makespan_ms" | "p95_ms" | "imbalance";

export const PolicyBars = memo(function PolicyBars({ rows, metric }: { rows: PolicyRow[]; metric: PolicyMetric }) {
  const policies = Array.from(new Set(rows.map((r) => r.policy))) as Policy[];
  const profiles = Array.from(new Set(rows.map((r) => r.profile)));
  const data = profiles.map((profile) => {
    const o: Record<string, string | number> = { profile: PROFILE_LABEL[profile] };
    for (const r of rows.filter((x) => x.profile === profile)) o[r.policy] = r[metric];
    return o;
  });
  const fmt = (v: number) => (metric === "imbalance" ? fmtNum(v, 2) : fmtMs(v));
  const time = metric === "imbalance" ? null : msAxis(Math.max(...rows.map((r) => r[metric])));
  return (
    <div className="h-[220px]" role="img" aria-label={`${metric} per policy and profile`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 10, right: 8, bottom: 0, left: -4 }} barGap={2}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="profile" tickLine={false} />
          {time ? (
            <YAxis tickLine={false} width={52} {...time} />
          ) : (
            <YAxis tickLine={false} width={52} domain={[1, "auto"]} tickFormatter={(v: number) => fmtNum(v, 1)} />
          )}
          <Tooltip contentStyle={tooltipStyle} cursor={{ fill: "rgb(var(--panel))" }} formatter={(v, n) => [fmt(Number(v)), POLICY_LABEL[n as Policy] ?? String(n)]} />
          {policies.map((p) => (
            <Bar key={p} dataKey={p} fill={POLICY_COLOR[p]} radius={[3, 3, 0, 0]} isAnimationActive={false} maxBarSize={28} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
});

export const FaultBars = memo(function FaultBars({ rows }: { rows: FaultRow[] }) {
  const data = rows.map((r) => ({ name: r.scenario === "no_fault" ? "No fault" : r.scenario.replace("kill_", "Kill "), makespan: r.makespan_ms, base: r.scenario === "no_fault" }));
  return (
    <div className="h-[220px]" role="img" aria-label="Makespan per fault scenario">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 10, right: 8, bottom: 0, left: -4 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="name" tickLine={false} />
          <YAxis tickLine={false} width={52} {...msAxis(Math.max(...rows.map((r) => r.makespan_ms)))} />
          <Tooltip contentStyle={tooltipStyle} cursor={{ fill: "rgb(var(--panel))" }} formatter={(v) => [fmtMs(Number(v)), "Makespan"]} />
          <Bar dataKey="makespan" radius={[3, 3, 0, 0]} isAnimationActive={false} maxBarSize={48}>
            {data.map((d) => (
              <Cell key={d.name} fill={d.base ? "rgb(var(--fg-2))" : "rgb(var(--state-dead))"} fillOpacity={d.base ? 0.55 : 0.7} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
});

export function DataTable({ head, rows, align }: { head: string[]; rows: ReactNode[][]; align?: ("l" | "r")[] }) {
  return (
    <div className="scroll-x">
      <table className="w-full min-w-[520px] text-[13px]">
        <thead className="border-b border-border text-xs text-muted">
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={cn("whitespace-nowrap px-3 py-2 font-medium", align?.[i] === "r" ? "text-right" : "text-left")}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className={cn("whitespace-nowrap px-3 py-2", align?.[j] === "r" ? "text-right num" : "text-left")}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
