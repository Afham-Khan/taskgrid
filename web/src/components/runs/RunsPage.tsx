"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ChevronLeft, ChevronRight, History, Search, X } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { droppedJobs, fmtInt, fmtMs, fmtNum, fmtRelative, fmtDate, POLICY_LABEL, shortId, STATUS_LABEL } from "@/lib/format";
import type { Policy, Run, RunSource, RunStatus, RunsQuery } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";
import { useLive } from "@/store/live";
import { PageHeader } from "@/components/ui/Layout";
import { FilterChip } from "@/components/ui/Fields";
import { Select } from "@/components/ui/Select";
import { PolicyBadge, StatusBadge, Tag } from "@/components/ui/Badges";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/Feedback";
import { IconButton } from "@/components/ui/Button";

const STATUSES: RunStatus[] = ["completed", "running", "stopped", "failed"];
const POLICIES: Policy[] = ["round_robin", "least_loaded", "work_stealing"];
const SOURCES: RunSource[] = ["live", "experiment"];
const PER_PAGE = [10, 25, 50, 100] as const;

/** The API filters on one value per field, so each chip group is single-select. */
function pick<T>(list: T[], v: T): T[] {
  return list[0] === v ? [] : [v];
}

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function Lost({ run }: { run: Run }) {
  if (!run.metrics) return <span className="text-subtle">–</span>;
  if (run.status === "stopped")
    return (
      <span className="num text-muted" title={`Stopped: ${fmtInt(droppedJobs(run.metrics))} jobs were dropped, not lost`}>
        –
      </span>
    );
  return (
    <span className={cn("num", run.metrics.lost === 0 ? "text-state-text-completed" : "text-state-text-dead")}>
      {fmtInt(run.metrics.lost)}
    </span>
  );
}

export function RunsPage() {
  const router = useRouter();
  const runSeq = useLive((s) => s.runSeq);
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 250);
  const [status, setStatus] = useState<RunStatus[]>([]);
  const [policy, setPolicy] = useState<Policy[]>([]);
  const [source, setSource] = useState<RunSource[]>([]);
  const [perPage, setPerPage] = useState<RunsQuery["per_page"]>(25);
  // Page resets to 1 whenever a filter changes, without a second fetch.
  const filterKey = JSON.stringify([q, status, policy, source, perPage]);
  const [pageState, setPageState] = useState({ key: filterKey, page: 1 });
  const page = pageState.key === filterKey ? pageState.page : 1;
  const setPage = (p: number) => setPageState({ key: filterKey, page: p });

  const query: RunsQuery = useMemo(
    () => ({ q: q || undefined, status, policy, source, page, per_page: perPage }),
    [q, status, policy, source, page, perPage],
  );
  const { data, error, loading, reload } = useAsync(() => api.listRuns(query), [query, runSeq]);

  const total = data?.meta.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / (perPage ?? 25)));
  const from = total ? ((data?.meta.page ?? 1) - 1) * (perPage ?? 25) + 1 : 0;
  const to = Math.min(total, from + (data?.data.length ?? 0) - 1);
  const filtered = !!(q || status.length || policy.length || source.length);
  const clear = () => {
    setText("");
    setStatus([]);
    setPolicy([]);
    setSource([]);
  };

  const rows = data?.data ?? [];
  const firstLoad = loading && !data;

  return (
    <>
      <PageHeader
        icon={<History className="h-5 w-5" />}
        title="Runs"
        description="Every live and experiment run, with its metrics."
      />

      <div className="card mb-4 flex flex-col gap-3 p-3 animate-enter">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative min-w-0 lg:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden />
            <input
              type="search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Search by name or id"
              aria-label="Search runs"
              className="h-9 w-full rounded border border-border bg-surface pl-9 pr-8 text-sm text-fg placeholder:text-subtle hover:border-border-strong focus:border-border-strong focus:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {text && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setText("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-subtle hover:text-fg"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by status">
              <span className="label mr-1">Status</span>
              {STATUSES.map((s) => (
                <FilterChip key={s} active={status.includes(s)} onClick={() => setStatus(pick(status, s))}>
                  {STATUS_LABEL[s]}
                </FilterChip>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by policy">
              <span className="label mr-1">Policy</span>
              {POLICIES.map((p) => (
                <FilterChip key={p} active={policy.includes(p)} onClick={() => setPolicy(pick(policy, p))}>
                  {POLICY_LABEL[p]}
                </FilterChip>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by source">
              <span className="label mr-1">Source</span>
              {SOURCES.map((s) => (
                <FilterChip key={s} active={source.includes(s)} onClick={() => setSource(pick(source, s))}>
                  {s === "live" ? "Live" : "Experiment"}
                </FilterChip>
              ))}
            </div>
            {filtered && (
              <button type="button" onClick={clear} className="text-xs font-medium text-muted underline-offset-2 hover:text-fg hover:underline">
                Clear all
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="card min-w-0 overflow-hidden animate-enter">
        {error && !data ? (
          <ErrorState error={error} onRetry={reload} />
        ) : !firstLoad && rows.length === 0 ? (
          <EmptyState
            icon={<History className="h-5 w-5" />}
            title={filtered ? "No runs match" : "No runs yet"}
            body={filtered ? "Try fewer filters or a different search." : "Start a run on the Live page; it appears here when it finishes."}
            action={
              filtered ? (
                <button type="button" onClick={clear} className="text-sm font-medium text-fg underline underline-offset-2">
                  Clear filters
                </button>
              ) : (
                <Link href="/" className="text-sm font-medium text-fg underline underline-offset-2">
                  Go to Live
                </Link>
              )
            }
          />
        ) : (
          <>
            <div className={cn("hidden md:block", loading && data && "opacity-60 transition-opacity")}>
              <div className="scroll-x">
                <table className="w-full min-w-[920px] text-left text-[13px]">
                  <thead className="border-b border-border bg-panel/50 text-xs text-muted">
                    <tr>
                      {["Run", "Status", "Policy", "Workers", "Jobs", "Makespan", "Throughput", "p95", "Lost", "Created"].map((h, i) => (
                        <th
                          key={h}
                          scope="col"
                          className={cn("whitespace-nowrap px-4 py-2.5 font-medium", i >= 3 && i <= 8 && "text-right")}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {firstLoad
                      ? Array.from({ length: 8 }, (_, i) => (
                          <tr key={i}>
                            {Array.from({ length: 10 }, (_, j) => (
                              <td key={j} className="px-4 py-3.5">
                                <Skeleton className={cn("h-3.5", j === 0 ? "w-36" : "w-14")} />
                              </td>
                            ))}
                          </tr>
                        ))
                      : rows.map((r) => (
                          <tr
                            key={r.id}
                            onClick={() => router.push(`/runs/${r.id}`)}
                            className="cursor-pointer transition-colors hover:bg-panel/60"
                          >
                            <td className="max-w-[260px] px-4 py-2.5">
                              <Link
                                href={`/runs/${r.id}`}
                                onClick={(e) => e.stopPropagation()}
                                className="block truncate font-medium text-fg hover:underline"
                              >
                                {r.name}
                              </Link>
                              <span className="flex items-center gap-1.5 font-mono text-2xs text-subtle">
                                {shortId(r.id)}
                                {r.source === "experiment" && <Tag className="h-4 px-1">exp</Tag>}
                              </span>
                            </td>
                            <td className="px-4 py-2.5">
                              <StatusBadge status={r.status} />
                            </td>
                            <td className="px-4 py-2.5">
                              <PolicyBadge policy={r.policy} />
                            </td>
                            <td className="px-4 py-2.5 text-right num">{r.config.workers.length}</td>
                            <td className="px-4 py-2.5 text-right num">{fmtInt(r.config.workload.count)}</td>
                            <td className="px-4 py-2.5 text-right num">{fmtMs(r.metrics?.makespan_ms)}</td>
                            <td className="px-4 py-2.5 text-right num">
                              {r.metrics ? `${fmtNum(r.metrics.throughput_jps, 1)}/s` : "–"}
                            </td>
                            <td className="px-4 py-2.5 text-right num">{fmtMs(r.metrics?.latency_ms.p95)}</td>
                            <td className="px-4 py-2.5 text-right">
                              <Lost run={r} />
                            </td>
                            <td className="whitespace-nowrap px-4 py-2.5 text-muted" title={fmtDate(r.created_at)}>
                              {fmtRelative(r.created_at)}
                            </td>
                          </tr>
                        ))}
                  </tbody>
                </table>
              </div>
            </div>

            <ul className="divide-y divide-border md:hidden" aria-label="Runs">
              {firstLoad
                ? Array.from({ length: 5 }, (_, i) => (
                    <li key={i} className="space-y-2 p-4">
                      <Skeleton className="h-4 w-1/2" />
                      <Skeleton className="h-3 w-3/4" />
                    </li>
                  ))
                : rows.map((r) => (
                    <li key={r.id}>
                      <Link href={`/runs/${r.id}`} className="block p-4 transition-colors active:bg-panel">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-fg">{r.name}</p>
                            <p className="mt-0.5 text-2xs text-subtle">
                              <span className="font-mono">{shortId(r.id)}</span> · {fmtRelative(r.created_at)}
                            </p>
                          </div>
                          <StatusBadge status={r.status} />
                        </div>
                        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted">
                          <PolicyBadge policy={r.policy} className="text-xs" />
                          <span>
                            <span className="num text-fg-2">{r.config.workers.length}</span> workers
                          </span>
                          <span>
                            <span className="num text-fg-2">{fmtInt(r.config.workload.count)}</span> jobs
                          </span>
                          <span className="num text-fg-2">{fmtMs(r.metrics?.makespan_ms)}</span>
                          <span>
                            <Lost run={r} /> lost
                          </span>
                        </div>
                      </Link>
                    </li>
                  ))}
            </ul>

            <div className="flex flex-col gap-3 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-muted" aria-live="polite">
                {total ? (
                  <>
                    <span className="num text-fg-2">
                      {fmtInt(from)}–{fmtInt(to)}
                    </span>{" "}
                    of <span className="num text-fg-2">{fmtInt(total)}</span> {total === 1 ? "run" : "runs"}
                  </>
                ) : (
                  "Loading…"
                )}
              </p>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted">Rows</span>
                  <Select
                    label="Rows per page"
                    hideLabel
                    size="sm"
                    className="w-[72px]"
                    value={perPage ?? 25}
                    onChange={(v) => setPerPage(v as RunsQuery["per_page"])}
                    options={PER_PAGE.map((n) => ({ value: n, label: String(n) }))}
                  />
                </div>
                <div className="flex items-center gap-1">
                  <IconButton label="Previous page" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    <ChevronLeft className="h-4 w-4" />
                  </IconButton>
                  <span className="min-w-[56px] text-center num text-xs text-fg-2">
                    {page} / {pages}
                  </span>
                  <IconButton label="Next page" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                    <ChevronRight className="h-4 w-4" />
                  </IconButton>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}
