/**
 * Types that mirror docs/ARCHITECTURE.md §2–§4 exactly.
 * Where the contract leaves a shape open, the chosen shape is noted inline.
 */

export type Policy = "round_robin" | "least_loaded" | "work_stealing";
export type JobKind = "hash" | "primes" | "montecarlo" | "matmul";
export type WorkloadKind = JobKind | "mixed";
export type SizeDist = "fixed" | "uniform" | "skewed";
export type Arrival = "burst" | "stream";

export interface WorkloadSpec {
  kind: WorkloadKind;
  count: number;
  size_dist: SizeDist;
  mean_units: number;
  arrival: Arrival;
  rate?: number | null;
  seed: number;
}

export interface WorkerSpec {
  speed: number;
}

export interface FaultSpec {
  at_ms: number;
  action: "kill" | "hang";
  worker: string;
  seconds?: number | null;
}

export interface RunConfig {
  policy: Policy;
  workers: WorkerSpec[];
  workload: WorkloadSpec;
  heartbeat_ms: number;
  timeout_ms: number;
  auto_restart: boolean;
  faults: FaultSpec[];
}

export type CreateRunBody = RunConfig & { name?: string };

/* ---------- envelope (§4.1) ---------- */

export interface PageMeta {
  page: number;
  per_page: number;
  total: number;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: { fields?: Record<string, string> } & Record<string, unknown>;
}

export type Envelope<T> = { data: T } | { error: ApiErrorBody };
export type ListEnvelope<T> = { data: T[]; meta: PageMeta } | { error: ApiErrorBody };

export interface Paged<T> {
  data: T[];
  meta: PageMeta;
}

/* ---------- system / presets ---------- */

export interface Health {
  status: string;
  db: "ok" | "down";
  version: string;
}

export interface SystemInfo {
  cpu_logical: number;
  cpu_physical: number;
  platform: string;
  python: string;
  /** Calibration per job kind; null until calibration finishes. */
  units_per_ms: Record<JobKind, number> | null;
  max_workers: number;
}

export type WorkerProfileId = "equal" | "one_slow" | "mixed" | "slow_half";

export interface WorkerProfilePreset {
  id: WorkerProfileId;
  label: string;
  description: string;
  speeds: number[];
  /** Speed list for a given worker count, keyed by the count ("1".."16"). */
  speeds_by_count: Record<string, number[]>;
}

export interface WorkloadPreset {
  id: string;
  label: string;
  description: string;
  workload: WorkloadSpec;
}

export interface Presets {
  worker_profiles: WorkerProfilePreset[];
  workloads: WorkloadPreset[];
  /** Server defaults for a new run (shape not fixed by the contract; read defensively). */
  defaults?: Partial<RunConfig> & Record<string, unknown>;
}

/* ---------- metrics (§2.6) ---------- */

export interface Metrics {
  makespan_ms: number;
  throughput_jps: number;
  latency_ms: { mean: number; p50: number; p95: number; p99: number };
  wait_ms: { mean: number; p95: number };
  utilization: Record<string, number>;
  imbalance: number;
  completed: number;
  /** Jobs lost by a fault in a run that finished (0 for stopped runs since `dropped` exists). */
  lost: number;
  /** Jobs never completed because the run was stopped. Missing on rows stored before it existed. */
  dropped?: number;
  duplicates: number;
  /** Messages from workers already declared dead, ignored by the scheduler. */
  late_ignored?: number;
  reassigned: number;
  steals: number;
  stolen_jobs: number;
  failures: number;
  detection_ms: { mean: number; max: number } | null;
  recovery_ms: { mean: number; max: number } | null;
  checksum: string;
}

/* ---------- runs (§3, §4.2) ---------- */

export type RunStatus = "starting" | "running" | "stalled" | "completed" | "stopped" | "failed";
export type RunSource = "live" | "experiment";

export interface RunWorker {
  worker_id: string;
  speed: number;
  pid: number | null;
  completed: number;
  busy_ms: number;
  alive_ms: number;
  final_state: string;
  died_at_ms: number | null;
  cause: string | null;
}

export interface Run {
  id: string;
  name: string;
  status: RunStatus;
  policy: Policy;
  config: RunConfig;
  metrics: Metrics | null;
  experiment_id: string | null;
  source: RunSource;
  created_at: string;
  finished_at: string | null;
  /** Present on GET /api/runs/{id}. */
  workers?: RunWorker[];
}

export interface RunJob {
  job_id: number;
  kind: JobKind;
  units: number;
  attempts: number;
  submitted_ms: number;
  started_ms: number | null;
  completed_ms: number | null;
  worker_id: string | null;
  steals: number;
}

export interface RunEvent {
  id: number;
  t_ms: number;
  type: EngineEventType;
  payload: Record<string, unknown>;
}

export interface RunsQuery {
  status?: RunStatus[];
  policy?: Policy[];
  source?: RunSource[];
  q?: string;
  page?: number;
  per_page?: 10 | 25 | 50 | 100;
}

/* ---------- experiments (§4.2) ---------- */

export type ExperimentKind = "scalability" | "policies" | "faults";
export type ExperimentStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

interface FaultTiming {
  heartbeat_ms?: number;
  timeout_ms?: number;
}
export interface ScalabilityParams extends FaultTiming {
  workload: WorkloadSpec;
  worker_counts: number[];
  repeats: number;
  /** Default least_loaded. */
  policy?: Policy;
}
export interface PoliciesParams extends FaultTiming {
  workload: WorkloadSpec;
  profiles: WorkerProfileId[];
  policies: Policy[];
  repeats: number;
  /** Default 4. */
  workers?: number;
}
export interface FaultsParams extends FaultTiming {
  workload: WorkloadSpec;
  policy: Policy;
  kill_count: number;
  at_fraction: number;
  repeats: number;
  /** Default 4. */
  workers?: number;
}

export interface ScalabilityPoint {
  p: number;
  t_ms: number;
  t_ms_std: number;
  speedup: number;
  efficiency: number;
  karp_flatt: number | null;
}
export interface ScalabilityResults {
  points: ScalabilityPoint[];
  serial_ms: number;
  amdahl: { f: number; curve: { p: number; speedup: number }[] };
  /** Logical CPUs (kept for older readers; same as `cores_logical`). */
  cores: number;
  /** Missing on results stored before they existed. */
  cores_logical?: number;
  cores_physical?: number | null;
}
export interface PolicyRow {
  policy: Policy;
  profile: WorkerProfileId;
  makespan_ms: number;
  p95_ms: number;
  imbalance: number;
  steals: number;
  makespan_ms_std?: number;
  p95_ms_std?: number;
  imbalance_std?: number;
}
export interface PoliciesResults {
  rows: PolicyRow[];
  workers?: number;
}
export interface FaultRow {
  scenario: string;
  makespan_ms: number;
  overhead_pct: number;
  detection_ms: number | null;
  recovery_ms: number | null;
  lost: number;
  duplicates: number;
  /** Mean jobs moved off dead workers. */
  reassigned?: number;
  makespan_ms_std?: number;
  detection_ms_std?: number | null;
  recovery_ms_std?: number | null;
}
export interface FaultsResults {
  rows: FaultRow[];
  workers?: number;
  /** Time of the injected kill(s) in the fault runs. */
  at_ms?: number | number[];
}

export interface ExperimentProgress {
  done: number;
  total: number;
  label: string;
}

interface ExperimentBase {
  id: string;
  status: ExperimentStatus;
  progress: ExperimentProgress | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  /** Present on GET /api/experiments/{id}. */
  run_ids?: string[];
}

export type Experiment =
  | (ExperimentBase & { kind: "scalability"; params: ScalabilityParams; results: ScalabilityResults | null })
  | (ExperimentBase & { kind: "policies"; params: PoliciesParams; results: PoliciesResults | null })
  | (ExperimentBase & { kind: "faults"; params: FaultsParams; results: FaultsResults | null });

export type CreateExperimentBody =
  | { kind: "scalability"; params: ScalabilityParams }
  | { kind: "policies"; params: PoliciesParams }
  | { kind: "faults"; params: FaultsParams };

/* ---------- live snapshot (§4.3) ---------- */

export type SnapshotStatus = RunStatus;
/** "hung" is shown as "Frozen" in the UI. */
export type WorkerState = "starting" | "idle" | "busy" | "suspect" | "dead" | "hung";
export type DisplayState = WorkerState;

export interface QueueItem {
  id: number;
  units: number;
  kind: JobKind;
}

export interface CurrentJob {
  id: number;
  kind: JobKind;
  units: number;
  started_ms: number;
  expected_ms: number;
}

export interface WorkerSnapshot {
  id: string;
  pid: number | null;
  speed: number;
  state: WorkerState;
  queue: QueueItem[];
  queue_len: number;
  current: CurrentJob | null;
  completed: number;
  busy_ms: number;
  /** null until the first heartbeat arrives. */
  heartbeat_age_ms: number | null;
}

export interface Totals {
  total: number;
  submitted: number;
  pending: number;
  queued: number;
  running: number;
  completed: number;
  reassigned: number;
  steals: number;
  duplicates: number;
  failures: number;
}

export interface Snapshot {
  run_id: string;
  name: string;
  source: RunSource;
  experiment_id: string | null;
  status: SnapshotStatus;
  policy: Policy;
  elapsed_ms: number;
  totals: Totals;
  throughput_jps: number;
  latency_ms: { p50: number | null; p95: number | null };
  global_queue: QueueItem[];
  global_queue_len: number;
  workers: WorkerSnapshot[];
}

/* ---------- events (§2.7) ---------- */

export type EngineEventType =
  | "run.started"
  | "run.stalled"
  | "run.completed"
  | "run.stopped"
  | "run.failed"
  | "worker.started"
  | "worker.suspect"
  | "worker.dead"
  | "worker.recovered"
  | "worker.hung"
  | "worker.speed"
  | "worker.added"
  | "job.submitted"
  | "job.assigned"
  | "job.started"
  | "job.completed"
  | "job.requeued"
  | "steal"
  | "fault.injected";

/** `{type, t, ...payload}`. Worker events carry `worker`; `steal.jobs` may be a count or an id list. */
export interface EngineEvent {
  type: EngineEventType;
  t: number;
  worker?: string;
  cause?: "killed" | "timeout";
  outstanding?: number;
  speed?: number;
  seconds?: number | null;
  thief?: string;
  victim?: string;
  jobs?: number | number[];
  action?: "kill" | "hang" | "speed";
  /** worker.added: "manual" or "restart" (then `replaces` names the dead worker). */
  reason?: string;
  replaces?: string;
  /** fault.injected: true when the target was already down. */
  skipped?: boolean;
  [key: string]: unknown;
}

export interface RunFinished {
  run_id: string;
  name: string;
  source: RunSource;
  status: RunStatus;
  metrics: Metrics | null;
}

export interface ExperimentProgressMsg extends ExperimentProgress {
  experiment_id: string;
}

export interface ExperimentFinishedMsg {
  experiment_id: string;
  status: ExperimentStatus;
}

export type ServerMessage =
  | { type: "snapshot"; data: Snapshot | null }
  | { type: "event"; data: EngineEvent }
  | { type: "run.finished"; data: RunFinished }
  | { type: "experiment.progress"; data: ExperimentProgressMsg }
  | { type: "experiment.finished"; data: ExperimentFinishedMsg };
