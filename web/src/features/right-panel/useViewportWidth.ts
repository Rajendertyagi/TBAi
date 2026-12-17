import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function getSnapshot(): number {
  return window.innerWidth;
}

/**
 * Live window width, read through `useSyncExternalStore` so the shell's
 * dock-vs-float decision re-renders exactly when the window resizes.
 */
export function useViewportWidth(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
