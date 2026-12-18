/**
 * React wiring for one Browser pane's relay + canvas.
 *
 * The hook owns the relay client for the lifetime of the pane. Its effect is
 * keyed by scope and liveness, so:
 * - a blank tab never connects (nothing to show, and it must not spawn a
 *   browser session);
 * - unmount (panel hidden or suppressed by the shell) disposes the client,
 *   which closes the socket cleanly - the daemon keeps running;
 * - remount reconnects, and the upstream sends `status`/`tabs` once on
 *   connect, so the view refreshes without polling.
 *
 * Pointer coordinates map through the canvas's live bounding rect and the
 * LATEST PAINTED frame's metadata (never the configured viewport), and every
 * input message is generation-stamped by the client.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CompositionEvent as ReactCompositionEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  RefObject,
} from "react";
import type { WorkspaceRef } from "@shared/workspaceRef";
import {
  isBrowserTabLive,
  useRightPanelStore,
  type BrowserTabRecord,
} from "../state/rightPanelStore";
import { parseWorkspaceRefKey, workspaceRefKey } from "../state/scopeRef";
import { fetchBrowserDiagnostics, type BrowserInstallDiagnostic } from "./browserDiagnostics";
import { paintFrameToCanvas } from "./frameCodec";
import {
  charInputMessage,
  keyboardMessagesFor,
  mapPointerToPage,
  modifierBits,
  mouseInputMessage,
  wheelInputMessage,
} from "./inputMapping";
import {
  BrowserRelayClient,
  idleRelaySnapshot,
  RELAY_RECONNECT_DELAYS_MS,
  type RelaySnapshot,
} from "./relayClient";

/** Browser-level shortcuts the toolbar can forward to the page. */
export type PageShortcut = "find" | "zoom-in" | "zoom-out" | "zoom-reset" | "stop" | "enter";

/** Key, code and chord per shortcut. */
const PAGE_SHORTCUT_KEYS: Record<PageShortcut, { key: string; code: string; ctrl: boolean }> = {
  find: { key: "f", code: "KeyF", ctrl: true },
  "zoom-in": { key: "+", code: "Equal", ctrl: true },
  "zoom-out": { key: "-", code: "Minus", ctrl: true },
  "zoom-reset": { key: "0", code: "Digit0", ctrl: true },
  stop: { key: "Escape", code: "Escape", ctrl: false },
  enter: { key: "Enter", code: "Enter", ctrl: false },
};

/** What the Browser surface renders plus the handlers it binds. */
export interface BrowserRelayView extends RelaySnapshot {
  /** Reconnect budget ceiling, for the reconnect copy. */
  maxReconnectAttempts: number;
  /** Last install diagnostic (only requested while the relay is unavailable). */
  diagnostics: BrowserInstallDiagnostic | null;
  diagnosticsLoading: boolean;
  /** User asked to reconnect after a terminal state. */
  retry: () => void;
  /** User asked for a fresh install diagnostic. */
  refreshDiagnostics: () => void;
  /** Forward one browser-level shortcut (find/zoom) through the relay. */
  sendPageShortcut: (shortcut: PageShortcut) => boolean;
  /** Type text into the focused page element (the find box). */
  sendPageText: (text: string) => boolean;
  onCanvasMouseDown: (event: ReactMouseEvent<HTMLCanvasElement>) => void;
  onCanvasMouseUp: (event: ReactMouseEvent<HTMLCanvasElement>) => void;
  onCanvasMouseMove: (event: ReactMouseEvent<HTMLCanvasElement>) => void;
  onCanvasMouseLeave: (event: ReactMouseEvent<HTMLCanvasElement>) => void;
  onCanvasKeyDown: (event: ReactKeyboardEvent<HTMLCanvasElement>) => void;
  onCanvasKeyUp: (event: ReactKeyboardEvent<HTMLCanvasElement>) => void;
  onCanvasCompositionEnd: (event: ReactCompositionEvent<HTMLCanvasElement>) => void;
}

/** Diagnostics are expensive (a live doctor probe), so only these states ask for them. */
function relayNeedsDiagnostics(snapshot: RelaySnapshot): boolean {
  return (
    snapshot.phase === "unavailable" ||
    snapshot.relayState === "stream_unavailable" ||
    snapshot.lastError === "relay_unreachable"
  );
}

export interface UseBrowserRelayOptions {
  tab: BrowserTabRecord;
  /** The pane's DESTINATION scope; pinned independently of the page browsed. */
  scopeRef: WorkspaceRef | null;
  canvasRef: RefObject<HTMLCanvasElement | null>;
}

export function useBrowserRelay({
  tab,
  scopeRef,
  canvasRef,
}: UseBrowserRelayOptions): BrowserRelayView {
  const live = isBrowserTabLive(tab);
  const scopeKey = scopeRef ? workspaceRefKey(scopeRef) : null;
  const [snapshot, setSnapshot] = useState<RelaySnapshot>(idleRelaySnapshot);
  const clientRef = useRef<BrowserRelayClient | null>(null);
  /** Button of the press that has not been released yet (null when none). */
  const pressedButtonRef = useRef<number | null>(null);

  useEffect(() => {
    if (!live || !scopeKey) {
      setSnapshot((previous) => (previous.phase === "idle" ? previous : idleRelaySnapshot()));
      return;
    }
    const ref = parseWorkspaceRefKey(scopeKey);
    if (!ref) return;
    setSnapshot(idleRelaySnapshot());
    const client = new BrowserRelayClient({
      scopeKey,
      paintFrame: (frame) => {
        const canvas = canvasRef.current;
        if (!canvas) return false;
        return paintFrameToCanvas(canvas, frame);
      },
      onTabs: (tabs) => useRightPanelStore.getState().syncBrowserTabs(ref, tabs),
      onSnapshot: (next) => setSnapshot(next),
    });
    clientRef.current = client;
    client.start();
    return () => {
      client.dispose();
      if (clientRef.current === client) clientRef.current = null;
    };
  }, [live, scopeKey, canvasRef]);

  // Wheel is bound natively: React's onWheel is passive and could not
  // preventDefault the panel's own scroll while the page consumes the wheel.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!live || !canvas) return;
    const onWheel = (event: WheelEvent) => {
      const client = clientRef.current;
      if (!client) return;
      const point = mapPointerToPage(
        event.clientX,
        event.clientY,
        canvas.getBoundingClientRect(),
        client.getFrameMetadata(),
      );
      if (!point) return;
      event.preventDefault();
      client.sendInput(wheelInputMessage(point, event.deltaX, event.deltaY, modifierBits(event)));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [live, canvasRef]);

  // Install diagnostics: fetched once when the relay reports it is unusable,
  // and again only on explicit request - never polled.
  const [diagnostics, setDiagnostics] = useState<BrowserInstallDiagnostic | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const diagnosticsRequest = useRef(0);

  const refreshDiagnostics = useCallback(() => {
    if (!scopeKey) return;
    const request = ++diagnosticsRequest.current;
    setDiagnosticsLoading(true);
    void fetchBrowserDiagnostics(scopeKey).then((result) => {
      if (request !== diagnosticsRequest.current) return;
      setDiagnosticsLoading(false);
      if (result) setDiagnostics(result);
    });
  }, [scopeKey]);

  const needsDiagnostics = relayNeedsDiagnostics(snapshot);
  useEffect(() => {
    if (!needsDiagnostics) return;
    refreshDiagnostics();
  }, [needsDiagnostics, refreshDiagnostics]);

  const retry = useCallback(() => {
    setDiagnostics(null);
    clientRef.current?.retry();
  }, []);

  /**
   * Forward one shortcut as ordinary page input - the same wire path as a
   * user keypress, so the relay's generation stamping applies unchanged.
   */
  const sendPageShortcut = useCallback((shortcut: PageShortcut): boolean => {
    const client = clientRef.current;
    if (!client) return false;
    const { key, code, ctrl } = PAGE_SHORTCUT_KEYS[shortcut];
    const messages = keyboardMessagesFor({
      key,
      code,
      type: "keydown",
      ctrlKey: ctrl,
      altKey: false,
      metaKey: false,
      shiftKey: false,
    });
    let sent = false;
    for (const message of messages) sent = client.sendInput(message) || sent;
    return sent;
  }, []);

  /** Type text as `char` input; false when any character could not be sent. */
  const sendPageText = useCallback((text: string): boolean => {
    const client = clientRef.current;
    if (!client || text === "") return false;
    let sent = true;
    for (const char of Array.from(text)) {
      if (!client.sendInput(charInputMessage(char))) sent = false;
    }
    return sent;
  }, []);

  /**
   * Map and send one pointer event. No painted frame means no geometry to map
   * against, so the event is dropped rather than guessed from the viewport.
   */
  const sendMouse = useCallback(
    (
      eventType: "mousePressed" | "mouseReleased" | "mouseMoved",
      event: ReactMouseEvent<HTMLCanvasElement>,
    ) => {
      const client = clientRef.current;
      if (!client) return;
      const point = mapPointerToPage(
        event.clientX,
        event.clientY,
        event.currentTarget.getBoundingClientRect(),
        client.getFrameMetadata(),
      );
      if (!point) return;
      client.sendInput(mouseInputMessage(eventType, event.nativeEvent, point));
    },
    [],
  );

  const onCanvasMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLCanvasElement>) => {
      event.currentTarget.focus();
      pressedButtonRef.current = event.nativeEvent.button;
      sendMouse("mousePressed", event);
    },
    [sendMouse],
  );

  const onCanvasMouseUp = useCallback(
    (event: ReactMouseEvent<HTMLCanvasElement>) => {
      pressedButtonRef.current = null;
      sendMouse("mouseReleased", event);
    },
    [sendMouse],
  );

  const onCanvasMouseMove = useCallback(
    (event: ReactMouseEvent<HTMLCanvasElement>) => sendMouse("mouseMoved", event),
    [sendMouse],
  );

  // A release outside the canvas never reaches onMouseUp: send the owed
  // release from the leave point so the page cannot stay stuck mid-drag.
  const onCanvasMouseLeave = useCallback((event: ReactMouseEvent<HTMLCanvasElement>) => {
    const button = pressedButtonRef.current;
    if (button === null) return;
    pressedButtonRef.current = null;
    const client = clientRef.current;
    if (!client) return;
    const point = mapPointerToPage(
      event.clientX,
      event.clientY,
      event.currentTarget.getBoundingClientRect(),
      client.getFrameMetadata(),
    );
    if (!point) return;
    client.sendInput(
      mouseInputMessage(
        "mouseReleased",
        {
          button,
          buttons: 0,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
        },
        point,
      ),
    );
  }, []);

  const onCanvasKeyDown = useCallback((event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    const client = clientRef.current;
    if (!client || event.nativeEvent.isComposing) return;
    const sent = keyboardMessagesFor(event.nativeEvent).some((message) =>
      client.sendInput(message),
    );
    if (sent) event.preventDefault();
  }, []);

  const onCanvasKeyUp = useCallback((event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    const client = clientRef.current;
    if (!client) return;
    const sent = keyboardMessagesFor(event.nativeEvent).some((message) =>
      client.sendInput(message),
    );
    if (sent) event.preventDefault();
  }, []);

  const onCanvasCompositionEnd = useCallback((event: ReactCompositionEvent<HTMLCanvasElement>) => {
    const client = clientRef.current;
    if (!client || !event.data) return;
    client.sendInput(charInputMessage(event.data));
  }, []);

  return {
    ...snapshot,
    maxReconnectAttempts: RELAY_RECONNECT_DELAYS_MS.length,
    diagnostics,
    diagnosticsLoading,
    retry,
    refreshDiagnostics,
    sendPageShortcut,
    sendPageText,
    onCanvasMouseDown,
    onCanvasMouseUp,
    onCanvasMouseMove,
    onCanvasMouseLeave,
    onCanvasKeyDown,
    onCanvasKeyUp,
    onCanvasCompositionEnd,
  };
}
