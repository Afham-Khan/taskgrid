import type { Presets, RunConfig, SystemInfo, WorkloadSpec } from "@/lib/types";

export const QUICK_DEMO_ID = "quick_demo";

export const FALLBACK_WORKLOAD: WorkloadSpec = {
  kind: "mixed",
  count: 300,
  size_dist: "uniform",
  mean_units: 60,
  arrival: "burst",
  rate: 50,
  seed: 42,
};

/** Speeds are 0.1–1.0 of the real CPU: a worker can be slower, never faster. */
export const SPEED_OPTIONS = [1, 0.75, 0.5, 0.25, 0.1];

export function speedsFor(presets: Presets | null, profileId: string, n: number): number[] {
  const p = presets?.worker_profiles.find((x) => x.id === profileId);
  const exact = p?.speeds_by_count?.[String(n)];
  return Array.from({ length: n }, (_, i) => exact?.[i] ?? p?.speeds[i % Math.max(1, p.speeds.length)] ?? 1);
}

/** Work stealing on mixed-speed workers, one worker killed mid-run: shows every feature in ~10 s. */
export function quickDemoConfig(presets: Presets | null, system: SystemInfo | null): RunConfig {
  const n = Math.min(6, system?.max_workers ?? 6);
  const workload = presets?.workloads.find((w) => w.id === QUICK_DEMO_ID)?.workload ?? presets?.workloads[0]?.workload ?? FALLBACK_WORKLOAD;
  return {
    policy: "work_stealing",
    workers: speedsFor(presets, "mixed", n).map((speed) => ({ speed })),
    workload,
    heartbeat_ms: 250,
    timeout_ms: 1000,
    auto_restart: true,
    faults: [{ at_ms: 2500, action: "kill", worker: "W3", seconds: null }],
  };
}
