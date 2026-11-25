/**
 * Dev-only in-browser stand-in for the API process: holds the mock database, drives the
 * simulator at 10 Hz (live runs and experiment runs) and broadcasts the §4.3 messages.
 */
import type { CreateExperimentBody, CreateRunBody, Experiment, RunConfig, ServerMessage } from "@/lib/types";
import {
  buildFixtureExperiments,
  buildFixtureRuns,
  faultRows,
  mockPresets,
  mockSystem,
  policyRows,
  scalabilityResults,
  uuid,
  type StoredRun,
} from "./fixtures";
import { Sim } from "./sim";

type Listener = (msg: ServerMessage) => void;

interface Step {
  label: string;
  name: string;
  config: RunConfig;
}

class MockEngine {
  runs: StoredRun[] = buildFixtureRuns();
  experiments: Experiment[] = buildFixtureExperiments();
  live: { sim: Sim; stored: StoredRun; timer: ReturnType<typeof setInterval> } | null = null;
  activeExperiment: { id: string; cancelled: boolean } | null = null;
  private listeners = new Set<Listener>();

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    fn({ type: "snapshot", data: this.live ? this.live.sim.snapshot() : null });
    return () => this.listeners.delete(fn);
  }

  private broadcast(msg: ServerMessage) {
    for (const fn of this.listeners) fn(msg);
  }

  get busy() {
    return this.live !== null || this.activeExperiment !== null;
  }

  private launch(config: RunConfig, name: string, opts: { experimentId?: string; speedup?: number; onDone?: () => void } = {}) {
    const id = uuid();
    const source = opts.experimentId ? "experiment" : "live";
    const stored: StoredRun = {
      run: {
        id,
        name,
        status: "starting",
        policy: config.policy,
        config,
        metrics: null,
        experiment_id: opts.experimentId ?? null,
        source,
        created_at: new Date().toISOString(),
        finished_at: null,
      },
      result: null,
    };
    this.runs.unshift(stored);
    const sim = new Sim(config, {
      runId: id,
      name,
      source,
      experimentId: opts.experimentId,
      onEvent: (e) => {
        if (!e.type.startsWith("job.")) this.broadcast({ type: "event", data: e });
      },
    });
    const dt = 100 * (opts.speedup ?? 1);
    const timer = setInterval(() => {
      sim.step(dt);
      stored.run.status = sim.status;
      this.broadcast({ type: "snapshot", data: sim.snapshot() });
      if (sim.done) {
        this.finish();
        opts.onDone?.();
      }
    }, 100);
    this.live = { sim, stored, timer };
    this.broadcast({ type: "snapshot", data: sim.snapshot() });
    return stored.run;
  }

  startRun(body: CreateRunBody) {
    const { name, ...config } = body;
    const liveCount = this.runs.filter((r) => r.run.source === "live").length;
    return this.launch(config, name?.trim() || `Run ${liveCount + 1}`);
  }

  private finish() {
    const live = this.live;
    if (!live) return;
    clearInterval(live.timer);
    this.live = null;
    const res = live.sim.result();
    const run = live.stored.run;
    live.stored.result = res;
    run.status = res.status;
    run.metrics = res.metrics;
    run.workers = res.workers;
    run.finished_at = new Date().toISOString();
    this.broadcast({
      type: "run.finished",
      data: { run_id: run.id, name: run.name, source: run.source, status: run.status, metrics: run.metrics },
    });
  }

  stopRun() {
    this.live?.sim.stop();
    this.finish();
  }

  private plan(body: CreateExperimentBody): Step[] {
    const w = body.params.workload;
    const small = { ...w, count: 160, mean_units: 25, arrival: "burst" as const, rate: null };
    const timing = { heartbeat_ms: body.params.heartbeat_ms ?? 250, timeout_ms: body.params.timeout_ms ?? 1000 };
    const reps = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    const speeds = (profile: string, n: number) =>
      mockPresets.worker_profiles.find((p) => p.id === profile)?.speeds_by_count[String(n)] ?? Array(n).fill(1);
    if (body.kind === "scalability") {
      return body.params.worker_counts.flatMap((p) =>
        reps(body.params.repeats).map((r) => ({
          label: `p=${p}, repeat ${r}`,
          name: `Scalability · p=${p} · r${r}`,
          config: {
            policy: body.params.policy ?? "least_loaded",
            workers: Array.from({ length: p }, () => ({ speed: 1 })),
            workload: { ...small, seed: small.seed + r },
            ...timing,
            auto_restart: false,
            faults: [],
          },
        })),
      );
    }
    if (body.kind === "policies") {
      const n = body.params.workers ?? 4;
      return body.params.profiles.flatMap((profile) =>
        body.params.policies.flatMap((policy) =>
          reps(body.params.repeats).map((r) => ({
            label: `${policy.replace("_", " ")} on ${profile.replace("_", " ")}, repeat ${r}`,
            name: `Policies · ${policy} · ${profile} · r${r}`,
            config: {
              policy,
              workers: speeds(profile, n).map((speed: number) => ({ speed })),
              workload: { ...small, size_dist: "skewed" as const, seed: small.seed + r },
              ...timing,
              auto_restart: false,
              faults: [],
            },
          })),
        ),
      );
    }
    const n = body.params.workers ?? 4;
    return Array.from({ length: body.params.kill_count + 1 }, (_, k) => k).flatMap((k) =>
      reps(body.params.repeats).map((r) => ({
        label: `${k === 0 ? "no fault" : `kill ${k}`}, repeat ${r}`,
        name: `Faults · ${k === 0 ? "no fault" : `kill ${k}`} · r${r}`,
        config: {
          policy: body.params.policy,
          workers: Array.from({ length: n }, () => ({ speed: 1 })),
          workload: { ...small, seed: small.seed + r },
          ...timing,
          auto_restart: false,
          faults: Array.from({ length: k }, (_, i) => ({ at_ms: 300, action: "kill" as const, worker: `W${i + 1}`, seconds: null })),
        },
      })),
    );
  }

  startExperiment(body: CreateExperimentBody): Experiment {
    const id = uuid();
    const now = new Date().toISOString();
    const steps = this.plan(body);
    const total = steps.length;
    const exp = {
      ...body,
      id,
      status: "running",
      results: null,
      progress: { done: 0, total, label: steps[0]?.label ?? "" },
      error: null,
      created_at: now,
      started_at: now,
      finished_at: null,
      run_ids: [] as string[],
    } as Experiment;
    this.experiments.unshift(exp);
    this.activeExperiment = { id, cancelled: false };
    const active = this.activeExperiment;

    const runStep = (i: number) => {
      if (active.cancelled) return;
      if (i >= total) {
        this.activeExperiment = null;
        exp.status = "completed";
        exp.finished_at = new Date().toISOString();
        if (exp.kind === "scalability") exp.results = scalabilityResults(exp.params.worker_counts, mockSystem.cpu_physical);
        else if (exp.kind === "policies") exp.results = { rows: policyRows(exp.params.profiles, exp.params.policies), workers: exp.params.workers ?? 4 };
        else exp.results = { rows: faultRows(exp.params.kill_count), workers: exp.params.workers ?? 4, at_ms: 300 };
        this.broadcast({ type: "experiment.finished", data: { experiment_id: id, status: "completed" } });
        return;
      }
      exp.progress = { done: i, total, label: steps[i].label };
      this.broadcast({ type: "experiment.progress", data: { experiment_id: id, ...exp.progress } });
      const run = this.launch(steps[i].config, steps[i].name, {
        experimentId: id,
        speedup: 3,
        onDone: () => {
          exp.progress = { done: i + 1, total, label: steps[i].label };
          this.broadcast({ type: "experiment.progress", data: { experiment_id: id, ...exp.progress } });
          setTimeout(() => runStep(i + 1), 150);
        },
      });
      exp.run_ids?.push(run.id);
    };
    runStep(0);
    return exp;
  }

  cancelExperiment(id: string) {
    const exp = this.experiments.find((e) => e.id === id);
    if (!exp) return null;
    if (this.activeExperiment?.id === id) {
      this.activeExperiment.cancelled = true;
      this.activeExperiment = null;
      if (this.live?.sim.experimentId === id) this.stopRun();
      exp.status = "cancelled";
      exp.finished_at = new Date().toISOString();
      this.broadcast({ type: "experiment.finished", data: { experiment_id: id, status: "cancelled" } });
    }
    return exp;
  }
}

let instance: MockEngine | null = null;

export function mockEngine(): MockEngine {
  if (!instance) instance = new MockEngine();
  return instance;
}
