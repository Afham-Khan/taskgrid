"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** Open/close state for anchored popovers: outside click, Esc, and flip-up near the viewport bottom. */
export function usePopover<A extends HTMLElement, P extends HTMLElement>() {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const anchorRef = useRef<A>(null);
  const popRef = useRef<P>(null);

  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) anchorRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (anchorRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current || !popRef.current) return;
    const a = anchorRef.current.getBoundingClientRect();
    const h = popRef.current.offsetHeight;
    setUp(a.bottom + h + 8 > window.innerHeight && a.top - h - 8 > 0);
  }, [open]);

  return { open, setOpen, close, up, anchorRef, popRef };
}
