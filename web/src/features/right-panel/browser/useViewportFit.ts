/**
 * Fit-to-panel wiring for one Browser pane.
 *
 * The observed element is the page area (the box the canvas fills); its
 * content box IS the viewport the page should render at, so Fit is simply
 * "measure the panel, clamp, post". The ResizeObserver path is debounced
 * (panel drags fire continuously) while an explicit preset click posts
 * immediately - the user asked for exactly that size.
 *
 * Requests are de-duplicated by tab + size: a repeated observer entry never
 * re-posts, but a tab switch does (the viewport belongs to the page, not the
 * panel), so switching tabs re-applies Fit instead of leaving the previous
 * tab's size behind. There is no fixed default to revert to.
 *
 * Only a LIVE tab (one that names a page or a native tab) has a session to
 * configure; a blank tab stays lazy.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { WorkspaceRef } from "@shared/workspaceRef";
import { setBrowserViewport } from "./browserControlApi";
import {
  clampViewport,
  fitViewport,
  presetViewport,
  viewportKey,
  type BrowserViewportSize,
  type ViewportPresetId,
} from "./viewportFit";

/** Debounce for ResizeObserver-driven fit requests (ms). */
export const FIT_DEBOUNCE_MS = 175;

/** Layout size of an element's content box (client area, padding excluded). */
export function elementContentSize(element: HTMLElement): BrowserViewportSize {
  return { width: element.clientWidth, height: element.clientHeight };
}

/** Ships one size to the backend. Injectable so tests never touch fetch. */
export type ViewportSender = (scope: WorkspaceRef, size: BrowserViewportSize) => void;

function defaultViewportSender(scope: WorkspaceRef, size: BrowserViewportSize): void {
  void setBrowserViewport(scope, size);
}

export interface UseViewportFitOptions {
  /** A live tab exists (a blank tab has no session to configure). */
  live: boolean;
  /** Identity of the shown tab; a change re-applies Fit. */
  tabId: string;
  /** The pane's pinned destination scope. */
  scopeRef: WorkspaceRef | null;
  /** The page area element. */
  viewportRef: RefObject<HTMLElement | null>;
  /** Test seam: size of the page area (defaults to its client box). */
  measure?: (element: HTMLElement) => BrowserViewportSize;
  /** Test seam: where requests go (defaults to the viewport route). */
  send?: ViewportSender;
  /** Debounce override (tests). */
  debounceMs?: number;
}

export interface ViewportFitView {
  /** Selected preset; Fit is the default for every tab. */
  mode: ViewportPresetId;
  /** Last size requested (or the preset's clamped size). */
  applied: BrowserViewportSize | null;
  /** Pick a preset: Fit re-measures now, the others post their clamped size. */
  selectPreset: (preset: ViewportPresetId) => void;
}

export function useViewportFit({
  live,
  tabId,
  scopeRef,
  viewportRef,
  measure = elementContentSize,
  send = defaultViewportSender,
  debounceMs = FIT_DEBOUNCE_MS,
}: UseViewportFitOptions): ViewportFitView {
  const [mode, setMode] = useState<ViewportPresetId>("fit");
  const [applied, setApplied] = useState<BrowserViewportSize | null>(null);

  // Refs keep the observer callbacks and pending timers reading the CURRENT
  // values instead of the render they were created in.
  const modeRef = useRef<ViewportPresetId>("fit");
  modeRef.current = mode;
  const lastSentRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<BrowserViewportSize | null>(null);
  const measureRef = useRef(measure);
  measureRef.current = measure;
  const sendRef = useRef(send);
  sendRef.current = send;
  const scopeRefRef = useRef(scopeRef);
  scopeRefRef.current = scopeRef;

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingRef.current = null;
  }, []);

  /** Post one size unless this tab already asked for exactly it. */
  const sendNow = useCallback(
    (size: BrowserViewportSize) => {
      const scope = scopeRefRef.current;
      if (!scope) return;
      const clamped = clampViewport(size.width, size.height);
      const key = `${tabId}:${viewportKey(clamped)}`;
      if (lastSentRef.current === key) return;
      lastSentRef.current = key;
      setApplied(clamped);
      sendRef.current(scope, clamped);
    },
    [tabId],
  );

  /** Debounced Fit request: only the newest measurement survives the wait. */
  const scheduleFit = useCallback(
    (size: BrowserViewportSize) => {
      if (size.width <= 0 || size.height <= 0) return;
      pendingRef.current = size;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        const pending = pendingRef.current;
        pendingRef.current = null;
        // A preset picked while the timer ran wins over the stale fit.
        if (pending && modeRef.current === "fit") sendNow(fitViewport(pending));
      }, debounceMs);
    },
    [debounceMs, sendNow],
  );

  // Open and tab switch: every tab starts in Fit, and the first size is
  // measured directly (a real ResizeObserver also delivers an initial entry,
  // but the hook must not depend on that). `scheduleFit` closes over the tab
  // id, so a tab switch re-runs this through that dependency.
  useEffect(() => {
    if (!live) return;
    modeRef.current = "fit";
    setMode("fit");
    lastSentRef.current = null;
    const element = viewportRef.current;
    if (element) scheduleFit(measureRef.current(element));
    return cancel;
  }, [live, scheduleFit, viewportRef, cancel]);

  // Panel resize: observe the page area and debounce the fit.
  useEffect(() => {
    if (!live) return;
    const element = viewportRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      if (modeRef.current !== "fit") return;
      const rect = entries[0]?.contentRect;
      const size =
        rect && rect.width > 0 && rect.height > 0
          ? { width: rect.width, height: rect.height }
          : measureRef.current(element);
      scheduleFit(size);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancel();
    };
  }, [live, scheduleFit, viewportRef, cancel]);

  const selectPreset = useCallback(
    (preset: ViewportPresetId) => {
      modeRef.current = preset;
      setMode(preset);
      cancel();
      const element = viewportRef.current;
      const host = element ? measureRef.current(element) : { width: 0, height: 0 };
      if (preset === "fit") {
        // Nothing measured (hidden pane): keep Fit selected and wait for the
        // observer instead of posting a bogus minimum size.
        if (host.width <= 0 || host.height <= 0) return;
        sendNow(fitViewport(host));
        return;
      }
      sendNow(presetViewport(preset, host));
    },
    [cancel, sendNow, viewportRef],
  );

  return { mode, applied, selectPreset };
}
