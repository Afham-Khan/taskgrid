"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Play, Settings2, Square } from "lucide-react";
import { cn } from "@/lib/cn";
import { api } from "@/lib/api";
import { speedLabel, KIND_LABEL, POLICY_HINT, POLICY_LABEL } from "@/lib/format";
import type { Arrival, Policy, RunConfig, SizeDist, WorkloadKind, WorkloadSpec } from "@/lib/types";
import { loadPresets, useStatic } from "@/store/static";
import { useLive, selectEngineState } from "@/store/live";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { NumberField, Switch, Field, TextInput } from "@/components/ui/Fields";
import { InlineAlert, Skeleton } from "@/components/ui/Feedback";
import { POLICY_BG, PROFILE_LABEL } from "@/lib/format";
import { control, useStartRun } from "./actions";
import { FALLBACK_WORKLOAD, QUICK_DEMO_ID, SPEED_OPTIONS, speedsFor } from "./config";

const POLICIES: Policy[] = ["round_robin", "least_loaded", "work_stealing"];

function sameWorkload(a: WorkloadSpec, b: WorkloadSpec) {
  return (
    a.kind === b.kind &&
    a.count === b.count &&
    a.size_dist === b.size_dist &&
    a.mean_units === b.mean_units &&
    a.arrival === b.arrival &&
    a.seed === b.seed &&
    (a.arrival !== "stream" || a.rate === b.rate)
  );
}
const KINDS: WorkloadKind[] = ["mixed", "hash", "primes", "montecarlo", "matmul"];

function Disclosure({ title, children, defaultOpen = false }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-t border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between py-3 text-left text-xs font-medium text-fg-2 hover:text-fg"
      >
        {title}
        <ChevronDown className={cn("h-4 w-4 text-muted transition-transform duration-200", open && "rotate-180")} aria-hidden />
      </button>
      {open && <div className="space-y-4 pb-4 animate-fade">{children}</div>}
    </div>
  );
}

export function RunSetup() {
  const presets = useStatic((s) => s.presets);
  const presetsError = useStatic((s) => s.presetsError);
  const system = useStatic((s) => s.system);
  const engine = useLive(selectEngineState);
  const conn = useLive((s) => s.conn);
  const runId = useLive((s) => s.run?.run_id);
  const running = engine === "running";
  const { start, starting } = useStartRun();
  const [stopping, setStopping] = useState(false);

  const maxWorkers = system?.max_workers ?? 16;
  const [name, setName] = useState("");
  const [policy, setPolicy] = useState<Policy>("work_stealing");
  const [count, setCount] = useState(4);
  const [profile, setProfile] = useState("mixed");
  const [speeds, setSpeeds] = useState<number[]>([1, 0.5, 1, 0.75]);
  const [presetId, setPresetId] = useState(QUICK_DEMO_ID);
  const [workload, setWorkload] = useState<WorkloadSpec>(FALLBACK_WORKLOAD);
  const [heartbeat, setHeartbeat] = useState(250);
  const [timeout, setTimeoutMs] = useState(1000);
  const [autoRestart, setAutoRestart] = useState(true);

  useEffect(() => {
    void loadPresets();
  }, []);

  const [prefilledFrom, setPrefilledFrom] = useState<string | null>(null);
  const prefilled = useRef(false);

  const applyDefaults = useCallback(() => {
    if (!presets) return;
    const w = presets.workloads.find((x) => x.id === QUICK_DEMO_ID) ?? presets.workloads[0];
    if (w) {
      setPresetId(w.id);
      setWorkload(w.workload);
    }
    const d = presets.defaults;
    const n = typeof d?.workers === "number" ? d.workers : 4;
    setCount(n);
    setProfile("mixed");
    setSpeeds(speedsFor(presets, "mixed", n));
    setPolicy(d?.policy ?? "work_stealing");
    setHeartbeat(typeof d?.heartbeat_ms === "number" ? d.heartbeat_ms : 250);
    setTimeoutMs(typeof d?.timeout_ms === "number" ? d.timeout_ms : 1000);
    setAutoRestart(typeof d?.auto_restart === "boolean" ? d.auto_restart : true);
  }, [presets]);

  /** Start from the last live run's settings so the form matches what was just on screen. */
  const applyConfig = useCallback(
    (c: RunConfig) => {
      const n = c.workers.length;
      const runSpeeds = c.workers.map((w) => w.speed);
      const same = (a: number[]) => a.length === n && a.every((v, i) => v === runSpeeds[i]);
      setPolicy(c.policy);
      setCount(n);
      setSpeeds(runSpeeds);
      setProfile(presets?.worker_profiles.find((p) => same(speedsFor(presets, p.id, n)))?.id ?? "custom");
      setWorkload(c.workload);
      setPresetId(presets?.workloads.find((p) => sameWorkload(p.workload, c.workload))?.id ?? "custom");
      setHeartbeat(c.heartbeat_ms);
      setTimeoutMs(c.timeout_ms);
      setAutoRestart(c.auto_restart);
    },
    [presets],
  );

  useEffect(() => {
    if (!presets || prefilled.current) return;
    const prefill = (config: RunConfig, from: string) => {
      prefilled.current = true;
      applyConfig(config);
      setPrefilledFrom(from);
    };
    const last = useLive.getState().runConfig;
    if (last?.source === "live") return prefill(last.config, last.name);
    applyDefaults();
    let cancelled = false;
    api
      .listRuns({ source: ["live"], per_page: 10 })
      .then((page) => {
        const run = page.data[0];
        if (!cancelled && run && !prefilled.current) prefill(run.config, run.name);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [presets, applyConfig, applyDefaults]);

  const setWorkerCount = (n: number) => {
    setCount(n);
    setSpeeds((prev) => {
      const base = profile === "custom" ? prev : speedsFor(presets, profile, n);
      return Array.from({ length: n }, (_, i) => base[i] ?? 1);
    });
  };

  const setProfileId = (id: string) => {
    setProfile(id);
    if (id !== "custom") setSpeeds(speedsFor(presets, id, count));
  };

  const setWorkerSpeed = (i: number, s: number) => {
    setSpeeds((prev) => prev.map((v, j) => (j === i ? s : v)));
    setProfile("custom");
  };

  const applyPreset = (id: string) => {
    setPresetId(id);
    const p = presets?.workloads.find((w) => w.id === id);
    if (p) setWorkload(p.workload);
  };

  const patchWorkload = (patch: Partial<WorkloadSpec>) => {
    setWorkload((w) => ({ ...w, ...patch }));
    setPresetId("custom");
  };

  const minTimeout = Math.max(4 * heartbeat, 500);
  const timeoutError =
    timeout < minTimeout
      ? `Timeout must be at least ${minTimeout} ms (four heartbeats, and never under 500 ms).`
      : timeout > 60_000
        ? "Timeout can be at most 60 000 ms."
        : undefined;
  const offline = conn !== "open";

  const profileOptions = useMemo(
    () => [
      ...(presets?.worker_profiles.map((p) => ({ value: p.id as string, label: p.label, hint: p.description })) ??
        (Object.keys(PROFILE_LABEL) as (keyof typeof PROFILE_LABEL)[]).map((id) => ({ value: id as string, label: PROFILE_LABEL[id], hint: undefined }))),
      { value: "custom", label: "Custom", hint: "Set each worker's speed below." },
    ],
    [presets],
  );
  const presetOptions = useMemo(
    () => [
      ...(presets?.workloads.map((w) => ({ value: w.id, label: w.label, hint: w.description })) ?? [
        { value: QUICK_DEMO_ID, label: "Quick demo", hint: "Mixed jobs released at once." },
      ]),
      { value: "custom", label: "Custom", hint: "Edited in the advanced fields." },
    ],
    [presets],
  );
  const speedOptions = SPEED_OPTIONS.map((s) => ({ value: s, label: speedLabel(s) }));

  const submit = () =>
    start({
      ...(name.trim() ? { name: name.trim() } : {}),
      policy,
      workers: speeds.map((speed) => ({ speed })),
      workload: { ...workload, rate: workload.rate ?? 50 },
      heartbeat_ms: heartbeat,
      timeout_ms: timeout,
      auto_restart: autoRestart,
      faults: [],
    });

  return (
    <section className="card min-w-0" aria-labelledby="setup-title">
      <div className="flex items-center gap-2.5 border-b border-border px-4 py-3">
        <Settings2 className="h-4 w-4 text-muted" aria-hidden />
        <h2 id="setup-title" className="text-sm font-semibold text-fg">
          Run setup
        </h2>
        {prefilledFrom && (
          <span className="ml-auto flex min-w-0 items-center gap-2 text-xs text-muted">
            <span className="truncate">From {prefilledFrom}</span>
            <button
              type="button"
              className="shrink-0 rounded font-medium text-fg-2 underline-offset-2 hover:text-fg hover:underline"
              onClick={() => {
                applyDefaults();
                setPrefilledFrom(null);
              }}
            >
              Reset
            </button>
          </span>
        )}
      </div>

      {!presets && !presetsError ? (
        <div className="space-y-4 p-4" aria-busy="true">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : (
        <div className="px-4 pt-4">
          {presetsError && (
            <InlineAlert
              className="mb-4"
              action={
                <button type="button" className="text-xs font-medium text-fg underline" onClick={() => loadPresets(true)}>
                  Retry
                </button>
              }
            >
              Presets could not be loaded. Defaults are used.
            </InlineAlert>
          )}

          <div className="space-y-4 pb-4">
            <div>
              <span className="mb-1.5 block text-xs font-medium text-fg-2">Scheduling policy</span>
              <SegmentedControl
                label="Scheduling policy"
                value={policy}
                onChange={setPolicy}
                fill
                size="sm"
                options={POLICIES.map((p) => ({
                  value: p,
                  label: (
                    <>
                      <span className={cn("hidden h-1.5 w-1.5 shrink-0 rounded-[2px] sm:inline-block", POLICY_BG[p])} aria-hidden />
                      {POLICY_LABEL[p]}
                    </>
                  ),
                }))}
              />
              <p className="mt-2 text-xs leading-relaxed text-muted">{POLICY_HINT[policy]}</p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <NumberField label="Workers" value={count} onChange={setWorkerCount} min={1} max={maxWorkers} />
              <Select label="Speed profile" value={profile} onChange={setProfileId} options={profileOptions} />
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-medium text-fg-2">Worker speeds</span>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 xl:grid-cols-2">
                {speeds.map((s, i) => (
                  <div key={i} className="flex min-w-0 items-center gap-1 rounded border border-border bg-panel/60 pl-2">
                    <span className="w-6 shrink-0 font-mono text-2xs text-muted">W{i + 1}</span>
                    <Select
                      label={`W${i + 1} speed`}
                      hideLabel
                      size="sm"
                      value={s}
                      onChange={(v) => setWorkerSpeed(i, v)}
                      options={speedOptions}
                      className="min-w-0 flex-1 [&>button]:border-0 [&>button]:bg-transparent [&>button]:px-1.5"
                    />
                  </div>
                ))}
              </div>
            </div>

            <Select label="Workload" value={presetId} onChange={applyPreset} options={presetOptions} />
          </div>

          <Disclosure title="Workload details">
            <div className="grid grid-cols-2 gap-3">
              <Select
                label="Job kind"
                value={workload.kind}
                onChange={(kind) => patchWorkload({ kind })}
                options={KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))}
              />
              <NumberField label="Jobs" value={workload.count} onChange={(c) => patchWorkload({ count: c })} min={1} max={5000} step={50} />
            </div>
            <div>
              <span className="mb-1.5 block text-xs font-medium text-fg-2">Job sizes</span>
              <SegmentedControl<SizeDist>
                label="Job size distribution"
                value={workload.size_dist}
                onChange={(size_dist) => patchWorkload({ size_dist })}
                fill
                size="sm"
                options={[
                  { value: "fixed", label: "Fixed" },
                  { value: "uniform", label: "Uniform" },
                  { value: "skewed", label: "Skewed" },
                ]}
              />
              <p className="mt-1.5 text-xs text-muted">
                {workload.size_dist === "skewed"
                  ? "Heavy-tailed: a few very large jobs. This is where balancing matters."
                  : workload.size_dist === "uniform"
                    ? "Sizes vary evenly around the mean."
                    : "Every job is the same size."}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <NumberField
                label="Mean size"
                value={workload.mean_units}
                onChange={(mean_units) => patchWorkload({ mean_units })}
                min={5}
                max={500}
                step={5}
                suffix="units"
                hint="1 unit ≈ 1 ms of CPU"
              />
              <NumberField label="Seed" value={workload.seed} onChange={(seed) => patchWorkload({ seed })} min={0} max={999999} />
            </div>
            <div>
              <span className="mb-1.5 block text-xs font-medium text-fg-2">Arrival</span>
              <SegmentedControl<Arrival>
                label="Arrival"
                value={workload.arrival}
                onChange={(arrival) => patchWorkload({ arrival, rate: workload.rate ?? 50 })}
                fill
                size="sm"
                options={[
                  { value: "burst", label: "Burst" },
                  { value: "stream", label: "Stream" },
                ]}
              />
            </div>
            {workload.arrival === "stream" && (
              <NumberField
                label="Arrival rate"
                value={workload.rate ?? 100}
                onChange={(rate) => patchWorkload({ rate })}
                min={1}
                max={2000}
                step={10}
                suffix="jobs/s"
              />
            )}
          </Disclosure>

          <Disclosure title="Fault tolerance">
            <div className="grid grid-cols-2 gap-3">
              <NumberField label="Heartbeat" value={heartbeat} onChange={setHeartbeat} min={50} max={2000} step={50} suffix="ms" />
              <NumberField label="Timeout" value={timeout} onChange={setTimeoutMs} min={500} max={60000} step={100} suffix="ms" />
            </div>
            {timeoutError ? (
              <p className="text-xs text-state-text-dead">{timeoutError}</p>
            ) : (
              <p className="text-xs text-muted">
                Suspect after {2 * heartbeat} ms of silence, dead after {timeout} ms. The timeout is at least four heartbeats so a
                busy CPU is not mistaken for a dead worker.
              </p>
            )}
            <Switch
              label="Auto-restart"
              description="Spawn a replacement when a worker dies."
              checked={autoRestart}
              onChange={setAutoRestart}
            />
          </Disclosure>

          <Disclosure title="Run name">
            <Field label="Name (optional)" htmlFor="run-name" hint="Defaults to Run N.">
              <TextInput id="run-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Skewed, 8 workers" />
            </Field>
          </Disclosure>
        </div>
      )}

      <div className="border-t border-border p-4">
        {running && runId ? (
          <Button
            variant="secondary"
            className="w-full"
            loading={stopping}
            icon={<Square className="h-3.5 w-3.5" />}
            onClick={async () => {
              setStopping(true);
              await control("Stop", () => api.stopRun(runId));
              setStopping(false);
            }}
          >
            Stop run
          </Button>
        ) : (
          <Button
            variant="primary"
            className="w-full"
            loading={starting}
            disabled={!!timeoutError || offline || engine === "experiment"}
            icon={<Play className="h-3.5 w-3.5" />}
            onClick={submit}
          >
            Start run
          </Button>
        )}
        {!running && (offline || engine === "experiment") && (
          <p className="mt-2 text-center text-xs text-muted">
            {offline ? "Waiting for the backend to come online." : "An experiment is using the engine."}
          </p>
        )}
      </div>
    </section>
  );
}
