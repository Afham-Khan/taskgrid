import type { ExperimentKind, ExperimentStatus } from "@/lib/types";
import type { StateKey } from "@/components/ui/Badges";

export const KIND_META: Record<ExperimentKind, { title: string; proves: string }> = {
  scalability: {
    title: "Scalability",
    proves: "How much faster the same jobs finish as workers are added, and where Amdahl's law stops the gain.",
  },
  policies: {
    title: "Policy comparison",
    proves: "Which scheduling policy balances load best when workers have different speeds.",
  },
  faults: {
    title: "Fault recovery",
    proves: "Killing workers mid-run costs a little time but never loses a job.",
  },
};

export const EXP_STATUS: Record<ExperimentStatus, { label: string; key: StateKey }> = {
  queued: { label: "Queued", key: "idle" },
  running: { label: "Running", key: "busy" },
  completed: { label: "Completed", key: "completed" },
  cancelled: { label: "Cancelled", key: "idle" },
  failed: { label: "Failed", key: "dead" },
};
