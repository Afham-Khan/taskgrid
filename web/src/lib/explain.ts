/** Plain-English sentences for engine events and experiment results. */
import { fmtMs, fmtNum, fmtSpeed, plural, POLICY_LABEL, PROFILE_LABEL } from "./format";
import type { EngineEvent, FaultRow, PolicyRow, ScalabilityResults } from "./types";

export type Tone = "neutral" | "busy" | "suspect" | "dead" | "frozen" | "stolen" | "completed";

export interface Described {
  text: string;
  tone: Tone;
}

const stealCount = (jobs: EngineEvent["jobs"]) => (Array.isArray(jobs) ? jobs.length : (jobs ?? 0));

export function describeEvent(e: EngineEvent): Described | null {
  const w = e.worker ?? "A worker";
  switch (e.type) {
    case "run.started":
      return { text: "Run started.", tone: "busy" };
    case "run.completed":
      return { text: "All jobs finished.", tone: "completed" };
    case "run.stopped":
      return { text: "Run stopped by the user.", tone: "neutral" };
    case "run.failed":
      return { text: "The run failed.", tone: "dead" };
    case "run.stalled":
      return { text: "No worker is alive. Jobs wait in the global queue until one is added.", tone: "dead" };
    case "worker.started":
      return { text: `${w} is up${e.speed != null ? ` at ${fmtSpeed(e.speed)} speed` : ""}.`, tone: "neutral" };
    case "worker.added":
      if (e.reason === "restart" && typeof e.replaces === "string")
        return { text: `${w} replaces ${e.replaces} (auto-restart)${e.speed != null ? ` at ${fmtSpeed(e.speed)} speed` : ""}.`, tone: "completed" };
      return { text: `${w} joined the pool${e.speed != null ? ` at ${fmtSpeed(e.speed)} speed` : ""}.`, tone: "completed" };
    case "worker.suspect":
      return { text: `${w} missed its heartbeats and is now suspect.`, tone: "suspect" };
    case "worker.recovered":
      return { text: `${w} is sending heartbeats again.`, tone: "completed" };
    case "worker.hung":
      return {
        text: e.seconds ? `${w} froze for ${e.seconds} s (no work, no heartbeats).` : `${w} froze (no work, no heartbeats).`,
        tone: "frozen",
      };
    case "worker.dead": {
      const n = e.outstanding ?? 0;
      const lead = e.cause === "killed" ? `${w} was killed` : `${w} stopped responding`;
      return {
        text: n > 0 ? `${lead} — ${plural(n, "job")} moved to the queue.` : `${lead}. It had no jobs left.`,
        tone: "dead",
      };
    }
    case "worker.speed":
      return { text: `${w} now runs at ${fmtSpeed(e.speed ?? 1)} speed.`, tone: "neutral" };
    case "steal":
      return {
        text: `${e.thief} was idle and took ${plural(stealCount(e.jobs), "job")} from ${e.victim}.`,
        tone: "stolen",
      };
    case "fault.injected":
      if (e.skipped) return { text: `Scheduled fault skipped: ${w} was already down.`, tone: "neutral" };
      if (e.action === "kill") return { text: `Fault injected: kill ${w}.`, tone: "dead" };
      if (e.action === "hang") return { text: `Fault injected: freeze ${w}.`, tone: "frozen" };
      return null;
    default:
      return null;
  }
}

/* ---------- experiment interpretation ---------- */

export function explainSpeedup(r: ScalabilityResults, cores: { physical: number; logical: number }): string {
  const pts = [...r.points].sort((a, b) => a.p - b.p);
  if (pts.length < 2) return "Run with at least two worker counts to see how speedup grows.";
  const best = pts.reduce((a, b) => (b.speedup > a.speedup ? b : a));
  let plateau: number | null = null;
  for (let i = 1; i < pts.length; i++) {
    const gain = pts[i].speedup / pts[i - 1].speedup - 1;
    const added = pts[i].p / pts[i - 1].p - 1;
    if (added > 0 && gain < added * 0.25) {
      plateau = pts[i - 1].p;
      break;
    }
  }
  const head = `With ${best.p} workers the jobs finish ${fmtNum(best.speedup, 2)}× faster than one process.`;
  const limit = `Amdahl's law with a serial fraction of ${fmtNum(r.amdahl.f * 100, 1)}% caps the speedup at ${fmtNum(1 / r.amdahl.f, 1)}×.`;
  if (plateau !== null) {
    const why = plateau === cores.physical ? `: this machine has ${cores.physical} physical cores (${cores.logical} logical)` : "";
    return `${head} Speedup stops growing after ${plateau} workers${why}. ${limit}`;
  }
  return `${head} ${limit}`;
}

export function explainEfficiency(r: ScalabilityResults): string {
  const pts = [...r.points].sort((a, b) => a.p - b.p);
  const good = pts.filter((p) => p.efficiency >= 0.8);
  const last = pts[pts.length - 1];
  if (last.efficiency >= 0.8)
    return `Efficiency stays above 80% for every worker count measured (${fmtNum(last.efficiency * 100, 0)}% at ${last.p} workers): each added worker is still well used.`;
  const keep = good.length ? `Efficiency stays above 80% up to ${good[good.length - 1].p} workers` : "Efficiency drops below 80% early";
  return `${keep}, then falls to ${fmtNum(last.efficiency * 100, 0)}% at ${last.p} workers: extra workers spend more time waiting for a core than computing.`;
}

export function explainKarpFlatt(r: ScalabilityResults): string {
  const kf = r.points.filter((p) => p.karp_flatt != null).sort((a, b) => a.p - b.p);
  if (kf.length < 2) return "Karp–Flatt needs at least two parallel measurements.";
  const first = kf[0].karp_flatt!;
  const last = kf[kf.length - 1].karp_flatt!;
  if (last > first * 1.5)
    return `The measured serial fraction rises from ${fmtNum(first * 100, 1)}% to ${fmtNum(last * 100, 1)}%. Overhead grows with more workers (messaging, scheduling, core contention), not just a fixed serial part.`;
  return `The measured serial fraction stays near ${fmtNum(((first + last) / 2) * 100, 1)}%, so the slowdown comes from a fixed serial part of the work, as Amdahl's law assumes.`;
}

export function explainPolicies(rows: PolicyRow[], metric: "makespan_ms" | "p95_ms" | "imbalance"): string {
  const profiles = Array.from(new Set(rows.map((r) => r.profile)));
  const parts = profiles.map((profile) => {
    const rs = rows.filter((r) => r.profile === profile);
    const best = rs.reduce((a, b) => (b[metric] < a[metric] ? b : a));
    const worst = rs.reduce((a, b) => (b[metric] > a[metric] ? b : a));
    const gain = metric === "imbalance" ? null : (1 - best[metric] / worst[metric]) * 100;
    const val = metric === "imbalance" ? `${fmtNum(best.imbalance, 2)} vs ${fmtNum(worst.imbalance, 2)}` : `${fmtNum(gain ?? 0, 0)}% lower than ${POLICY_LABEL[worst.policy].toLowerCase()}`;
    return `on ${PROFILE_LABEL[profile].toLowerCase()} workers ${POLICY_LABEL[best.policy].toLowerCase()} is best (${val})`;
  });
  const what = metric === "makespan_ms" ? "Total time" : metric === "p95_ms" ? "Tail latency" : "Load imbalance";
  return `${what}: ${parts.join("; ")}. Mixed speeds punish policies that ignore load.`;
}

export function explainFaults(rows: FaultRow[]): string {
  const faults = rows.filter((r) => r.scenario !== "no_fault");
  if (!faults.length) return "No fault scenarios in this experiment.";
  const lost = rows.reduce((a, r) => a + r.lost, 0);
  const worst = faults.reduce((a, b) => (b.overhead_pct > a.overhead_pct ? b : a));
  const det = faults.flatMap((r) => (r.detection_ms == null ? [] : [r.detection_ms]));
  const detection = det.length ? ` Failures were detected in about ${fmtMs(det.reduce((a, b) => a + b, 0) / det.length)}.` : "";
  return `${lost === 0 ? "No job was lost in any scenario." : `${lost} jobs were lost.`}${detection} The worst case, ${worst.scenario.replace("_", " ")}, added ${fmtNum(worst.overhead_pct, 1)}% to the total time: the cost of redoing the lost workers' share.`;
}
