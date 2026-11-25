"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Activity, BookOpen, Cpu, FlaskConical, History, Moon, Sun } from "lucide-react";
import { cn } from "@/lib/cn";
import { MOCK } from "@/lib/api";
import { connectLive, reconnectNow, selectEngineState, useLive } from "@/store/live";
import { loadSystem, useStatic } from "@/store/static";
import { Toaster } from "@/components/ui/Toast";
import { Tooltip } from "@/components/ui/Tooltip";
import { Dot } from "@/components/ui/Badges";

const NAV = [
  { href: "/", label: "Live", icon: Activity },
  { href: "/experiments", label: "Experiments", icon: FlaskConical },
  { href: "/runs", label: "Runs", icon: History },
  { href: "/guide", label: "Guide", icon: BookOpen },
];

function isActive(path: string, href: string) {
  return href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);
}

function Mark({ size = 28 }: { size?: number }) {
  return <Image src="/taskgrid-mark.svg" alt="" width={size} height={size} priority className="rounded-[7px]" />;
}

function Sidebar() {
  const path = usePathname();
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-16 flex-col border-r border-border bg-surface md:flex lg:w-56">
      <Link href="/" className="flex h-14 items-center gap-2.5 px-4 lg:px-5" aria-label="TaskGrid home">
        <Mark />
        <span className="hidden text-[15px] font-semibold tracking-[-0.01em] text-fg lg:inline">TaskGrid</span>
      </Link>
      <nav aria-label="Main" className="mt-2 flex flex-col gap-0.5 px-3">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = isActive(path, href);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              title={label}
              className={cn(
                "flex h-9 items-center justify-center gap-2.5 rounded px-2.5 text-sm font-medium transition-colors duration-150 lg:justify-start",
                active ? "bg-panel text-fg" : "text-muted hover:bg-panel/70 hover:text-fg",
              )}
            >
              <Icon className="h-[17px] w-[17px] shrink-0" aria-hidden />
              <span className="hidden lg:inline">{label}</span>
            </Link>
          );
        })}
      </nav>
      <div className="mt-auto hidden px-5 pb-5 lg:block">
        <p className="text-2xs leading-relaxed text-subtle">
          Parallel &amp; Distributed Computing
          <br />
          Afham · Zain · Daniyal · Wasay
        </p>
      </div>
    </aside>
  );
}

function BottomNav() {
  const path = usePathname();
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = isActive(path, href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-14 flex-col items-center justify-center gap-1 text-2xs font-medium",
              active ? "text-fg" : "text-muted",
            )}
          >
            <Icon className="h-5 w-5" aria-hidden />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

type Theme = "light" | "night";

function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("light");
  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === "night" ? "night" : "light");
  }, []);
  const toggle = () => {
    const next: Theme = theme === "night" ? "light" : "night";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("tg-theme", next);
    } catch {
      /* storage unavailable: theme still applies for this visit */
    }
  };
  const label = theme === "night" ? "Switch to light theme" : "Switch to Night theme";
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      className="inline-flex h-8 w-8 items-center justify-center rounded text-muted transition-colors hover:bg-panel hover:text-fg"
    >
      {theme === "night" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}

function ConnectionPill() {
  const conn = useLive((s) => s.conn);
  const liveEngine = useLive(selectEngineState);
  const online = conn === "open";
  const engine = online ? liveEngine : "idle";
  const engineLabel = !online ? "Unknown" : engine === "running" ? "Running" : engine === "experiment" ? "Experiment" : "Idle";
  return (
    <div className="flex items-center gap-2">
      <Tooltip
        side="bottom"
        content={online ? "Connected to the TaskGrid API" : conn === "connecting" ? "Connecting…" : "API not reachable. Retrying."}
      >
        <button
          type="button"
          onClick={() => !online && reconnectNow()}
          className="inline-flex h-8 items-center gap-2 rounded-full border border-border bg-surface px-3 text-xs font-medium text-fg-2"
          aria-label={online ? "Backend online" : "Backend offline, retry now"}
        >
          <Dot state={online ? "completed" : conn === "connecting" ? "idle" : "dead"} pulse={conn === "connecting"} />
          <span className="hidden sm:inline">{online ? "Online" : conn === "connecting" ? "Connecting" : "Offline"}</span>
        </button>
      </Tooltip>
      <span
        className={cn(
          "inline-flex h-8 items-center gap-2 rounded-full border px-3 text-xs font-medium",
          engine === "idle" ? "border-border bg-surface text-muted" : "border-brand/40 bg-brand/15 text-brand-text",
        )}
        aria-label={`Engine ${engineLabel}`}
      >
        <Dot state={engine === "idle" ? "idle" : "busy"} pulse={engine !== "idle"} />
        {engineLabel}
      </span>
    </div>
  );
}

function MachineInfo() {
  const system = useStatic((s) => s.system);
  if (!system) return null;
  return (
    <Tooltip side="bottom" content={`${system.platform} · Python ${system.python}`}>
      <span className="hidden h-8 items-center gap-1.5 rounded-full px-2 text-xs text-muted lg:inline-flex" tabIndex={0}>
        <Cpu className="h-3.5 w-3.5" aria-hidden />
        <span className="num">{system.cpu_physical}</span> cores
        <span className="text-subtle">/</span>
        <span className="num">{system.cpu_logical}</span> threads
      </span>
    </Tooltip>
  );
}

function TopBar() {
  return (
    <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-border bg-bg/90 px-4 backdrop-blur-sm sm:px-6">
      <Link href="/" className="flex items-center gap-2 md:hidden" aria-label="TaskGrid home">
        <Mark size={26} />
        <span className="text-[15px] font-semibold text-fg">TaskGrid</span>
      </Link>
      {MOCK && (
        <span className="hidden rounded border border-dashed border-border-strong px-1.5 py-0.5 text-2xs font-medium uppercase tracking-wide text-muted sm:inline">
          Mock data
        </span>
      )}
      <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
        <MachineInfo />
        <ConnectionPill />
        <ThemeToggle />
      </div>
    </header>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  useEffect(() => {
    void loadSystem();
    return connectLive();
  }, []);
  return (
    <>
      <a
        href="#main"
        className="sr-only z-[80] rounded bg-primary px-3 py-2 text-sm text-primary-fg focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>
      <Sidebar />
      <div className="min-h-screen md:pl-16 lg:pl-56">
        <TopBar />
        <main id="main" className="mx-auto w-full max-w-[1480px] px-4 pb-[calc(3.5rem+env(safe-area-inset-bottom)+2rem)] pt-6 sm:px-6 md:pb-10">
          {children}
        </main>
      </div>
      <BottomNav />
      <Toaster />
    </>
  );
}
