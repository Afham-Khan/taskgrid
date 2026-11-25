"use client";

import { useEffect, useRef, useState } from "react";

function prefersReduced() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Eases from the previous value to the new one. Live values (updated often) skip the tween. */
export function CountUp({
  value,
  format,
  duration = 600,
}: {
  value: number;
  format: (n: number) => string;
  duration?: number;
}) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  const lastChange = useRef(0);
  const shownRef = useRef(value);

  useEffect(() => {
    const now = performance.now();
    const frequent = now - lastChange.current < duration;
    lastChange.current = now;
    if (prefersReduced() || frequent) {
      shownRef.current = value;
      setShown(value);
      return;
    }
    from.current = shownRef.current;
    let raf = 0;
    const start = now;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / duration);
      const e = 1 - Math.pow(1 - k, 3);
      const v = from.current + (value - from.current) * e;
      shownRef.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);

  return <>{format(shown)}</>;
}
