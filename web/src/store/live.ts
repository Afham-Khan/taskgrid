"use client";

/**
 * One WebSocket for the whole app (§4.3). Snapshots are split per worker so a card only
 * re-renders when its own worker changed; the throughput series is sampled at 2 Hz.
 */
import { create } from "zustand";
import { api, MOCK } from "@/lib/api";
import { describeEvent, type Tone } from "@/lib/explain";
import type {
  EngineEvent,
  Run,
  RunConfig,
  ExperimentProgressMsg,
  ExperimentStatus,
  Policy,
  QueueItem,
  RunFinished,
  RunSource,
  ServerMessage,
  Snapshot,
  SnapshotStatus,
  Totals,
  WorkerSnapshot,
} from "@/lib/types";

export type ConnStatus = "connecting" | "open" | "closed";
export type EngineState = "idle" | "running" | "experiment";

export interface RunMeta {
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
}

export interface FeedItem {
  id: number;
  t: number;
  type: EngineEvent["type"];
  text: string;
  tone: Tone;
}

/** The config a run was started with (the snapshot does not carry it). */
export interface RunConfigInfo {
  run_id: string;
  name: string;
  source: RunSource;
  config: RunConfig;
}

export interface ExperimentLive extends ExperimentProgressMsg {
  active: boolean;
  status?: ExperimentStatus;
}

interface LiveState {
  conn: ConnStatus;
  everConnected: boolean;
  run: RunMeta | null;
  workerIds: string[];
  workers: Record<string, WorkerSnapshot>;
  globalQueue: QueueItem[];
  globalQueueLen: number;
  feed: FeedItem[];
  throughput: { t: number; jps: number }[];
  stolen: Record<number, true>;
  finished: RunFinished | null;
  runSeq: number;
  runConfig: RunConfigInfo | null;
  experiments: Record<string, ExperimentLive>;
  experimentSeq: number;
  dismissFinished: () => void;
}

export const useLive = create<LiveState>()((set) => ({
  conn: "connecting",
  everConnected: false,
  run: null,
  workerIds: [],
  workers: {},
  globalQueue: [],
  globalQueueLen: 0,
  feed: [],
  throughput: [],
  stolen: {},
  finished: null,
  runSeq: 0,
  runConfig: null,
  experiments: {},
  experimentSeq: 0,
  dismissFinished: () => set({ finished: null }),
}));

export const isActiveStatus = (st: SnapshotStatus | undefined) => st === "starting" || st === "running" || st === "stalled";

export const selectEngineState = (s: LiveState): EngineState => {
  if (s.run && isActiveStatus(s.run.status)) return s.run.source === "experiment" ? "experiment" : "running";
  if (Object.values(s.experiments).some((e) => e.active)) return "experiment";
  return "idle";
};

export function rememberRunConfig(run: Run) {
  useLive.setState({ runConfig: { run_id: run.id, name: run.name, source: run.source, config: run.config } });
}

const configRequests = new Set<string>();

/** Fetch the config of the run on screen once; the Current run panel and the setup prefill read it. */
export async function loadRunConfig(runId: string) {
  if (useLive.getState().runConfig?.run_id === runId || configRequests.has(runId)) return;
  configRequests.add(runId);
  try {
    rememberRunConfig(await api.getRun(runId));
  } catch {
    /* the panel shows what the snapshot has; the next run retries */
  } finally {
    configRequests.delete(runId);
  }
}

/**
 * The engine has no active run but we never saw run.finished for the one on screen (for example
 * the API restarted mid-run). Show its stored outcome so the run does not just disappear.
 */
async function reportVanishedRun(runId: string) {
  await new Promise((r) => setTimeout(r, 400));
  if (useLive.getState().finished?.run_id === runId) return;
  try {
    const run = await api.getRun(runId);
    if (isActiveStatus(run.status) || useLive.getState().finished?.run_id === runId) return;
    useLive.setState((s) => ({
      finished: { run_id: run.id, name: run.name, source: run.source, status: run.status, metrics: run.metrics },
      runSeq: s.runSeq + 1,
    }));
  } catch {
    /* nothing stored for it: leave the page idle */
  }
}

/* ---------- reducers ---------- */

function sameItems(a: QueueItem[], b: QueueItem[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].id !== b[i].id) return false;
  return true;
}

function sameWorker(a: WorkerSnapshot, b: WorkerSnapshot) {
  return (
    a.state === b.state &&
    a.pid === b.pid &&
    a.speed === b.speed &&
    a.completed === b.completed &&
    a.queue_len === b.queue_len &&
    a.current?.id === b.current?.id &&
    a.current?.expected_ms === b.current?.expected_ms &&
    Math.floor((a.heartbeat_age_ms ?? -50) / 50) === Math.floor((b.heartbeat_age_ms ?? -50) / 50) &&
    sameItems(a.queue, b.queue)
  );
}

let samples: { t: number; completed: number }[] = [];
let lastChartAt = -Infinity;
let feedSeq = 1;

function applySnapshot(snap: Snapshot | null) {
  const s = useLive.getState();
  if (!snap) {
    if (s.run && isActiveStatus(s.run.status)) {
      const lost = s.run.run_id;
      useLive.setState({ run: null, workerIds: [], workers: {}, globalQueue: [], globalQueueLen: 0 });
      void reportVanishedRun(lost);
    }
    return;
  }
  const newRun = s.run?.run_id !== snap.run_id;
  if (newRun) {
    samples = [];
    lastChartAt = -Infinity;
  }

  const workers: Record<string, WorkerSnapshot> = {};
  let changed = newRun;
  for (const w of snap.workers) {
    const prev = s.workers[w.id];
    if (prev && !newRun && sameWorker(prev, w)) workers[w.id] = prev;
    else {
      workers[w.id] = w;
      changed = true;
    }
  }
  const ids = snap.workers.map((w) => w.id);
  const sameIds = !newRun && ids.length === s.workerIds.length && ids.every((id, i) => id === s.workerIds[i]);

  const { workers: _w, global_queue, global_queue_len, ...meta } = snap;
  void _w;

  const patch: Partial<LiveState> = { run: meta };
  if (changed || !sameIds) patch.workers = workers;
  if (!sameIds) patch.workerIds = ids;
  if (newRun || !sameItems(s.globalQueue, global_queue) || s.globalQueueLen !== global_queue_len) {
    patch.globalQueue = global_queue;
    patch.globalQueueLen = global_queue_len;
  }
  if (newRun) {
    patch.throughput = [];
    patch.stolen = {};
    patch.finished = null;
  }

  samples.push({ t: snap.elapsed_ms, completed: snap.totals.completed });
  while (samples.length && samples[0].t < snap.elapsed_ms - 31_000) samples.shift();
  if (snap.elapsed_ms - lastChartAt >= 500) {
    lastChartAt = snap.elapsed_ms;
    const ref = samples.find((x) => x.t >= snap.elapsed_ms - 1000) ?? samples[0];
    const span = (snap.elapsed_ms - ref.t) / 1000;
    const jps = span > 0 ? (snap.totals.completed - ref.completed) / span : 0;
    const prev = newRun ? [] : s.throughput;
    const next = [...prev, { t: snap.elapsed_ms, jps: Math.round(jps * 10) / 10 }].filter(
      (p) => p.t >= snap.elapsed_ms - 30_000,
    );
    patch.throughput = next;
  }
  useLive.setState(patch);
}

function applyEvent(e: EngineEvent) {
  const s = useLive.getState();
  const patch: Partial<LiveState> = {};
  if (e.type === "run.started") {
    patch.feed = [];
    patch.stolen = {};
    patch.finished = null;
  }
  if (e.type === "steal" && Array.isArray(e.jobs)) {
    const next = { ...s.stolen };
    for (const id of e.jobs) next[id] = true;
    patch.stolen = next;
  }
  const d = describeEvent(e);
  if (d) {
    const base = patch.feed ?? s.feed;
    patch.feed = [{ id: feedSeq++, t: e.t, type: e.type, text: d.text, tone: d.tone }, ...base].slice(0, 80);
  }
  useLive.setState(patch);
}

function handle(msg: ServerMessage) {
  switch (msg.type) {
    case "snapshot":
      applySnapshot(msg.data);
      break;
    case "event":
      applyEvent(msg.data);
      break;
    case "run.finished": {
      const s = useLive.getState();
      useLive.setState({
        finished: msg.data,
        runSeq: s.runSeq + 1,
        run: s.run && s.run.run_id === msg.data.run_id ? { ...s.run, status: msg.data.status } : s.run,
      });
      break;
    }
    case "experiment.progress": {
      const s = useLive.getState();
      useLive.setState({
        experiments: { ...s.experiments, [msg.data.experiment_id]: { ...msg.data, active: true } },
      });
      break;
    }
    case "experiment.finished": {
      const s = useLive.getState();
      const prev = s.experiments[msg.data.experiment_id];
      useLive.setState({
        experiments: {
          ...s.experiments,
          [msg.data.experiment_id]: {
            experiment_id: msg.data.experiment_id,
            done: prev?.done ?? 0,
            total: prev?.total ?? 0,
            label: prev?.label ?? "",
            active: false,
            status: msg.data.status,
          },
        },
        experimentSeq: s.experimentSeq + 1,
      });
      break;
    }
  }
}

/* ---------- connection ---------- */

interface SocketLike {
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  close(): void;
}

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || "ws://127.0.0.1:8020/api/ws";

let socket: SocketLike | null = null;
let attempts = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let refs = 0;

async function open() {
  if (socket) return;
  useLive.setState({ conn: "connecting" });
  let ws: SocketLike;
  if (MOCK) {
    const { MockSocket } = await import("@/mocks/socket");
    ws = new MockSocket();
  } else {
    try {
      ws = new WebSocket(WS_URL) as unknown as SocketLike;
    } catch {
      scheduleRetry();
      return;
    }
  }
  socket = ws;
  ws.onopen = () => {
    attempts = 0;
    useLive.setState({ conn: "open", everConnected: true });
  };
  ws.onmessage = (ev) => {
    try {
      handle(JSON.parse(ev.data) as ServerMessage);
    } catch {
      /* ignore malformed frames */
    }
  };
  ws.onerror = () => ws.close();
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    useLive.setState({ conn: "closed" });
    if (refs > 0) scheduleRetry();
  };
}

function scheduleRetry() {
  if (retryTimer) return;
  const base = Math.min(10_000, 500 * 2 ** attempts);
  attempts++;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void open();
  }, base * (0.8 + Math.random() * 0.4));
}

/** Call from a top-level effect; returns the cleanup. Safe under Strict Mode double effects. */
export function connectLive(): () => void {
  refs++;
  void open();
  return () => {
    refs--;
    if (refs > 0) return;
    setTimeout(() => {
      if (refs > 0) return;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      const s = socket;
      socket = null;
      s?.close();
    }, 0);
  };
}

/** Retry immediately (used by the "Retry" button in offline states). */
export function reconnectNow() {
  attempts = 0;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  void open();
}
