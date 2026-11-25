"use client";

import { useCallback, useState } from "react";
import { api, describeError } from "@/lib/api";
import type { CreateRunBody } from "@/lib/types";
import { toast } from "@/components/ui/Toast";
import { rememberRunConfig, useLive } from "@/store/live";

export function useStartRun() {
  const [starting, setStarting] = useState(false);
  const start = useCallback(async (body: CreateRunBody) => {
    setStarting(true);
    try {
      useLive.getState().dismissFinished();
      const run = await api.createRun(body);
      if (run?.config) rememberRunConfig(run);
    } catch (e) {
      toast.error("Run not started", describeError(e));
    } finally {
      setStarting(false);
    }
  }, []);
  return { start, starting };
}

/** Wraps a live control call (kill, freeze, speed, add, stop) with an error toast. */
export async function control(label: string, fn: () => Promise<unknown>, success?: string) {
  try {
    await fn();
    if (success) toast.info(success);
  } catch (e) {
    toast.error(`${label} failed`, describeError(e));
  }
}
