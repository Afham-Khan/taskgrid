import type {
  Experiment,
  FaultRow,
  Policy,
  PolicyRow,
  Presets,
  Run,
  RunConfig,
  RunSource,
  ScalabilityResults,
  SystemInfo,
  WorkerProfileId,
  WorkloadSpec,
} from "@/lib/types";
import { rng, runHeadless, type SimResult } from "./sim";

export const mockSystem: SystemInfo = {
  cpu_logical: 12,
  cpu_physical: 6,
  platform: "Windows-11-10.0.26200",
  python: "3.12.7",
  units_per_ms: { hash: 1840, primes: 2210, montecarlo: 1530, matmul: 960 },
  max_workers: 16,
};

const repeat = (pattern: number[], n = 16) => Array.from({ length: n }, (_, i) => pattern[i % pattern.length]);

function profile(id: WorkerProfileId, label: string, description: string, forCount: (n: number) => number[]) {
  const speeds_by_count: Record<string, number[]> = {};
  for (let n = 1; n <= 16; n++) speeds_by_count[String(n)] = forCount(n);
  return { id, label, description, speeds: forCount(4), speeds_by_count };
}

export const mockPresets: Presets = {
  worker_profiles: [
    profile("equal", "Equal", "Every worker runs at full speed.", (n) => repeat([1], n)),
    profile("one_slow", "One slow", "W1 runs at a quarter speed, the rest at full speed.", (n) => [0.25, ...repeat([1], n - 1)]),
    profile("mixed", "Mixed", "A blend of full-speed and slower machines.", (n) => repeat([1, 0.5, 1, 0.75], n)),
    profile("slow_half", "Slow half", "Half of the workers run at half speed.", (n) =>
      Array.from({ length: n }, (_, i) => (i < Math.floor(n / 2) ? 0.5 : 1)),
    ),
  ],
  defaults: { policy: "work_stealing", heartbeat_ms: 250, timeout_ms: 1000, auto_restart: true },
  workloads: [
    {
      id: "quick_demo",
      label: "Quick demo",
      description: "800 mixed jobs, heavy-tailed sizes, all at once.",
      workload: { kind: "mixed", count: 800, size_dist: "skewed", mean_units: 40, arrival: "burst", rate: null, seed: 7 },
    },
    {
      id: "uniform",
      label: "Uniform batch",
      description: "1,000 hash jobs of similar size.",
      workload: { kind: "hash", count: 1000, size_dist: "uniform", mean_units: 30, arrival: "burst", rate: null, seed: 11 },
    },
    {
      id: "stream",
      label: "Steady stream",
      description: "Jobs arrive over time at 120 jobs/s.",
      workload: { kind: "mixed", count: 1200, size_dist: "uniform", mean_units: 25, arrival: "stream", rate: 120, seed: 21 },
    },
    {
      id: "heavy",
      label: "Heavy tail",
      description: "A few very large matmul jobs among many small ones.",
      workload: { kind: "matmul", count: 600, size_dist: "skewed", mean_units: 60, arrival: "burst", rate: null, seed: 5 },
    },
  ],
};

export interface StoredRun {
  run: Run;
  result: SimResult | null;
}

const POLICIES: Policy[] = ["round_robin", "least_loaded", "work_stealing"];
const PROFILES: WorkerProfileId[] = ["equal", "one_slow", "mixed", "slow_half"];

function iso(msAgo: number) {
  return new Date(Date.now() - msAgo).toISOString();
}

export function uuid(r: () => number = Math.random) {
  const h = () => Math.floor(r() * 16).toString(16);
  const s = (n: number) => Array.from({ length: n }, h).join("");
  return `${s(8)}-${s(4)}-4${s(3)}-a${s(3)}-${s(12)}`;
}

export function buildFixtureRuns(): StoredRun[] {
  const r = rng(424242);
  const out: StoredRun[] = [];
  const total = 38;
  for (let i = 0; i < total; i++) {
    const policy = POLICIES[i % 3];
    const profileId = PROFILES[Math.floor(r() * PROFILES.length)];
    const n = [2, 4, 4, 6, 8][Math.floor(r() * 5)];
    const speeds = mockPresets.worker_profiles.find((p) => p.id === profileId)!.speeds_by_count[String(n)];
    const preset = mockPresets.workloads[Math.floor(r() * mockPresets.workloads.length)].workload;
    const workload: WorkloadSpec = { ...preset, count: Math.round(preset.count * (0.3 + r() * 0.4)), seed: 100 + i };
    const withFault = r() < 0.35;
    const config: RunConfig = {
      policy,
      workers: speeds.map((speed) => ({ speed })),
      workload,
      heartbeat_ms: 250,
      timeout_ms: 1000,
      auto_restart: r() < 0.5,
      faults: withFault ? [{ at_ms: 900, action: r() < 0.6 ? "kill" : "hang", worker: `W${1 + Math.floor(r() * n)}`, seconds: null }] : [],
    };
    const source: RunSource = i % 5 === 3 ? "experiment" : "live";
    const id = uuid(r);
    const name = source === "experiment" ? `Scalability p=${n} #${(i % 3) + 1}` : `Run ${total - i}`;
    const stopped = i % 11 === 7;
    const failed = i === 23;
    const status = failed ? "failed" : stopped ? "stopped" : "completed";
    const createdAgo = i * 3.4 * 3600_000 + Math.floor(r() * 1800_000);
    out.push({
      run: {
        id,
        name,
        status,
        policy,
        config,
        metrics: null,
        experiment_id: null,
        source,
        created_at: iso(createdAgo),
        finished_at: iso(createdAgo - 9_000),
      },
      result: null,
    });
  }
  return out;
}

/** Fills metrics/jobs by simulating the run once (lazily, so startup stays fast). */
export function materialize(s: StoredRun): StoredRun {
  if (s.result || ["starting", "running", "stalled"].includes(s.run.status)) return s;
  const res = runHeadless(s.run.config, s.run.id, s.run.name);
  s.result = res;
  s.run.metrics = s.run.status === "failed" ? null : res.metrics;
  if (s.run.status === "stopped" && s.run.metrics) {
    const completed = Math.round(s.run.metrics.completed * 0.6);
    s.run.metrics = { ...s.run.metrics, completed, lost: 0, dropped: s.run.metrics.completed - completed };
  }
  s.run.workers = res.workers;
  return s;
}

/* ---------- experiments ---------- */

const baseWorkload: WorkloadSpec = {
  kind: "mixed",
  count: 2000,
  size_dist: "uniform",
  mean_units: 40,
  arrival: "burst",
  rate: null,
  seed: 42,
};

export function scalabilityResults(counts: number[], cores: number): ScalabilityResults {
  const serial = 82_400;
  const f = 0.062;
  const r = rng(99);
  const points = counts.map((p) => {
    const effP = p <= cores ? p : cores + (p - cores) * 0.12;
    const ideal = 1 / (f + (1 - f) / effP);
    const speedup = p === 1 ? 0.97 : ideal * (0.96 + r() * 0.03);
    const t = serial / speedup;
    const kf = p === 1 ? null : (1 / speedup - 1 / p) / (1 - 1 / p);
    return {
      p,
      t_ms: Math.round(t),
      t_ms_std: Math.round(t * (0.01 + r() * 0.025)),
      speedup: +speedup.toFixed(3),
      efficiency: +(speedup / p).toFixed(3),
      karp_flatt: kf === null ? null : +kf.toFixed(4),
    };
  });
  const maxP = Math.max(...counts);
  const curve = Array.from({ length: maxP * 2 }, (_, i) => {
    const p = 1 + i * 0.5;
    return { p, speedup: +(1 / (f + (1 - f) / p)).toFixed(3) };
  }).filter((c) => c.p <= maxP);
  return { points, serial_ms: serial, amdahl: { f, curve }, cores: mockSystem.cpu_logical, cores_logical: mockSystem.cpu_logical, cores_physical: cores };
}

export function policyRows(profiles: WorkerProfileId[], policies: Policy[]): PolicyRow[] {
  const base: Record<Policy, { m: number; p95: number; imb: number }> = {
    round_robin: { m: 14_800, p95: 9_600, imb: 1.42 },
    least_loaded: { m: 11_900, p95: 7_100, imb: 1.14 },
    work_stealing: { m: 10_600, p95: 5_900, imb: 1.05 },
  };
  const pen: Record<WorkerProfileId, number> = { equal: 1, one_slow: 1.22, mixed: 1.35, slow_half: 1.4 };
  const rows: PolicyRow[] = [];
  for (const profile of profiles)
    for (const policy of policies) {
      const k = policy === "round_robin" ? pen[profile] : 1 + (pen[profile] - 1) * (policy === "least_loaded" ? 0.35 : 0.18);
      const makespan = Math.round(base[policy].m * k * (profile === "equal" ? 0.82 : 1));
      const p95 = Math.round(base[policy].p95 * k);
      rows.push({
        policy,
        profile,
        makespan_ms: makespan,
        makespan_ms_std: Math.round(makespan * 0.025),
        p95_ms: p95,
        p95_ms_std: Math.round(p95 * 0.04),
        imbalance: +(profile === "equal" ? 1 + (base[policy].imb - 1) * 0.3 : base[policy].imb * (k * 0.9)).toFixed(2),
        steals: policy === "work_stealing" ? Math.round(40 * k) : 0,
      });
    }
  return rows;
}

export function faultRows(killCount: number): FaultRow[] {
  const base = 10_400;
  const rows: FaultRow[] = [
    { scenario: "no_fault", makespan_ms: base, makespan_ms_std: 180, overhead_pct: 0, detection_ms: null, recovery_ms: null, lost: 0, duplicates: 0 },
  ];
  for (let k = 1; k <= killCount; k++) {
    const m = Math.round(base * (1 + 0.075 * k + 0.012 * k * k));
    rows.push({
      scenario: `kill_${k}`,
      makespan_ms: m,
      makespan_ms_std: Math.round(m * 0.022),
      overhead_pct: +(((m - base) / base) * 100).toFixed(1),
      detection_ms: 1000 + 40 + k * 18,
      detection_ms_std: 22,
      recovery_ms: 640 + k * 210,
      recovery_ms_std: 60 + k * 15,
      lost: 0,
      duplicates: k === 3 ? 1 : 0,
    });
  }
  return rows;
}

export function buildFixtureExperiments(): Experiment[] {
  const t = (h: number) => iso(h * 3600_000);
  return [
    {
      id: uuid(rng(1)),
      kind: "scalability",
      status: "completed",
      params: { workload: baseWorkload, worker_counts: [1, 2, 4, 6, 8, 12], repeats: 3, policy: "least_loaded" },
      run_ids: [],
      results: scalabilityResults([1, 2, 4, 6, 8, 12], mockSystem.cpu_physical),
      progress: { done: 18, total: 18, label: "Done" },
      error: null,
      created_at: t(5),
      started_at: t(5),
      finished_at: t(4.9),
    },
    {
      id: uuid(rng(2)),
      kind: "policies",
      status: "completed",
      params: {
        workload: { ...baseWorkload, size_dist: "skewed" },
        profiles: ["equal", "mixed"],
        policies: ["round_robin", "least_loaded", "work_stealing"],
        repeats: 3,
        workers: 4,
      },
      run_ids: [],
      results: { rows: policyRows(["equal", "mixed"], ["round_robin", "least_loaded", "work_stealing"]), workers: 4 },
      progress: { done: 18, total: 18, label: "Done" },
      error: null,
      created_at: t(26),
      started_at: t(26),
      finished_at: t(25.8),
    },
    {
      id: uuid(rng(3)),
      kind: "faults",
      status: "completed",
      params: { workload: baseWorkload, policy: "work_stealing", kill_count: 3, at_fraction: 0.3, repeats: 3, workers: 4 },
      run_ids: [],
      results: { rows: faultRows(3), workers: 4, at_ms: 3120 },
      progress: { done: 12, total: 12, label: "Done" },
      error: null,
      created_at: t(49),
      started_at: t(49),
      finished_at: t(48.8),
    },
    {
      id: uuid(rng(4)),
      kind: "scalability",
      status: "cancelled",
      params: { workload: baseWorkload, worker_counts: [1, 2, 4, 8], repeats: 3 },
      results: null,
      progress: { done: 5, total: 12, label: "p=4, repeat 2" },
      error: null,
      created_at: t(73),
      started_at: t(73),
      finished_at: t(72.9),
    },
  ];
}

export const defaultWorkload = baseWorkload;
