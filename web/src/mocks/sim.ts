/**
 * Dev-only simulator of the TaskGrid engine (§2). It follows the same rules as the real
 * scheduler (policies, heartbeats, suspect/dead, fencing, re-queue, steals) so the
 * dashboard can be built and checked without the Python backend.
 */
import type {
  EngineEvent,
  JobKind,
  Metrics,
  QueueItem,
  RunConfig,
  RunEvent,
  RunSource,
  RunJob,
  RunWorker,
  Snapshot,
  SnapshotStatus,
  WorkerSnapshot,
  WorkerState,
  WorkloadSpec,
} from "@/lib/types";

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS: JobKind[] = ["hash", "primes", "montecarlo", "matmul"];

interface SimJob {
  id: number;
  kind: JobKind;
  units: number;
  attempt: number;
  arrival_ms: number;
  submitted: boolean;
  started_ms: number | null;
  completed_ms: number | null;
  worker: string | null;
  steals: number;
}

interface SimWorker {
  id: string;
  pid: number;
  speed: number;
  baseSpeed: number;
  state: WorkerState;
  queue: number[];
  current: number | null;
  currentStart: number;
  currentExpected: number;
  remaining: number;
  completed: number;
  busy_ms: number;
  born_ms: number;
  died_ms: number | null;
  cause: "killed" | "timeout" | null;
  lastHb: number;
  killed: boolean;
  hungUntil: number | null;
  faultAt: number | null;
}

export function generateJobs(w: WorkloadSpec): SimJob[] {
  const r = rng(w.seed * 7919 + 13);
  const jobs: SimJob[] = [];
  let t = 0;
  for (let i = 0; i < w.count; i++) {
    const kind = w.kind === "mixed" ? KINDS[Math.floor(r() * KINDS.length)] : w.kind;
    let units = w.mean_units;
    if (w.size_dist === "uniform") units = w.mean_units * (0.5 + r());
    if (w.size_dist === "skewed") {
      const alpha = 1.7;
      const xm = (w.mean_units * (alpha - 1)) / alpha;
      units = Math.min(xm / Math.pow(1 - r(), 1 / alpha), w.mean_units * 14);
    }
    if (w.arrival === "stream") t += (-Math.log(1 - r()) / Math.max(1, w.rate ?? 50)) * 1000;
    jobs.push({
      id: i + 1,
      kind,
      units: Math.max(1, Math.round(units)),
      attempt: 0,
      arrival_ms: Math.round(t),
      submitted: false,
      started_ms: null,
      completed_ms: null,
      worker: null,
      steals: 0,
    });
  }
  return jobs;
}

function pct(sorted: number[], p: number) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

export interface SimResult {
  status: "completed" | "stopped";
  metrics: Metrics;
  jobs: RunJob[];
  workers: RunWorker[];
  events: RunEvent[];
}

export class Sim {
  t = 0;
  status: SnapshotStatus = "starting";
  source: RunSource = "live";
  experimentId: string | null = null;
  readonly config: RunConfig;
  readonly runId: string;
  name: string;
  private jobs: SimJob[];
  private byId = new Map<number, SimJob>();
  private workers: SimWorker[] = [];
  private globalQueue: number[] = [];
  private rrIndex = 0;
  private nextWorker = 1;
  private pid: () => number;
  private faults: RunConfig["faults"];
  private stored: RunEvent[] = [];
  private eventSeq = 1;
  private counters = { reassigned: 0, steals: 0, stolen_jobs: 0, duplicates: 0, failures: 0 };
  private detection: number[] = [];
  private recoveryTrack: { deadAt: number; jobs: Set<number> }[] = [];
  private recovery: number[] = [];
  private stalledEmitted = false;
  private completedCount = 0;
  private recentDone: number[] = [];

  constructor(
    config: RunConfig,
    opts: { runId: string; name: string; onEvent?: (e: EngineEvent) => void; source?: RunSource; experimentId?: string },
  ) {
    this.source = opts.source ?? "live";
    this.experimentId = opts.experimentId ?? null;
    this.config = config;
    this.runId = opts.runId;
    this.name = opts.name;
    this.onEvent = opts.onEvent;
    this.jobs = generateJobs(config.workload);
    for (const j of this.jobs) this.byId.set(j.id, j);
    const prng = rng(config.workload.seed + 101);
    this.pid = () => 4000 + Math.floor(prng() * 52000);
    this.faults = [...config.faults].sort((a, b) => a.at_ms - b.at_ms);
    this.emit({ type: "run.started", t: 0 });
    for (const spec of config.workers) this.spawn(spec.speed, false);
  }

  private onEvent?: (e: EngineEvent) => void;

  private emit(e: EngineEvent) {
    if (!e.type.startsWith("job.")) {
      const { type, t, ...payload } = e;
      this.stored.push({ id: this.eventSeq++, t_ms: Math.round(t), type, payload });
    }
    this.onEvent?.(e);
  }

  /** Matches the API: worker controls only while the run is "running" (409 otherwise). */
  get controllable() {
    return this.status === "running" || this.status === "stalled";
  }

  get done() {
    return this.status === "completed" || this.status === "stopped" || this.status === "failed";
  }

  private alive() {
    return this.workers.filter((w) => w.state !== "dead" && w.state !== "suspect" && w.state !== "starting");
  }

  private spawn(speed: number, announced: boolean) {
    const w: SimWorker = {
      id: `W${this.nextWorker++}`,
      pid: this.pid(),
      speed,
      baseSpeed: speed,
      state: "starting",
      queue: [],
      current: null,
      currentStart: 0,
      currentExpected: 0,
      remaining: 0,
      completed: 0,
      busy_ms: 0,
      born_ms: this.t,
      died_ms: null,
      cause: null,
      lastHb: this.t,
      killed: false,
      hungUntil: null,
      faultAt: null,
    };
    this.workers.push(w);
    this.emit({ type: announced ? "worker.added" : "worker.started", t: this.t, worker: w.id, speed, pid: w.pid });
    return w;
  }

  private outstanding(w: SimWorker) {
    return w.queue.length + (w.current !== null ? 1 : 0);
  }

  private pick(): SimWorker | null {
    const alive = this.alive();
    if (!alive.length) return null;
    if (this.config.policy === "least_loaded") {
      let best = alive[0];
      for (const w of alive) if (this.outstanding(w) < this.outstanding(best)) best = w;
      return best;
    }
    const all = this.workers;
    for (let i = 0; i < all.length; i++) {
      const w = all[(this.rrIndex + i) % all.length];
      if (alive.includes(w)) {
        this.rrIndex = (this.rrIndex + i + 1) % all.length;
        return w;
      }
    }
    return alive[0];
  }

  private dispatch(jobId: number, reason: "policy" | "retry") {
    const w = this.pick();
    const job = this.byId.get(jobId)!;
    if (!w) {
      this.globalQueue.push(jobId);
      job.worker = null;
      return;
    }
    w.queue.push(jobId);
    job.worker = w.id;
    this.emit({ type: "job.assigned", t: this.t, worker: w.id, job_id: jobId, reason });
  }

  kill(wid: string) {
    const w = this.workers.find((x) => x.id === wid);
    if (!w || w.state === "dead" || w.killed) return false;
    w.killed = true;
    w.faultAt = this.t;
    this.emit({ type: "fault.injected", t: this.t, action: "kill", worker: wid });
    return true;
  }

  hang(wid: string, seconds: number | null) {
    const w = this.workers.find((x) => x.id === wid);
    if (!w || w.state === "dead") return false;
    w.hungUntil = seconds == null ? Number.POSITIVE_INFINITY : this.t + seconds * 1000;
    w.faultAt = this.t;
    this.emit({ type: "fault.injected", t: this.t, action: "hang", worker: wid, seconds });
    this.emit({ type: "worker.hung", t: this.t, worker: wid, seconds });
    return true;
  }

  setSpeed(wid: string, speed: number) {
    const w = this.workers.find((x) => x.id === wid);
    if (!w || w.state === "dead") return false;
    if (w.current !== null) {
      const ratio = w.speed / speed;
      w.remaining *= ratio;
      w.currentExpected = this.t - w.currentStart + w.remaining;
    }
    w.speed = speed;
    this.emit({ type: "worker.speed", t: this.t, worker: wid, speed });
    return true;
  }

  addWorker(speed: number) {
    return this.spawn(speed, true).id;
  }

  stop() {
    if (this.done) return;
    this.status = "stopped";
    this.emit({ type: "run.stopped", t: this.t });
  }

  step(dt: number) {
    if (this.done) return;
    const t0 = this.t;
    this.t += dt;
    const t = this.t;

    while (this.faults.length && this.faults[0].at_ms <= t) {
      const f = this.faults.shift()!;
      if (f.action === "kill") this.kill(f.worker);
      else this.hang(f.worker, f.seconds ?? null);
    }

    for (const j of this.jobs) {
      if (j.submitted || j.arrival_ms > t) continue;
      j.submitted = true;
      this.dispatch(j.id, "policy");
    }

    if (this.status === "starting" && t >= 200) this.status = "running";

    const hb = this.config.heartbeat_ms;
    for (const w of this.workers) {
      if (w.state === "dead") continue;
      const frozen = w.killed || (w.hungUntil !== null && w.hungUntil > t);
      if (w.hungUntil !== null && w.hungUntil <= t) w.hungUntil = null;
      if (frozen) continue;
      if (w.state === "starting" && t - w.born_ms >= 150) w.state = "idle";
      if (t - w.lastHb >= hb) w.lastHb = t - ((t - w.born_ms) % hb);
      if (w.state === "starting") continue;
      let budget = dt;
      let clock = t0;
      while (budget > 0) {
        if (w.current === null) {
          const next = w.queue.shift();
          if (next === undefined) break;
          const job = this.byId.get(next)!;
          w.current = next;
          w.remaining = job.units / w.speed;
          w.currentStart = clock;
          w.currentExpected = w.remaining;
          job.started_ms = clock;
        }
        const used = Math.min(budget, w.remaining);
        w.remaining -= used;
        budget -= used;
        clock += used;
        w.busy_ms += used;
        if (w.remaining <= 1e-6) {
          const job = this.byId.get(w.current!)!;
          w.current = null;
          if (job.completed_ms === null) {
            job.completed_ms = clock;
            job.worker = w.id;
            this.completedCount++;
            this.recentDone.push(clock);
            w.completed++;
            this.trackRecovery(job.id, clock);
          } else {
            this.counters.duplicates++;
          }
        }
      }
      if (w.state !== "suspect") w.state = w.current !== null ? "busy" : "idle";
    }

    this.detectFailures();

    if (this.globalQueue.length && this.alive().length) {
      const pending = this.globalQueue.splice(0);
      for (const id of pending) this.dispatch(id, "retry");
    }

    if (this.config.policy === "work_stealing") this.steal();

    const stalled = this.workers.every((w) => w.state === "dead") && this.completedCount < this.jobs.length;
    if (stalled && !this.stalledEmitted) {
      this.stalledEmitted = true;
      this.status = "stalled";
      this.emit({ type: "run.stalled", t });
    } else if (!stalled && this.status === "stalled") {
      this.status = "running";
      this.stalledEmitted = false;
    }

    if (this.completedCount >= this.jobs.length) {
      this.status = "completed";
      this.emit({ type: "run.completed", t });
    }
  }

  private trackRecovery(jobId: number, at: number) {
    for (const r of this.recoveryTrack) {
      if (r.jobs.delete(jobId) && r.jobs.size === 0) this.recovery.push(at - r.deadAt);
    }
  }

  private detectFailures() {
    const { heartbeat_ms: hb, timeout_ms } = this.config;
    for (const w of [...this.workers]) {
      if (w.state === "dead" || w.state === "starting") continue;
      const silence = this.t - w.lastHb;
      if (silence > timeout_ms) {
        this.declareDead(w);
      } else if (silence > 2 * hb && w.state !== "suspect") {
        w.state = "suspect";
        this.emit({ type: "worker.suspect", t: this.t, worker: w.id, silence_ms: silence });
      } else if (silence <= 2 * hb && w.state === "suspect") {
        w.state = w.current !== null ? "busy" : "idle";
        this.emit({ type: "worker.recovered", t: this.t, worker: w.id });
      }
    }
  }

  private declareDead(w: SimWorker) {
    const lost = [...(w.current !== null ? [w.current] : []), ...w.queue];
    w.state = "dead";
    w.died_ms = this.t;
    w.cause = w.killed ? "killed" : "timeout";
    w.queue = [];
    w.current = null;
    this.counters.failures++;
    if (w.faultAt !== null) this.detection.push(this.t - w.faultAt);
    this.emit({ type: "worker.dead", t: this.t, worker: w.id, cause: w.cause, outstanding: lost.length });
    for (const id of lost) {
      const job = this.byId.get(id)!;
      job.attempt += 1;
      job.started_ms = null;
      this.counters.reassigned++;
      this.emit({ type: "job.requeued", t: this.t, job_id: id, attempt: job.attempt });
      this.globalQueue.push(id);
      job.worker = null;
    }
    if (lost.length) this.recoveryTrack.push({ deadAt: this.t, jobs: new Set(lost) });
    if (this.config.auto_restart) this.spawn(w.baseSpeed, true);
  }

  private steal() {
    const responsive = (w: SimWorker) => !w.killed && (w.hungUntil === null || w.hungUntil <= this.t);
    for (const thief of this.alive()) {
      if (thief.current !== null || thief.queue.length) continue;
      let victim: SimWorker | null = null;
      for (const w of this.alive()) {
        if (w === thief || !responsive(w) || w.queue.length < 2) continue;
        if (!victim || w.queue.length > victim.queue.length) victim = w;
      }
      if (!victim) continue;
      const n = Math.ceil(victim.queue.length / 2);
      const taken = victim.queue.splice(victim.queue.length - n, n);
      for (const id of taken) {
        const job = this.byId.get(id)!;
        job.steals += 1;
        job.worker = thief.id;
      }
      thief.queue.push(...taken);
      this.counters.steals++;
      this.counters.stolen_jobs += taken.length;
      this.emit({ type: "steal", t: this.t, thief: thief.id, victim: victim.id, jobs: taken });
    }
  }

  private item(id: number): QueueItem {
    const j = this.byId.get(id)!;
    return { id: j.id, units: j.units, kind: j.kind };
  }

  snapshot(): Snapshot {
    const t = this.t;
    while (this.recentDone.length && this.recentDone[0] < t - 1000) this.recentDone.shift();
    const lat = this.jobs
      .filter((j) => j.completed_ms !== null)
      .slice(-400)
      .map((j) => j.completed_ms! - j.arrival_ms)
      .sort((a, b) => a - b);
    let queued = this.globalQueue.length;
    let running = 0;
    const workers: WorkerSnapshot[] = this.workers.map((w) => {
      queued += w.queue.length;
      if (w.current !== null) running++;
      const cur = w.current !== null ? this.byId.get(w.current)! : null;
      return {
        id: w.id,
        pid: w.state === "dead" ? null : w.pid,
        speed: w.speed,
        state: w.state !== "dead" && w.hungUntil !== null && w.hungUntil > t ? "hung" : w.state,
        queue: w.queue.slice(0, 24).map((id) => this.item(id)),
        queue_len: w.queue.length,
        current: cur
          ? {
              id: cur.id,
              kind: cur.kind,
              units: cur.units,
              started_ms: Math.round(w.currentStart),
              expected_ms: Math.max(1, Math.round(w.currentExpected)),
            }
          : null,
        completed: w.completed,
        busy_ms: Math.round(w.busy_ms),
        heartbeat_age_ms: w.state === "dead" ? Math.round(t - w.lastHb) : Math.max(0, Math.round(t - w.lastHb)),
      };
    });
    const submitted = this.jobs.filter((j) => j.submitted).length;
    return {
      run_id: this.runId,
      name: this.name,
      source: this.source,
      experiment_id: this.experimentId,
      status: this.status,
      policy: this.config.policy,
      elapsed_ms: Math.round(t),
      totals: {
        total: this.jobs.length,
        submitted,
        pending: this.jobs.length - submitted,
        queued,
        running,
        completed: this.completedCount,
        reassigned: this.counters.reassigned,
        steals: this.counters.steals,
        duplicates: this.counters.duplicates,
        failures: this.counters.failures,
      },
      throughput_jps: t > 0 ? +(this.completedCount / (t / 1000)).toFixed(1) : 0,
      latency_ms: { p50: Math.round(pct(lat, 50)), p95: Math.round(pct(lat, 95)) },
      global_queue: this.globalQueue.slice(0, 24).map((id) => this.item(id)),
      global_queue_len: this.globalQueue.length,
      workers,
    };
  }

  result(): SimResult {
    const done = this.jobs.filter((j) => j.completed_ms !== null);
    const firstSubmit = Math.min(...this.jobs.map((j) => j.arrival_ms));
    const lastDone = done.length ? Math.max(...done.map((j) => j.completed_ms!)) : this.t;
    const makespan = Math.max(1, lastDone - firstSubmit);
    const lat = done.map((j) => j.completed_ms! - j.arrival_ms).sort((a, b) => a - b);
    const wait = done.map((j) => (j.started_ms ?? j.completed_ms!) - j.arrival_ms).sort((a, b) => a - b);
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    const utilization: Record<string, number> = {};
    for (const w of this.workers) {
      const alive = (w.died_ms ?? this.t) - w.born_ms;
      utilization[w.id] = +(alive > 0 ? Math.min(1, w.busy_ms / alive) : 0).toFixed(3);
    }
    const whole = this.workers.filter((w) => w.died_ms === null && w.born_ms === 0).map((w) => w.busy_ms);
    const imbalance = whole.length ? Math.max(...whole) / Math.max(1, mean(whole)) : 1;
    const r = rng(this.config.workload.seed);
    const checksum = Array.from({ length: 16 }, () => Math.floor(r() * 16).toString(16)).join("");
    const metrics: Metrics = {
      makespan_ms: Math.round(makespan),
      throughput_jps: +(done.length / (makespan / 1000)).toFixed(1),
      latency_ms: {
        mean: Math.round(mean(lat)),
        p50: Math.round(pct(lat, 50)),
        p95: Math.round(pct(lat, 95)),
        p99: Math.round(pct(lat, 99)),
      },
      wait_ms: { mean: Math.round(mean(wait)), p95: Math.round(pct(wait, 95)) },
      utilization,
      imbalance: +imbalance.toFixed(3),
      completed: done.length,
      lost: this.status === "completed" ? this.jobs.length - done.length : 0,
      dropped: this.status === "stopped" ? this.jobs.length - done.length : 0,
      duplicates: this.counters.duplicates,
      reassigned: this.counters.reassigned,
      steals: this.counters.steals,
      stolen_jobs: this.counters.stolen_jobs,
      failures: this.counters.failures,
      detection_ms: this.detection.length
        ? { mean: Math.round(mean(this.detection)), max: Math.round(Math.max(...this.detection)) }
        : null,
      recovery_ms: this.recovery.length
        ? { mean: Math.round(mean(this.recovery)), max: Math.round(Math.max(...this.recovery)) }
        : null,
      checksum,
    };
    const jobs: RunJob[] = this.jobs.map((j) => ({
      job_id: j.id,
      kind: j.kind,
      units: j.units,
      attempts: j.attempt + 1,
      submitted_ms: Math.round(j.arrival_ms),
      started_ms: j.started_ms === null ? null : Math.round(j.started_ms),
      completed_ms: j.completed_ms === null ? null : Math.round(j.completed_ms),
      worker_id: j.completed_ms === null ? null : j.worker,
      steals: j.steals,
    }));
    const workers: RunWorker[] = this.workers.map((w) => ({
      worker_id: w.id,
      speed: w.baseSpeed,
      pid: w.pid,
      completed: w.completed,
      busy_ms: Math.round(w.busy_ms),
      alive_ms: Math.round((w.died_ms ?? this.t) - w.born_ms),
      final_state: w.state === "dead" ? "dead" : "stopped",
      died_at_ms: w.died_ms === null ? null : Math.round(w.died_ms),
      cause: w.cause,
    }));
    return {
      status: this.status === "completed" ? "completed" : "stopped",
      metrics,
      jobs,
      workers,
      events: this.stored,
    };
  }
}

/** Runs a simulation to the end without timers (fixtures). */
export function runHeadless(config: RunConfig, runId: string, name: string, dt = 20): SimResult {
  const sim = new Sim(config, { runId, name });
  let guard = 0;
  while (!sim.done && guard++ < 200000) sim.step(dt);
  return sim.result();
}
