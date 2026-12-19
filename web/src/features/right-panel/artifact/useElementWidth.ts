/**
 * Measure an element's content width, reactively.
 *
 * Used by the Artifact preview to tell the truth about viewport scaling: the
 * preset is a target width and the pane decides how much of it is visible.
 * The initial `useLayoutEffect` read covers the first paint; a ResizeObserver
 * follows later resizes. 0 means "not measured" (hidden pane, test DOM), and
 * callers must not invent a width in that case.
 */

import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** The ref to attach, and the last measured content width in px (0 = unknown). */
export interface ElementWidth {
  ref: RefObject<HTMLDivElement | null>;
  width: number;
}

export function useElementWidth(): ElementWidth {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = (): void => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return { ref, width };
}
