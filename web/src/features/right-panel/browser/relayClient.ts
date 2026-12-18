/**
 * The renderer half of the TBAi browser relay.
 *
 * One client instance owns ONE WebSocket to
 * `/api/browser/ws?scopeKey=<ref>` (resolved through `resolveWsUrl()`), and
 * lives exactly as long as its React surface: unmounting disposes it, which
 * closes the socket cleanly (code 1000) - the backend relay then closes its
 * upstream half, but the browser DAEMON is untouched. A remount creates a new
 * client, reconnects, and the upstream sends `status`/`tabs` once on connect,
 * so nothing polls.
 *
 * ## Generation protocol
 *
 * The relay announces a monotonic `relay_generation` at connect and again after
 * every bump (navigation, tab switch, upstream reconnect). Every outbound input
 * (`input_mouse`, `input_keyboard`, `input_touch`) MUST carry the current
 * generation or the relay mutes it; `{ type: "ack", seq }` is the sole exempt
 * message (it only releases ack pacing). A frame stamped with a superseded
 * generation is never painted - it belongs to a page that is gone - but it IS
 * acked, because a permanently un-acked frame would stall the ack-paced stream
 * with no way to un-stall it.
 *
 * ## Ack pacing
 *
 * The upstream holds at most one frame in flight until it is acked. Incoming
 * frames are coalesced to the latest `seq` and painted in
 * `requestAnimationFrame`; the ack is sent only after the paint resolved.
 *
 * ## Reconnect
 *
 * A close reconnects with bounded backoff, re-resolving the URL each attempt
 * (the backend port can change). The one terminal case: close code 1001 while
 * the relay had reported `upstream_closed` - the daemon went away on purpose,
 * so reconnecting would only hammer a stream that is intentionally gone. The
 * client then shows the closed/idle state until the user asks to reconnect.
 */
import { logger } from "../../../lib/logger";
import { resolveWsUrl } from "../../../lib/platform";
import type { NativeBrowserTab } from "../state/rightPanelStore";
import {
  type BrowserConsoleEntry,
  type BrowserStreamStatus,
  type FrameMessage,
  type FrameMetadata,
  parseConsoleMessage,
  parseFrameMessage,
  parseNativeTabs,
  parseRelayMessage,
  parseRelayStatusState,
  parseStreamStatus,
  type RelayStatusState,
} from "./relayProtocol";

/** The single downstream relay path (mirrors the backend constant). */
const BROWSER_RELAY_PATH = "/api/browser/ws";

/**
 * Backoff before each reconnect attempt; the last value repeats. Bounded by
 * the array length: after the last attempt the client reports `unavailable`
 * and waits for an explicit retry.
 */
export const RELAY_RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000] as const;

/** Outbound message types that are input and therefore generation-stamped. */
export const RELAY_INPUT_MESSAGE_TYPES: readonly string[] = [
  "input_mouse",
  "input_keyboard",
  "input_touch",
];

/** The only outbound type exempt from the generation stamp. */
export const RELAY_ACK_TYPE = "ack";

const SOCKET_OPEN = 1;
const CLOSE_GOING_AWAY = 1001;

/** Visible lifecycle of one relay client. */
export type RelayPhase =
  | "idle"
  | "connecting"
  | "streaming"
  | "reconnecting"
  | "closed"
  | "unavailable";

/** Immutable view of the relay that React renders from. */
export interface RelaySnapshot {
  phase: RelayPhase;
  /** The relay's own upstream state, when it reported one. */
  relayState: RelayStatusState | null;
  /** Current generation, or null before the relay announced one. */
  generation: number | null;
  /** Upstream session status (`status` message). */
  streamStatus: BrowserStreamStatus | null;
  /** Live native tab list (`tabs` message). */
  tabs: NativeBrowserTab[];
  /** URL of the active page (`url` message). */
  pageUrl: string | null;
  /** Bounded recent page console messages; cleared when the generation bumps. */
  consoleEntries: readonly BrowserConsoleEntry[];
  /** Geometry of the latest PAINTED frame; the pointer mapping input. */
  frameMetadata: FrameMetadata | null;
  /** Reconnect attempts used in the current budget. */
  reconnectAttempt: number;
  /** Stable code of the last failure, never free-form server text. */
  lastError: string | null;
}

/** The initial snapshot of a relay that has not connected yet. */
export function idleRelaySnapshot(): RelaySnapshot {
  return {
    phase: "idle",
    relayState: null,
    generation: null,
    streamStatus: null,
    tabs: [],
    pageUrl: null,
    consoleEntries: [],
    frameMetadata: null,
    reconnectAttempt: 0,
    lastError: null,
  };
}

/** How many console entries one client keeps before dropping the oldest. */
export const RELAY_CONSOLE_ENTRY_LIMIT = 100;

/** The slice of a WebSocket the client uses - the browser one satisfies it via an adapter. */
export interface RelaySocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/** Opens one socket; injectable so unit tests never touch a real WebSocket. */
export type RelaySocketFactory = (url: string) => RelaySocket;

/** Schedules a reconnect; returns its cancel function. */
export type RelayScheduler = (delayMs: number, run: () => void) => () => void;

/** Schedules the next paint; injectable so tests control rAF. */
export type RelayPaintScheduler = (run: () => void) => void;

export interface BrowserRelayClientOptions {
  /** Stable scope key (`project:<id>` / `conversation:<id>`). */
  scopeKey: string;
  /** Paint one frame onto the canvas; resolves true when something was drawn. */
  paintFrame: (frame: FrameMessage) => Promise<boolean> | boolean;
  /** Snapshot listener for React state. */
  onSnapshot?: (snapshot: RelaySnapshot) => void;
  /** Live native tab list, for the right-panel store. */
  onTabs?: (tabs: NativeBrowserTab[]) => void;
  /** URL resolver override (defaults to the app's `resolveWsUrl`). */
  resolveUrl?: (path: string) => Promise<string>;
  /** Socket factory override (tests). */
  createSocket?: RelaySocketFactory;
  /** Reconnect scheduler override (tests). */
  scheduleReconnect?: RelayScheduler;
  /** Paint scheduler override (tests). */
  schedulePaint?: RelayPaintScheduler;
}

/** Production socket factory: the browser WebSocket behind the narrow interface. */
function browserRelaySocket(url: string): RelaySocket {
  const socket = new WebSocket(url);
  const relay: RelaySocket = {
    get readyState() {
      return socket.readyState;
    },
    send: (data) => socket.send(data),
    close: (code, reason) => socket.close(code, reason),
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  socket.onopen = (event) => relay.onopen?.(event);
  socket.onmessage = (event) => relay.onmessage?.(event);
  socket.onclose = (event) => relay.onclose?.(event);
  socket.onerror = (event) => relay.onerror?.(event);
  return relay;
}

function defaultScheduleReconnect(delayMs: number, run: () => void): () => void {
  const timer = setTimeout(run, delayMs);
  return () => clearTimeout(timer);
}

function defaultSchedulePaint(run: () => void): void {
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => run());
    return;
  }
  setTimeout(run, 16);
}

/** Relay state -> the phase the surface renders. */
function phaseForRelayState(state: RelayStatusState): RelayPhase {
  switch (state) {
    case "connecting":
      return "connecting";
    case "streaming":
      return "streaming";
    case "upstream_closed":
      return "closed";
    case "stream_unavailable":
      return "unavailable";
  }
}

/**
 * One relay connection's state machine. Framework-free on purpose: the React
 * hook only wires it to a canvas and the store.
 */
export class BrowserRelayClient {
  private readonly scopeKey: string;
  private readonly paintFrame: (frame: FrameMessage) => Promise<boolean> | boolean;
  private readonly onSnapshot: ((snapshot: RelaySnapshot) => void) | undefined;
  private readonly onTabs: ((tabs: NativeBrowserTab[]) => void) | undefined;
  private readonly resolveUrl: (path: string) => Promise<string>;
  private readonly createSocket: RelaySocketFactory;
  private readonly scheduleReconnect: RelayScheduler;
  private readonly schedulePaint: RelayPaintScheduler;

  private socket: RelaySocket | null = null;
  private disposed = false;
  private started = false;
  /** Identity of the latest URL-resolution attempt; stale answers are dropped. */
  private urlAttempt = 0;
  private reconnectAttempts = 0;
  private cancelReconnect: (() => void) | null = null;
  private pendingFrame: FrameMessage | null = null;
  private paintScheduled = false;
  private snapshot: RelaySnapshot = idleRelaySnapshot();

  constructor(options: BrowserRelayClientOptions) {
    this.scopeKey = options.scopeKey;
    this.paintFrame = options.paintFrame;
    this.onSnapshot = options.onSnapshot;
    this.onTabs = options.onTabs;
    this.resolveUrl = options.resolveUrl ?? resolveWsUrl;
    this.createSocket = options.createSocket ?? browserRelaySocket;
    this.scheduleReconnect = options.scheduleReconnect ?? defaultScheduleReconnect;
    this.schedulePaint = options.schedulePaint ?? defaultSchedulePaint;
  }

  /** Current immutable snapshot (also pushed to `onSnapshot` on change). */
  getSnapshot(): RelaySnapshot {
    return this.snapshot;
  }

  /** Geometry of the latest painted frame, or null before the first paint. */
  getFrameMetadata(): FrameMetadata | null {
    return this.snapshot.frameMetadata;
  }

  /** Connect. Idempotent. */
  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.connect();
  }

  /**
   * Permanent teardown for unmount: cancels reconnects, drops pending frames
   * and closes the socket with a normal closure. The daemon is not addressed.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.urlAttempt += 1;
    this.cancelReconnect?.();
    this.cancelReconnect = null;
    this.pendingFrame = null;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      try {
        socket.close(1000, "panel_hidden");
      } catch {
        // Already closed by the peer.
      }
    }
    this.snapshot = { ...this.snapshot, phase: "idle" };
  }

  /** User asked to try again after `closed`/`unavailable`: fresh budget. */
  retry(): void {
    if (this.disposed || this.socket) return;
    this.cancelReconnect?.();
    this.cancelReconnect = null;
    this.reconnectAttempts = 0;
    this.connect();
  }

  /**
   * Send one generation-stamped input message. Refused (false) when the relay
   * has not announced a generation yet or the socket is not open - the relay
   * would mute it anyway, so sending would only be noise.
   */
  sendInput<T extends { type: string }>(message: T): boolean {
    if (!RELAY_INPUT_MESSAGE_TYPES.includes(message.type)) return false;
    const generation = this.snapshot.generation;
    if (generation === null) return false;
    const socket = this.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN) return false;
    try {
      socket.send(JSON.stringify({ ...message, generation }));
      return true;
    } catch {
      return false;
    }
  }

  // -- connection ----------------------------------------------------------

  private connect(): void {
    if (this.disposed) return;
    const attempt = ++this.urlAttempt;
    this.setSnapshot({
      phase: this.reconnectAttempts > 0 ? "reconnecting" : "connecting",
      reconnectAttempt: this.reconnectAttempts,
    });
    const path = `${BROWSER_RELAY_PATH}?scopeKey=${encodeURIComponent(this.scopeKey)}`;
    void this.resolveUrl(path)
      .then((url) => {
        if (this.disposed || attempt !== this.urlAttempt) return;
        this.openSocket(url);
      })
      .catch((error: unknown) => {
        if (this.disposed || attempt !== this.urlAttempt) return;
        this.setSnapshot({ lastError: "relay_url_unresolved" });
        logger.warn("right-panel", "browser_relay_url_unresolved", {
          scopeKey: this.scopeKey,
          error: error instanceof Error ? error.message : String(error),
        });
        this.scheduleReconnectAttempt();
      });
  }

  private openSocket(url: string): void {
    let socket: RelaySocket;
    try {
      socket = this.createSocket(url);
    } catch {
      this.setSnapshot({ lastError: "relay_socket_failed" });
      this.scheduleReconnectAttempt();
      return;
    }
    this.socket = socket;
    // A new socket starts with no relay state and no generation: stamping
    // input with the previous socket's generation would get it muted.
    this.setSnapshot({ relayState: null, generation: null });

    socket.onopen = () => {
      if (socket !== this.socket || this.disposed) return;
      this.reconnectAttempts = 0;
      logger.debug("right-panel", "browser_relay_open", { scopeKey: this.scopeKey });
    };
    socket.onmessage = (event) => {
      if (socket !== this.socket || this.disposed) return;
      if (typeof event.data !== "string") return;
      this.handleMessage(event.data);
    };
    socket.onclose = (event) => {
      if (socket !== this.socket) return;
      this.socket = null;
      if (this.disposed) return;
      this.handleClose(event.code);
    };
    socket.onerror = () => {
      // The browser always follows an error with a close event; record only.
      if (socket !== this.socket || this.disposed) return;
      this.setSnapshot({ lastError: "relay_socket_error" });
    };
  }

  private handleClose(code: number): void {
    if (code === CLOSE_GOING_AWAY && this.snapshot.relayState === "upstream_closed") {
      this.setSnapshot({ phase: "closed" });
      logger.debug("right-panel", "browser_relay_upstream_closed", { scopeKey: this.scopeKey });
      return;
    }
    this.scheduleReconnectAttempt();
  }

  private scheduleReconnectAttempt(): void {
    if (this.disposed || this.cancelReconnect) return;
    const index = this.reconnectAttempts;
    if (index >= RELAY_RECONNECT_DELAYS_MS.length) {
      this.setSnapshot({
        phase: "unavailable",
        lastError: this.snapshot.lastError ?? "relay_unreachable",
      });
      logger.warn("right-panel", "browser_relay_unreachable", {
        scopeKey: this.scopeKey,
        attempts: this.reconnectAttempts,
      });
      return;
    }
    const delay = RELAY_RECONNECT_DELAYS_MS[index]!;
    this.reconnectAttempts += 1;
    this.setSnapshot({ phase: "reconnecting", reconnectAttempt: this.reconnectAttempts });
    this.cancelReconnect = this.scheduleReconnect(delay, () => {
      this.cancelReconnect = null;
      this.connect();
    });
  }

  // -- inbound -------------------------------------------------------------

  private handleMessage(raw: string): void {
    const message = parseRelayMessage(raw);
    if (!message) return;
    switch (message.type) {
      case "relay_generation": {
        if (typeof message.generation !== "number") return;
        // A working relay resets the crash budget.
        this.reconnectAttempts = 0;
        // A new generation is a new page context (navigation, tab switch or
        // upstream reconnect): console entries of the old page must not feed
        // Fix with AI for the new one.
        const generationChanged = this.snapshot.generation !== message.generation;
        this.setSnapshot({
          generation: message.generation,
          reconnectAttempt: 0,
          ...(generationChanged ? { consoleEntries: [] } : {}),
        });
        return;
      }
      case "relay_status": {
        const state = parseRelayStatusState(message.state);
        if (!state) return;
        this.setSnapshot({ relayState: state, phase: phaseForRelayState(state) });
        return;
      }
      case "relay_error": {
        this.setSnapshot({
          lastError: typeof message.code === "string" ? message.code : "relay_error",
        });
        return;
      }
      case "frame": {
        const frame = parseFrameMessage(message);
        if (frame) this.enqueueFrame(frame);
        return;
      }
      case "tabs": {
        const tabs = parseNativeTabs(message.tabs);
        if (!tabs) return;
        this.setSnapshot({ tabs });
        this.onTabs?.(tabs);
        return;
      }
      case "url": {
        if (typeof message.url === "string") this.setSnapshot({ pageUrl: message.url });
        return;
      }
      case "status": {
        const status = parseStreamStatus(message);
        if (status) this.setSnapshot({ streamStatus: status });
        return;
      }
      case "console": {
        const entry = parseConsoleMessage(message, this.snapshot.generation);
        if (!entry) return;
        this.setSnapshot({
          consoleEntries: [...this.snapshot.consoleEntries, entry].slice(
            -RELAY_CONSOLE_ENTRY_LIMIT,
          ),
        });
        return;
      }
      default:
        // `command` and `result` belong to later slices.
        return;
    }
  }

  // -- frame pacing --------------------------------------------------------

  private enqueueFrame(frame: FrameMessage): void {
    // Coalesce: only the newest seq is worth painting before the next paint.
    if (this.pendingFrame === null || frame.seq > this.pendingFrame.seq) {
      this.pendingFrame = frame;
    }
    if (this.paintScheduled) return;
    this.paintScheduled = true;
    this.schedulePaint(() => {
      void this.paintPending();
    });
  }

  private async paintPending(): Promise<void> {
    const frame = this.pendingFrame;
    this.pendingFrame = null;
    if (!frame) {
      this.paintScheduled = false;
      return;
    }
    try {
      const current =
        frame.generation === null ||
        this.snapshot.generation === null ||
        frame.generation === this.snapshot.generation;
      if (current) {
        const painted = await this.paintFrame(frame);
        if (painted) this.setSnapshot({ frameMetadata: frame.metadata });
      }
    } catch (error: unknown) {
      logger.warn("right-panel", "browser_frame_paint_failed", {
        scopeKey: this.scopeKey,
        seq: frame.seq,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      // Ack AFTER the paint settled - the ack releases the next frame. A
      // stale or unpaintable frame is still acked so pacing cannot deadlock.
      this.sendAck(frame.seq);
      this.paintScheduled = false;
      if (this.pendingFrame) {
        this.paintScheduled = true;
        this.schedulePaint(() => {
          void this.paintPending();
        });
      }
    }
  }

  private sendAck(seq: number): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN) return;
    try {
      socket.send(JSON.stringify({ type: RELAY_ACK_TYPE, seq }));
    } catch {
      // A closed socket will reconnect; the frame is superseded anyway.
    }
  }

  // -- snapshot ------------------------------------------------------------

  private setSnapshot(patch: Partial<RelaySnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    if (!this.disposed) this.onSnapshot?.(this.snapshot);
  }
}
