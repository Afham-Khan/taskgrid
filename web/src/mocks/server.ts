/** Dev-only REST handler that answers like the real API (Â§4.1 envelope, Â§4.2 endpoints). */
import type { RawResponse } from "@/lib/api";
import type { CreateExperimentBody, CreateRunBody, Policy, RunSource, RunStatus } from "@/lib/types";
import { materialize, mockPresets, mockSystem } from "./fixtures";
import { mockEngine } from "./engine";

const ok = (data: unknown, status = 200): RawResponse => ({ status, body: { data } });
const fail = (status: number, code: string, message: string, details?: unknown): RawResponse => ({
  status,
  body: { error: { code, message, ...(details ? { details } : {}) } },
});
const notFound = (code: string, what: string) => fail(404, code, `${what} not found.`);
const busy = () => fail(409, "engine_busy", "A run or experiment is already using the engine.");
const notRunning = () => fail(409, "run_not_running", "This run is not running.");

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function page<T>(items: T[], q: URLSearchParams): RawResponse {
  const per = [10, 25, 50, 100].includes(Number(q.get("per_page"))) ? Number(q.get("per_page")) : 25;
  const pageNo = Math.max(1, Number(q.get("page")) || 1);
  const start = (pageNo - 1) * per;
  return { status: 200, body: { data: items.slice(start, start + per), meta: { page: pageNo, per_page: per, total: items.length } } };
}

export async function handleMockRequest(method: string, url: string, body?: unknown): Promise<RawResponse> {
  await delay(method === "GET" ? 140 + Math.random() * 160 : 180);
  const engine = mockEngine();
  const [path, query = ""] = url.split("?");
  const q = new URLSearchParams(query);
  const parts = path.replace(/^\/api\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);

  const [root, id, sub, wid, action] = parts;

  if (root === "health") return ok({ status: "ok", db: "ok", version: "mock" });
  if (root === "system") return ok(mockSystem);
  if (root === "presets") return ok(mockPresets);

  if (root === "runs") {
    if (!id && method === "POST") {
      const b = body as CreateRunBody;
      const fields: Record<string, string> = {};
      if (b.timeout_ms < Math.max(4 * b.heartbeat_ms, 500) || b.timeout_ms > 60000) fields["timeout_ms"] = "Use at least max(4 Ã— heartbeat, 500) ms and at most 60000 ms.";
      if (!b.workers?.length || b.workers.length > mockSystem.max_workers) fields["workers"] = "Use 1 to 16 workers.";
      if (!b.workload || b.workload.count < 1 || b.workload.count > 5000) fields["workload.count"] = "Use 1 to 5000 jobs.";
      if (Object.keys(fields).length) return fail(422, "validation_error", "Some fields are not valid.", { fields });
      if (engine.busy) return busy();
      return ok(engine.startRun(b), 201);
    }
    if (!id) {
      const status = q.get("status")?.split(",") as RunStatus[] | undefined;
      const policy = q.get("policy")?.split(",") as Policy[] | undefined;
      const source = q.get("source")?.split(",") as RunSource[] | undefined;
      const text = (q.get("q") ?? "").toLowerCase();
      if (![10, 25, 50, 100].includes(Number(q.get("per_page") ?? 25)))
        return fail(422, "validation_error", "per_page must be 10, 25, 50 or 100.", { fields: { per_page: "Use 10, 25, 50 or 100." } });
      const rows = engine.runs
        .filter(
          (s) =>
            (!status || status.includes(s.run.status)) &&
            (!policy || policy.includes(s.run.policy)) &&
            (!source || source.includes(s.run.source)) &&
            (!text || s.run.name.toLowerCase().includes(text) || s.run.id.startsWith(text)),
        )
        .map((s) => materialize(s).run)
        .map((r) => ({ ...r, workers: undefined }));
      return page(rows, q);
    }
    if (id === "active") return ok(engine.live ? engine.live.sim.snapshot() : null);
    const stored = engine.runs.find((s) => s.run.id === id);
    if (!stored) return notFound("run_not_found", "Run");
    const live = engine.live?.stored === stored ? engine.live : null;

    if (!sub && method === "GET") return ok(materialize(stored).run);
    if (!sub && method === "PATCH") {
      const name = String((body as { name?: string })?.name ?? "").trim();
      if (!name || name.length > 80) return fail(422, "validation_error", "Name must be 1 to 80 characters.", { fields: { name: "Use 1 to 80 characters." } });
      stored.run.name = name;
      if (live) live.sim.name = name;
      return ok(stored.run);
    }
    if (sub === "jobs") return ok(materialize(stored).result?.jobs ?? []);
    if (sub === "events") return ok(materialize(stored).result?.events ?? []);
    if (sub === "stop") {
      if (!live) return notRunning();
      if (live.sim.source === "experiment") return fail(409, "run_not_controllable", "This run belongs to an experiment. Cancel the experiment instead.");
      engine.stopRun();
      return ok(stored.run);
    }
    if (sub === "workers") {
      if (!live) return notRunning();
      if (live.sim.source === "experiment") return fail(409, "run_not_controllable", "Experiment runs cannot be controlled by hand.");
      if (!live.sim.controllable) return fail(409, "invalid_worker_action", "Wait until the run is running.");
      const target = wid ? live.sim.snapshot().workers.find((w) => w.id === wid) : null;
      if (wid && !target) return notFound("worker_not_found", `Worker ${wid}`);
      if (!wid && method === "POST") {
        const speed = Number((body as { speed?: number })?.speed ?? 1);
        if (!(speed >= 0.1 && speed <= 1)) return fail(422, "validation_error", "Speed must be between 0.1 and 1.0.", { fields: { speed: "Use 0.1 to 1.0." } });
        return ok({ worker_id: live.sim.addWorker(speed) }, 201);
      }
      if (wid && action === "kill") return live.sim.kill(wid) ? ok({ worker: wid }) : fail(409, "invalid_worker_action", `${wid} is already down.`);
      if (wid && action === "hang") {
        const seconds = (body as { seconds?: number | null })?.seconds ?? null;
        return live.sim.hang(wid, seconds) ? ok({ worker: wid }) : fail(409, "invalid_worker_action", `${wid} is already down.`);
      }
      if (wid && action === "speed") {
        const speed = Number((body as { speed?: number })?.speed);
        if (!(speed >= 0.1 && speed <= 1)) return fail(422, "validation_error", "Speed must be between 0.1 and 1.0.", { fields: { speed: "Use 0.1 to 1.0." } });
        return live.sim.setSpeed(wid, speed) ? ok({ worker: wid }) : fail(409, "invalid_worker_action", `${wid} is already down.`);
      }
    }
    return notFound("not_found", "Endpoint");
  }

  if (root === "experiments") {
    if (!id && method === "POST") {
      if (engine.busy) return busy();
      return ok(engine.startExperiment(body as CreateExperimentBody), 202);
    }
    if (!id) return page(engine.experiments, q);
    const exp = engine.experiments.find((e) => e.id === id);
    if (!exp) return notFound("experiment_not_found", "Experiment");
    if (sub === "cancel") {
      if (exp.status !== "running" && exp.status !== "queued") return fail(409, "experiment_not_running", "This experiment is not running.");
      return ok(engine.cancelExperiment(id));
    }
    return ok(exp);
  }

  return notFound("not_found", "Endpoint");
}
