"use client";

import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { usePopover } from "./usePopover";

export interface MenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
  hint?: string;
}

interface Props {
  label: string;
  trigger: ReactNode;
  items: MenuItem[];
  triggerClassName?: string;
  align?: "left" | "right";
}

/** Menu button pattern: arrow keys, Home/End, Esc returns focus to the trigger. */
export function Menu({ label, trigger, items, triggerClassName, align = "right" }: Props) {
  const { open, setOpen, close, up, anchorRef, popRef } = usePopover<HTMLButtonElement, HTMLDivElement>();
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();

  useEffect(() => {
    if (open) itemRefs.current.find((el) => el && !el.disabled)?.focus();
  }, [open]);

  const move = (from: number, dir: 1 | -1) => {
    const n = items.length;
    for (let k = 1; k <= n; k++) {
      const j = (from + dir * k + n) % n;
      if (!items[j].disabled) {
        itemRefs.current[j]?.focus();
        return;
      }
    }
  };

  const onKey = (e: KeyboardEvent, i: number) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(i, 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(i, -1);
    } else if (e.key === "Home") {
      e.preventDefault();
      move(-1, 1);
    } else if (e.key === "End") {
      e.preventDefault();
      move(items.length, -1);
    } else if (e.key === "Tab") {
      close(false);
    }
  };

  return (
    <div className="relative">
      <button
        ref={anchorRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={cn(
          "inline-flex h-8 w-8 items-center justify-center rounded text-muted transition-colors duration-150 hover:bg-panel hover:text-fg",
          open && "bg-panel text-fg",
          triggerClassName,
        )}
      >
        {trigger}
      </button>
      {open && (
        <div
          ref={popRef}
          id={id}
          role="menu"
          aria-label={label}
          className={cn(
            "absolute z-40 w-52 rounded-md border border-border bg-elevated p-1 shadow-pop animate-fade",
            up ? "bottom-full mb-1" : "top-full mt-1",
            align === "right" ? "right-0" : "left-0",
          )}
        >
          {items.map((it, i) => (
            <button
              key={it.key}
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              tabIndex={-1}
              onKeyDown={(e) => onKey(e, i)}
              onClick={() => {
                close();
                it.onSelect();
              }}
              className={cn(
                "flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-left text-sm outline-none transition-colors",
                "focus:bg-panel hover:bg-panel disabled:cursor-not-allowed disabled:opacity-45",
                it.danger ? "text-state-text-dead" : "text-fg-2 focus:text-fg hover:text-fg",
              )}
            >
              <span className="flex h-4 w-4 items-center justify-center" aria-hidden>
                {it.icon}
              </span>
              <span className="flex-1">{it.label}</span>
              {it.hint && <span className="text-2xs text-subtle">{it.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
