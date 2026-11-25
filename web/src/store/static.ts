"use client";

/** System info and presets: fetched once per page load and shared by every screen. */
import { create } from "zustand";
import { api } from "@/lib/api";
import type { Presets, SystemInfo } from "@/lib/types";

interface StaticState {
  system: SystemInfo | null;
  presets: Presets | null;
  systemError: boolean;
  presetsError: boolean;
}

export const useStatic = create<StaticState>()(() => ({
  system: null,
  presets: null,
  systemError: false,
  presetsError: false,
}));

let systemReq: Promise<void> | null = null;
let presetsReq: Promise<void> | null = null;

export function loadSystem(force = false) {
  if (systemReq && !force) return systemReq;
  systemReq = api
    .system()
    .then((system) => useStatic.setState({ system, systemError: false }))
    .catch(() => {
      systemReq = null;
      useStatic.setState({ systemError: true });
    });
  return systemReq;
}

export function loadPresets(force = false) {
  if (presetsReq && !force) return presetsReq;
  presetsReq = api
    .presets()
    .then((presets) => useStatic.setState({ presets, presetsError: false }))
    .catch(() => {
      presetsReq = null;
      useStatic.setState({ presetsError: true });
    });
  return presetsReq;
}
