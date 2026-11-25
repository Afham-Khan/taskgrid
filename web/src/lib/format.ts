import type { Metrics, Policy, RunStatus, ScalabilityResults, WorkerProfileId, WorkloadKind } from "./types";

export const POLICY_LABEL: Record<Policy, string> = {
  round_robin: "Round robin",
  least_loaded: "Least loaded",
  work_stealing: "Work stealing",
};

export const POLICY_SHORT: Record<Policy, string> = {
  round_robin: "RR",
  least_loaded: "LL",
  work_stealing: "WS",
};

export const POLICY_HINT: Record<Policy, string> = {
  round_robin: "Hands jobs to workers in turn. Ignores load and speed.",
  least_loaded: "Keeps jobs in a global queue and gives each worker at most two at a time, so fast workers take more.",
  work_stealing: "Round robin placement; idle workers take half of the busiest queue.",
};

/** Policy color tokens, consistent across every chart. */
export const POLICY_COLOR: Record<Policy, string> = {
  round_robin: "rgb(var(--policy-rr))",
  least_loaded: "rgb(var(--policy-ll))",
  work_stealing: "rgb(var(--policy-ws))",
};

export const POLICY_BG: Record<Policy, string> = {
  round_robin: "bg-policy-rr",
  least_loaded: "bg-policy-ll",
  work_stealing: "bg-policy-ws",
};

export const PROFILE_LABEL: Record<WorkerProfileId, string> = {
  equal: "Equal",
  one_slow: "One slow",
  mixed: "Mixed",
  slow_half: "Slow half",
};

export const KIND_LABEL: Record<WorkloadKind, string> = {
  hash: "Hash",
  primes: "Primes",
  montecarlo: "Monte Carlo",
  matmul: "Matmul",
  mixed: "Mixed",
};

export const STATUS_LABEL: Record<RunStatus, string> = {
  starting: "Starting",
  running: "Running",
  stalled: "Stalled",
  completed: "Completed",
  stopped: "Stopped",
  failed: "Failed",
};

const nf = new Intl.NumberFormat("en-US");

export function fmtInt(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return "–";
  return nf.format(Math.round(n));
}

export function fmtNum(n: number | null | undefined, digits = 1): string {
  if (n == null || Number.isNaN(n)) return "–";
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 840 ms, 4.21 s, 2m 05s */
export function fmtMs(ms: number | null | undefined): string {
  if (ms == null || Number.isNaN(ms)) return "–";
  if (ms < 1000) return `${Math.round(ms)}\u00a0ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}\u00a0s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

/** Short axis label: 0, 250 ms, 1 s, 2.5 s, 1m 30s */
export function fmtTick(ms: number): string {
  if (ms === 0) return "0";
  if (ms < 1000) return `${Math.round(ms)}\u00a0ms`;
  if (ms < 60_000) return `${+(ms / 1000).toFixed(2)}\u00a0s`;
  return fmtMs(ms);
}

/** A 1, 2 or 5 × 10ⁿ step that splits `span` into about `target` parts. */
export function niceStep(span: number, target: number): number {
  const raw = Math.max(span, 1e-9) / Math.max(1, target);
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}

/** Evenly spaced ticks on multiples of a nice step, inside [min, max]. */
export function niceTicks(min: number, max: number, target: number, minStep = 0): number[] {
  const step = Math.max(minStep, niceStep(max - min, target));
  const out: number[] = [];
  for (let t = Math.ceil(min / step) * step; t <= max + step * 1e-9; t += step) out.push(+t.toFixed(6));
  return out;
}

/** Stopwatch style for the live clock: 00:04.2 */
export function fmtClock(ms: number): string {
  const total = Math.max(0, ms) / 1000;
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(1).padStart(4, "0")}`;
}

/** Speed is a share of full CPU speed (0.1–1.0). */
export function fmtSpeed(s: number): string {
  return `${Math.round(s * 100)}%`;
}

const SPEED_NAMES: Record<string, string> = { "1": "Full", "0.75": "75%", "0.5": "Half", "0.25": "Quarter" };

export function speedLabel(s: number): string {
  return SPEED_NAMES[String(s)] ?? fmtSpeed(s);
}

export function fmtPct(x: number | null | undefined, digits = 0): string {
  if (x == null || Number.isNaN(x)) return "–";
  return `${(x * 100).toFixed(digits)}%`;
}

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function fmtRelative(iso: string | null | undefined): string {
  if (!iso) return "–";
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), "second");
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  return rtf.format(Math.round(diff / 86400), "day");
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "–";
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}

/** Jobs a stopped run never completed. Rows stored before `dropped` existed counted them as `lost`. */
export function droppedJobs(m: Metrics): number {
  return m.dropped ?? m.lost;
}

/** Physical and logical cores of a scalability result; older results only stored the logical count. */
export function coreCounts(r: ScalabilityResults, systemPhysical?: number | null): { physical: number; logical: number } {
  const logical = r.cores_logical ?? r.cores;
  return { physical: r.cores_physical ?? systemPhysical ?? logical, logical };
}
