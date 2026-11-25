import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { POLICY_BG, POLICY_LABEL, STATUS_LABEL } from "@/lib/format";
import type { DisplayState, Policy, RunStatus, SnapshotStatus } from "@/lib/types";

export type StateKey = "idle" | "busy" | "suspect" | "dead" | "frozen" | "stolen" | "completed";

export const STATE_DOT: Record<StateKey, string> = {
  idle: "bg-state-idle",
  busy: "bg-state-busy",
  suspect: "bg-state-suspect",
  dead: "bg-state-dead",
  frozen: "bg-state-frozen",
  stolen: "bg-state-stolen",
  completed: "bg-state-completed",
};

export const STATE_TEXT: Record<StateKey, string> = {
  idle: "text-state-text-idle",
  busy: "text-state-text-busy",
  suspect: "text-state-text-suspect",
  dead: "text-state-text-dead",
  frozen: "text-state-text-frozen",
  stolen: "text-state-text-stolen",
  completed: "text-state-text-completed",
};

const STATE_CHIP: Record<StateKey, string> = {
  idle: "bg-state-idle/10 border-state-idle/25",
  busy: "bg-state-busy/[0.14] border-state-busy/35",
  suspect: "bg-state-suspect/10 border-state-suspect/30",
  dead: "bg-state-dead/10 border-state-dead/30",
  frozen: "bg-state-frozen/10 border-state-frozen/30",
  stolen: "bg-state-stolen/10 border-state-stolen/30",
  completed: "bg-state-completed/10 border-state-completed/30",
};

export function displayKey(s: DisplayState): StateKey {
  if (s === "starting") return "idle";
  if (s === "hung") return "frozen";
  return s;
}

export const STATE_LABEL: Record<DisplayState, string> = {
  starting: "Starting",
  idle: "Idle",
  busy: "Busy",
  suspect: "Suspect",
  dead: "Dead",
  hung: "Frozen",
};

export function Dot({ state, pulse, className }: { state: StateKey; pulse?: boolean; className?: string }) {
  return (
    <span
      className={cn("inline-block h-2 w-2 shrink-0 rounded-full", STATE_DOT[state], pulse && "animate-pulse", className)}
      aria-hidden
    />
  );
}

export function Chip({ state, children, className }: { state: StateKey; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-xs font-medium",
        STATE_CHIP[state],
        STATE_TEXT[state],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function StateChip({ state }: { state: DisplayState }) {
  const k = displayKey(state);
  return (
    <Chip state={k}>
      <Dot state={k} pulse={state === "busy" || state === "suspect"} />
      {STATE_LABEL[state]}
    </Chip>
  );
}

const STATUS_KEY: Record<RunStatus | SnapshotStatus, StateKey> = {
  starting: "idle",
  running: "busy",
  stalled: "dead",
  completed: "completed",
  stopped: "idle",
  failed: "dead",
};

export function StatusBadge({ status }: { status: RunStatus | SnapshotStatus }) {
  const k = STATUS_KEY[status];
  const label = STATUS_LABEL[status];
  return (
    <Chip state={k}>
      <Dot state={k} pulse={status === "running" || status === "starting"} />
      {label}
    </Chip>
  );
}

export function PolicyBadge({ policy, className }: { policy: Policy; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] text-fg-2", className)}>
      <span className={cn("h-2 w-2 rounded-[2px]", POLICY_BG[policy])} aria-hidden />
      {POLICY_LABEL[policy]}
    </span>
  );
}

export function Tag({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center whitespace-nowrap rounded border border-border bg-panel px-1.5 text-2xs font-medium tabular-nums text-fg-2",
        className,
      )}
    >
      {children}
    </span>
  );
}
