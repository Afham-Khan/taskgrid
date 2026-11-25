"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, BookOpen, FileCode2, UserRound } from "lucide-react";
import { cn } from "@/lib/cn";
import { PageHeader } from "@/components/ui/Layout";
import { GUIDE } from "./content";

export function GuidePage() {
  const [active, setActive] = useState(GUIDE[0].id);

  useEffect(() => {
    const els = GUIDE.map((g) => document.getElementById(g.id)).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "-72px 0px -60% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <>
      <PageHeader
        icon={<BookOpen className="h-5 w-5" />}
        title="Guide"
        description="Every parallel and distributed computing idea in TaskGrid: what it is, where to see it, and who built it."
      />

      <nav aria-label="Guide sections" className="scroll-x -mx-4 mb-5 px-4 lg:hidden">
        <ul className="flex w-max gap-1.5">
          {GUIDE.map((g) => (
            <li key={g.id}>
              <a
                href={`#${g.id}`}
                className={cn(
                  "inline-flex h-8 items-center whitespace-nowrap rounded-full border px-3 text-xs font-medium",
                  active === g.id ? "border-primary bg-primary text-primary-fg" : "border-border bg-surface text-fg-2",
                )}
              >
                {g.title}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <div className="grid gap-8 lg:grid-cols-[200px_minmax(0,1fr)] xl:grid-cols-[220px_minmax(0,760px)]">
        <nav aria-label="On this page" className="hidden lg:block">
          <div className="sticky top-20">
            <p className="label mb-3">On this page</p>
            <ul className="space-y-0.5 border-l border-border">
              {GUIDE.map((g) => (
                <li key={g.id}>
                  <a
                    href={`#${g.id}`}
                    aria-current={active === g.id ? "location" : undefined}
                    className={cn(
                      "-ml-px block border-l py-1.5 pl-3 text-[13px] transition-colors",
                      active === g.id ? "border-fg font-medium text-fg" : "border-transparent text-muted hover:text-fg",
                    )}
                  >
                    {g.title}
                  </a>
                  {active === g.id && (
                    <ul className="mb-1 animate-fade">
                      {g.concepts.map((c) => (
                        <li key={c.id}>
                          <a href={`#${c.id}`} className="block py-1 pl-6 text-xs text-muted hover:text-fg">
                            {c.title}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
            <div className="mt-6 rounded-md border border-border bg-surface p-3 text-xs leading-relaxed text-muted">
              Lectures: L1 parallelism, L2 fault tolerance, L4 heterogeneity and load balancing, L6 message passing, L7 MIMD and
              multithreading, L10 performance analysis, L13 scalability, L14 scheduling.
            </div>
          </div>
        </nav>

        <div className="min-w-0 space-y-12">
          {GUIDE.map((g) => (
            <section key={g.id} id={g.id} aria-labelledby={`${g.id}-h`} className="scroll-mt-20">
              <h2 id={`${g.id}-h`} className="text-lg font-semibold tracking-[-0.01em] text-fg">
                {g.title}
              </h2>
              <p className="mt-1 text-sm text-muted">{g.intro}</p>
              <div className="mt-5 space-y-4">
                {g.concepts.map((c) => (
                  <article key={c.id} id={c.id} className="card scroll-mt-20 p-5">
                    <header className="flex items-start justify-between gap-3">
                      <h3 className="text-[15px] font-semibold text-fg">{c.title}</h3>
                      <span className="shrink-0 rounded border border-border bg-panel px-1.5 py-0.5 font-mono text-2xs text-fg-2">
                        {c.lecture}
                      </span>
                    </header>
                    <div className="mt-2 space-y-2 text-sm leading-relaxed text-fg-2">
                      {c.body.map((p, i) => (
                        <p key={i}>{p}</p>
                      ))}
                    </div>
                    {c.formula && (
                      <div className="mt-3 space-y-1 rounded-md border border-border bg-panel px-3 py-2.5">
                        {c.formula.map((f) => (
                          <code key={f} className="block font-mono text-[13px] text-fg">
                            {f}
                          </code>
                        ))}
                      </div>
                    )}
                    <footer className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3 text-xs">
                      <Link href={c.where.href} className="inline-flex items-center gap-1 font-medium text-fg hover:underline">
                        {c.where.label}
                        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                      </Link>
                      <span className="inline-flex min-w-0 items-center gap-1.5 text-muted">
                        <FileCode2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        <span className="sr-only">Module:</span>
                        <span className="truncate font-mono text-fg-2">{c.modules.join(", ")}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-muted">
                        <UserRound className="h-3.5 w-3.5" aria-hidden />
                        <span className="sr-only">Owner:</span>
                        {c.owner}
                      </span>
                    </footer>
                  </article>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
