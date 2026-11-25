import type {
  ApiErrorBody,
  CreateExperimentBody,
  CreateRunBody,
  Experiment,
  Health,
  Paged,
  Presets,
  Run,
  RunEvent,
  RunJob,
  RunsQuery,
  Snapshot,
  SystemInfo,
} from "./types";

export const MOCK = process.env.NEXT_PUBLIC_MOCK === "1";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: ApiErrorBody["details"];

  constructor(status: number, body: ApiErrorBody) {
    super(body.message);
    this.name = "ApiError";
    this.status = status;
    this.code = body.code;
    this.details = body.details;
  }

  get offline() {
    return this.code === "network_error";
  }
}

type Method = "GET" | "POST" | "PATCH";

export interface RawResponse {
  status: number;
  body: unknown;
}

async function send(method: Method, path: string, body?: unknown): Promise<RawResponse> {
  if (MOCK) {
    const { handleMockRequest } = await import("@/mocks/server");
    return handleMockRequest(method, path, body);
  }
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, { code: "network_error", message: "The TaskGrid API is not reachable." });
  }
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

function errorFrom(raw: RawResponse): ApiError {
  const b = raw.body as { error?: ApiErrorBody } | null;
  if (b?.error) return new ApiError(raw.status, b.error);
  if (raw.status >= 500 || raw.status === 0) {
    return new ApiError(raw.status, { code: "network_error", message: "The TaskGrid API is not reachable." });
  }
  return new ApiError(raw.status, { code: "unexpected", message: `Unexpected response (${raw.status}).` });
}

async function call<T>(method: Method, path: string, body?: unknown): Promise<T> {
  const raw = await send(method, path, body);
  const b = raw.body as { data?: T } | null;
  if (raw.status >= 200 && raw.status < 300 && b && "data" in b) return b.data as T;
  throw errorFrom(raw);
}

async function list<T>(path: string): Promise<Paged<T>> {
  const raw = await send("GET", path);
  const b = raw.body as Paged<T> | null;
  if (raw.status >= 200 && raw.status < 300 && b && Array.isArray(b.data)) return b;
  throw errorFrom(raw);
}

function qs(params: Record<string, string | number | undefined | (string | number)[]>): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === "") continue;
    if (Array.isArray(v)) {
      if (v.length) s.set(k, v.join(","));
    } else s.set(k, String(v));
  }
  const out = s.toString();
  return out ? `?${out}` : "";
}

const enc = encodeURIComponent;

export const api = {
  health: () => call<Health>("GET", "/api/health"),
  system: () => call<SystemInfo>("GET", "/api/system"),
  presets: () => call<Presets>("GET", "/api/presets"),

  createRun: (body: CreateRunBody) => call<Run>("POST", "/api/runs", body),
  listRuns: (q: RunsQuery) =>
    list<Run>(
      `/api/runs${qs({ status: q.status, policy: q.policy, source: q.source, q: q.q, page: q.page, per_page: q.per_page })}`,
    ),
  activeRun: () => call<Snapshot | null>("GET", "/api/runs/active"),
  getRun: (id: string) => call<Run>("GET", `/api/runs/${enc(id)}`),
  runJobs: (id: string) => call<RunJob[]>("GET", `/api/runs/${enc(id)}/jobs`),
  runEvents: (id: string) => call<RunEvent[]>("GET", `/api/runs/${enc(id)}/events`),
  renameRun: (id: string, name: string) => call<Run>("PATCH", `/api/runs/${enc(id)}`, { name }),
  stopRun: (id: string) => call<Run>("POST", `/api/runs/${enc(id)}/stop`),
  addWorker: (id: string, speed: number) => call<{ worker_id: string }>("POST", `/api/runs/${enc(id)}/workers`, { speed }),
  killWorker: (id: string, wid: string) => call<unknown>("POST", `/api/runs/${enc(id)}/workers/${enc(wid)}/kill`),
  hangWorker: (id: string, wid: string, seconds: number | null) =>
    call<unknown>("POST", `/api/runs/${enc(id)}/workers/${enc(wid)}/hang`, { seconds }),
  setSpeed: (id: string, wid: string, speed: number) =>
    call<unknown>("POST", `/api/runs/${enc(id)}/workers/${enc(wid)}/speed`, { speed }),

  createExperiment: (body: CreateExperimentBody) => call<Experiment>("POST", "/api/experiments", body),
  listExperiments: (page = 1, per_page = 25) => list<Experiment>(`/api/experiments${qs({ page, per_page })}`),
  getExperiment: (id: string) => call<Experiment>("GET", `/api/experiments/${enc(id)}`),
  cancelExperiment: (id: string) => call<Experiment>("POST", `/api/experiments/${enc(id)}/cancel`),
};

/** One human sentence for any thrown error, with the 409 case spelled out. */
export function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "engine_busy") {
      return "The engine is busy with another run or experiment. Stop it first, or wait for it to finish.";
    }
    if (err.code === "run_not_controllable") return "This run belongs to an experiment, so its workers cannot be controlled by hand.";
    if (err.code === "invalid_worker_action") return err.message || "That action is not possible for this worker right now.";
    if (err.code === "run_not_running") return "This run has already finished.";
    if (err.code === "experiment_not_running") return "This experiment has already finished.";
    if (err.offline) return "The TaskGrid API is offline. Start it with npm run dev, then try again.";
    return err.message;
  }
  return "Something went wrong. Try again.";
}
