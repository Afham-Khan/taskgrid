"use client";

import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/cn";
import { usePopover } from "./usePopover";

export interface Option<T extends string | number> {
  value: T;
  label: string;
  hint?: string;
  icon?: ReactNode;
}

interface Props<T extends string | number> {
  value: T;
  onChange: (v: T) => void;
  options: Option<T>[];
  label: string;
  hideLabel?: boolean;
  className?: string;
  size?: "sm" | "md";
  disabled?: boolean;
  align?: "left" | "right";
}

/** Listbox-pattern select. Never a native <select>. */
export function Select<T extends string | number>({
  value,
  onChange,
  options,
  label,
  hideLabel,
  className,
  size = "md",
  disabled,
  align = "left",
}: Props<T>) {
  const { open, setOpen, close, up, anchorRef, popRef } = usePopover<HTMLButtonElement, HTMLUListElement>();
  const [active, setActive] = useState(0);
  const id = useId();
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (open) {
      setActive(Math.max(0, options.findIndex((o) => o.value === value)));
      popRef.current?.focus();
    }
  }, [open, options, value, popRef]);

  const choose = (i: number) => {
    onChange(options[i].value);
    close();
  };

  const onListKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(options.length - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(options.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      choose(active);
    } else if (e.key === "Tab") {
      close(false);
    } else if (e.key.length === 1) {
      const i = options.findIndex((o) => o.label.toLowerCase().startsWith(e.key.toLowerCase()));
      if (i >= 0) setActive(i);
    }
  };

  return (
    <div className={cn("relative", className)}>
      {!hideLabel && (
        <span id={`${id}-l`} className="mb-1.5 block text-xs font-medium text-fg-2">
          {label}
        </span>
      )}
      <button
        ref={anchorRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={hideLabel ? undefined : `${id}-l ${id}-v`}
        aria-label={hideLabel ? `${label}: ${current?.label ?? ""}` : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={cn(
          "flex w-full items-center gap-2 rounded border border-border bg-surface text-left text-fg transition-colors duration-150",
          "hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-50",
          open && "border-border-strong",
          size === "sm" ? "h-8 px-2.5 text-[13px]" : "h-9 px-3 text-sm",
        )}
      >
        {current?.icon}
        <span id={`${id}-v`} className="min-w-0 flex-1 truncate">
          {current?.label ?? "Select"}
        </span>
        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
      </button>
      {open && (
        <ul
          ref={popRef}
          role="listbox"
          tabIndex={-1}
          aria-label={label}
          aria-activedescendant={`${id}-o${active}`}
          onKeyDown={onListKey}
          className={cn(
            "absolute z-40 max-h-72 min-w-full overflow-auto rounded-md border border-border bg-elevated p-1 shadow-pop outline-none animate-fade",
            up ? "bottom-full mb-1" : "top-full mt-1",
            align === "right" ? "right-0" : "left-0",
          )}
        >
          {options.map((o, i) => {
            const selected = o.value === value;
            return (
              <li
                key={String(o.value)}
                id={`${id}-o${i}`}
                role="option"
                aria-selected={selected}
                onPointerEnter={() => setActive(i)}
                onClick={() => choose(i)}
                className={cn(
                  "flex cursor-pointer items-start gap-2 rounded px-2 py-1.5 text-sm",
                  i === active ? "bg-panel text-fg" : "text-fg-2",
                )}
              >
                <Check className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", selected ? "text-fg" : "invisible")} aria-hidden />
                {o.icon}
                <span className="min-w-0 flex-1">
                  <span className="block whitespace-nowrap">{o.label}</span>
                  {o.hint && <span className="block text-xs text-muted">{o.hint}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
