/**
 * The renderer-facing WebSocket relay in front of the Agent Browser stream.
 *
 * The renderer never talks to Agent Browser directly. It opens ONE WebSocket on
 * TBAi's own listener (`/api/browser/ws?scopeKey=<project:...|conversation:...>`)
 * and this module proxies it to the scope's private loopback stream:
 *
 *   renderer <-> TBAi listener (Bun.serve websocket) <-> RelayConnection <-> agent-browser stream
 *
 * The upstream port is resolved server-side from the managed session and is
 * NEVER written to a downstream message, the upgrade data, or a log line. The
 * upstream client is a server-side `WebSocket`, which sends no Origin header -
 * that is why the stream daemon accepts it (it enforces same-authority Origin
 * for browser callers only).
 *
 * ## Upgrade contract
 *
 * Order is the security: Origin first, then the scope, then the upgrade.
 *
 * 1. **Origin** - a strict, non-empty `Origin` header validated with the HTTP
 *    CORS policy's own served-port set (`isAllowedCorsOrigin`, `src/config/cors.ts`).
 *    There is no second origin list. The set is `servedPagePorts()` from
 *    `server-listener.ts`: the live port plus the port it replaced while the
 *    bounded restart window is open, so a browser-mode port change does not
 *    turn reconnects into a 403 loop. A missing Origin is rejected - unlike
 *    the P0 spike, there is no token-authenticated no-Origin path.
 * 2. **Scope** - `scopeKey` is parsed back into a `WorkspaceRef` and validated
 *    by the one shared schema (`workspaceRefSchema`), then resolved read-only
 *    through `scopeResolver.ts`. Unknown, unavailable or cross-kind scopes are
 *    rejected with 403; a resolver/database FAULT is answered 503
 *    `scope_resolution_failed` instead, because a failure is not an
 *    authorization answer.
 * 3. **Upgrade** - only then `server.upgrade(req, { data })`. The data carries
 *    the validated ref and its stable key, nothing else.
 *
 * ## Generation scoping
 *
 * Each relay connection owns a monotonic generation. It is announced to the
 * pane at connect (`relay_generation`) and announced again whenever it changes:
 * navigation (a changed upstream `url`), a tab switch (a changed active
 * `targetId` in `tabs`) or an upstream reconnect. Client actions (everything
 * except `ack`) must carry the current generation or they are muted; messages
 * from a replaced upstream socket are dropped by epoch. Acks are deliberately
 * exempt: they only release ack pacing, and muting an ack for a frame the user
 * already saw would stall the stream with nothing to un-stall it.
 *
 * ## Input arbitration
 *
 * Human input and agent commands act on the same page. Active human
 * interaction - a mouse press, release or wheel, or a key event - first hands
 * the scope back to the human (`BrowserTabService.yieldToHumanInput`, which
 * aborts the scope's running and queued agent actions) and is then forwarded
 * upstream. A passive pointer move aborts nothing: moving over the canvas
 * while watching an agent work must not cancel it. Acks are never held back by
 * arbitration; they only release stream pacing.
 *
 * ## Bun WebSocket semantics this module depends on
 *
 * `websocket.message` handlers run CONCURRENTLY. Inbound messages are therefore
 * appended to a per-socket promise chain and processed one at a time
 * (`RelayConnection.onClientMessage`). Every downstream `ws.send()` status is
 * checked: `-1` is backpressure, `0` is dropped (also the status of an empty
 * payload, which is never sent). Consecutive failures close the socket with
 * 1013 so a stuck client reconnects instead of silently missing frames.
 *
 * ## Manual probe (not automated)
 *
 * A 4+ minute idle probe is too slow for the suite. To run it by hand: connect
 * a downstream socket, leave it idle for 5 minutes, then confirm the socket is
 * still open and a new frame arrives after the browser repaints. `sendPings`
 * keeps it alive: Bun pings before the 120 s websocket idle timeout and the
 * browser answers, which resets the timer. The HTTP idle timeout (240 s) is
 * separate and does not apply to websocket traffic.
 */
import { z } from "zod";
import { isAllowedCorsOrigin } from "../../config/cors";
import { logger, normalizeError } from "../../lib/logger";
import { workspaceRefSchema } from "../../lib/validation";
import type { WorkspaceRef } from "../../shared/workspaceRef";
import {
  resolveWorkspaceRoot,
  WorkbenchScopeError,
  workspaceRefKey,
} from "../workbench/scopeResolver";
import { browserSessionManager } from "./sessionManager";
import { browserTabService, type BrowserTabOwner } from "./tabs";

// ---------------------------------------------------------------------------
// Policy constants
// ---------------------------------------------------------------------------

/** The one downstream path the listener upgrades instead of delegating. */
export const BROWSER_RELAY_PATH = "/api/browser/ws";

/**
 * WebSocket idle timeout (seconds), separate from the HTTP listener's 240.
 * `sendPings` keeps a healthy idle socket alive; a dead peer is still reaped.
 */
export const RELAY_WS_IDLE_TIMEOUT_S = 120;

/** Largest downstream message: client control/ack JSON, never page data. */
export const RELAY_MAX_PAYLOAD_LENGTH = 64 * 1024;

/** Downstream buffered-bytes ceiling before `send()` drops/backpressures. */
export const RELAY_BACKPRESSURE_LIMIT = 2 * 1024 * 1024;

/** Frame rate requested from the upstream stream (ack-paced). */
export const BROWSER_STREAM_MAX_FPS = 10;

/** Dropped/backpressured sends in a row before the downstream is closed. */
export const RELAY_MAX_CONSECUTIVE_SEND_FAILURES = 8;

/** Upstream reconnect attempts after an unexpected stream close. */
export const RELAY_MAX_UPSTREAM_RECONNECTS = 3;

/** Backoff per reconnect attempt; the last value repeats. */
export const RELAY_RECONNECT_DELAYS_MS = [250, 1_000, 2_500] as const;

const CLOSE_GOING_AWAY = 1001;
const CLOSE_INTERNAL_ERROR = 1011;
const CLOSE_TRY_AGAIN_LATER = 1013;
const SOCKET_OPEN = 1;

/** The upstream stream's own CLI commands (typed, never free-form). */
export const BROWSER_STREAM_STATUS_ARGS: readonly string[] = ["stream", "status", "--json"];
export const BROWSER_STREAM_ENABLE_ARGS: readonly string[] = ["stream", "enable"];

// ---------------------------------------------------------------------------
// Wire types (TBAi-owned control messages, and client actions)
// ---------------------------------------------------------------------------

/** States a pane can render; `streaming` means upstream is open. */
export type RelayStatusState =
  | "connecting"
  | "streaming"
  | "upstream_closed"
  | "stream_unavailable";

/** Stable error codes for a refused client message (never free-form text). */
export type RelayErrorCode = "invalid_message" | "upstream_unavailable";

/** Announced at connect and after every generation bump. */
export interface RelayGenerationMessage {
  type: "relay_generation";
  generation: number;
}

/** Lifecycle state of the upstream half of this relay connection. */
export interface RelayStatusMessage {
  type: "relay_status";
  state: RelayStatusState;
  generation: number;
}

/** A refused client message; carries no page content. */
export interface RelayErrorMessage {
  type: "relay_error";
  code: RelayErrorCode;
  generation: number;
}

export type RelayControlMessage = RelayGenerationMessage | RelayStatusMessage | RelayErrorMessage;

/**
 * One client message. `type` is the upstream protocol's own type (`ack`,
 * `input_mouse`, `input_keyboard`, ...) and is not enumerated here - the relay
 * forwards typed payloads and must not need an edit per new input kind.
 * `generation` is required for every action (acks excepted, see the header).
 */
const relayClientMessageSchema = z.looseObject({
  type: z.string().min(1).max(64),
  generation: z.number().int().nonnegative().optional(),
});

export type RelayClientMessage = z.infer<typeof relayClientMessageSchema>;

/** What reaches the upstream: the client message without relay metadata. */
export type RelayClientAction = { type: string; [key: string]: unknown };

const ACK_TYPE = "ack";

// ---------------------------------------------------------------------------
// Socket contracts (Bun's ServerWebSocket satisfies downstream; the native
// WebSocket client satisfies upstream)
// ---------------------------------------------------------------------------

/** Downstream socket: `send()` reports bytes sent, `-1` backpressure, `0` dropped. */
export interface RelayDownstream {
  readonly readyState: number;
  send(data: string): number;
  close(code?: number, reason?: string): void;
}

/** Upstream socket: the browser WebSocket client (`send()` returns void). */
export interface RelayUpstream {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/** Events the relay needs from the upstream socket. */
export interface RelayUpstreamHandlers {
  onOpen(): void;
  onMessage(data: string | Uint8Array): void;
  onClose(code: number, reason: string): void;
  onError?(): void;
}

/** Opens the upstream stream; injectable so unit tests never launch a browser. */
export type RelayUpstreamConnector = (
  url: string,
  handlers: RelayUpstreamHandlers,
) => RelayUpstream;

/** Forwards one validated client action; awaited inside the inbound chain. */
export type RelayActionDispatcher = (
  action: RelayClientAction,
  upstream: RelayUpstream,
) => void | Promise<void>;

/** Schedules a reconnect; returns its cancel function. */
export type RelayScheduler = (delayMs: number, run: () => void) => () => void;

// ---------------------------------------------------------------------------
// Origin policy
// ---------------------------------------------------------------------------

/**
 * Whether a WebSocket upgrade may proceed: a strict, non-empty Origin that the
 * HTTP CORS policy already accepts for one of TBAi's served page ports.
 *
 * @param origin - The request's `Origin` header value, or `null` when absent.
 * @param servedPorts - Live port plus the replaced port while its window is open.
 */
export function isAllowedRelayOrigin(
  origin: string | null,
  servedPorts: readonly number[],
): boolean {
  if (origin === null || origin.trim() === "") return false;
  return isAllowedCorsOrigin(origin, servedPorts);
}

// ---------------------------------------------------------------------------
// Upstream URL and production transport
// ---------------------------------------------------------------------------

/** The private upstream stream URL for one resolved port. */
export function browserStreamUrl(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("invalid_browser_stream_port");
  }
  return `ws://127.0.0.1:${port}/?pacing=ack&maxFps=${BROWSER_STREAM_MAX_FPS}`;
}

/** Decode a WebSocket payload to text; the stream protocol is JSON text. */
function decodeUpstreamPayload(data: unknown): string | null {
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) return new TextDecoder().decode(data);
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(data));
  return null;
}

/**
 * Production upstream connector: a server-side WebSocket client. No Origin
 * header is sent (Bun's client sends none by default), which the stream
 * daemon accepts; a browser caller would be Origin-checked by the daemon.
 */
export const connectBrowserStream: RelayUpstreamConnector = (url, handlers) => {
  const socket = new WebSocket(url);
  socket.onopen = () => handlers.onOpen();
  socket.onmessage = (event) => {
    const text = decodeUpstreamPayload(event.data);
    if (text !== null) handlers.onMessage(text);
  };
  socket.onclose = (event) => handlers.onClose(event.code, event.reason);
  socket.onerror = () => handlers.onError?.();
  return {
    get readyState() {
      return socket.readyState;
    },
    send: (data) => socket.send(data),
    close: (code, reason) => socket.close(code, reason),
  };
};

// ---------------------------------------------------------------------------
// Stream port resolution (server-side only; the port never leaves this module)
// ---------------------------------------------------------------------------

/** `stream status --json` envelope; unknown fields are ignored. */
const streamStatusSchema = z.object({
  success: z.boolean(),
  data: z
    .object({
      enabled: z.boolean().optional(),
      port: z.number().int().positive().max(65535).optional(),
    })
    .nullish(),
});

/** The stream could not be located or started for this scope. */
export class BrowserRelayError extends Error {
  constructor(
    readonly code: "stream_unavailable",
    message: string,
  ) {
    super(message);
    this.name = "BrowserRelayError";
  }
}

/** Read the current stream status for a managed session, or null when unreadable. */
async function readStreamStatus(
  ref: WorkspaceRef,
): Promise<{ enabled?: boolean; port?: number } | null> {
  const result = await browserSessionManager.runCommand(ref, [...BROWSER_STREAM_STATUS_ARGS]);
  if (result.exitCode !== 0) return null;
  try {
    const parsed = streamStatusSchema.parse(JSON.parse(result.stdout));
    return parsed.success ? (parsed.data ?? {}) : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the scope's private stream port, starting the stream when the daemon
 * has not enabled it yet (0.45.1 auto-starts it on first page open; the
 * `stream enable` fallback covers a daemon that did not).
 *
 * Throws {@link BrowserRelayError} when no port can be obtained; the caller
 * reports a typed `stream_unavailable` state and closes - it never guesses a
 * port and never falls back to another scope's stream.
 */
export async function resolveBrowserStreamPort(ref: WorkspaceRef): Promise<number> {
  const status = await readStreamStatus(ref);
  if (status?.enabled && status.port) return status.port;

  const enable = await browserSessionManager.runCommand(ref, [...BROWSER_STREAM_ENABLE_ARGS]);
  if (enable.exitCode !== 0) {
    throw new BrowserRelayError("stream_unavailable", "browser stream could not be enabled");
  }
  const after = await readStreamStatus(ref);
  if (!after?.port) {
    throw new BrowserRelayError("stream_unavailable", "browser stream reported no port");
  }
  return after.port;
}

// ---------------------------------------------------------------------------
// RelayConnection - one downstream socket's state machine
// ---------------------------------------------------------------------------

export interface RelayConnectionOptions {
  downstream: RelayDownstream;
  /** The already-validated scope this socket is pinned to. */
  ref: WorkspaceRef;
  resolveStreamPort: (ref: WorkspaceRef) => Promise<number>;
  connectUpstream: RelayUpstreamConnector;
  /** Bumped for forwarded human input (browser LRU/idle policy). */
  onActivity?: (ref: WorkspaceRef) => void;
  /**
   * Action forwarder for everything the relay proxies upstream (input, acks).
   * The listener wiring passes {@link forwardRelayAction}, which hands the
   * scope back to the human on ACTIVE input before forwarding; unit tests
   * inject their own. Passive pointer moves and acks are forwarded untouched.
   */
  dispatchAction?: RelayActionDispatcher;
  /**
   * Recorded tab ownership for live `tabs` messages (the UI's agent badge).
   * Defaults to the shared tab service; injectable so unit tests stay
   * browser-free.
   */
  ownerOfTab?: (ref: WorkspaceRef, targetId: string) => BrowserTabOwner;
  /** Reconnect scheduler; injectable for deterministic tests. */
  schedule?: RelayScheduler;
}

function defaultSchedule(delayMs: number, run: () => void): () => void {
  const timer = setTimeout(run, delayMs);
  return () => clearTimeout(timer);
}

function defaultDispatchAction(action: RelayClientAction, upstream: RelayUpstream): void {
  upstream.send(JSON.stringify(action));
}

/**
 * Whether a client action is ACTIVE human interaction: a mouse press, release
 * or wheel, or a keyboard event. A passive pointer move is not - hovering the
 * canvas while an agent works must not cancel the agent.
 */
export function isActiveHumanInteraction(action: RelayClientAction): boolean {
  if (action.type === "input_mouse") return action.eventType !== "mouseMoved";
  return action.type === "input_keyboard";
}

/**
 * The relay's production action forwarder: ACTIVE human interaction first
 * hands the scope back to the human - aborting its running and queued agent
 * actions - and every action is then forwarded upstream unchanged.
 *
 * `yieldToHumanInput` is injectable so a focused test can prove the abort
 * ordering without reaching the process-wide tab service.
 */
export function forwardRelayAction(
  ref: WorkspaceRef,
  action: RelayClientAction,
  upstream: RelayUpstream,
  yieldToHumanInput: (ref: WorkspaceRef) => void = (scope) =>
    browserTabService.yieldToHumanInput(scope),
): void {
  if (isActiveHumanInteraction(action)) yieldToHumanInput(ref);
  upstream.send(JSON.stringify(action));
}

/** JSON object or null; upstream messages are JSON text but never trusted as such. */
function parseObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * One downstream WebSocket's relay: upstream lifecycle, generation scoping,
 * inbound serialization and checked downstream sends.
 *
 * Constructed by the listener's `open` handler; unit tests construct it with
 * fake sockets. It owns no browser state - the daemon belongs to
 * `BrowserSessionManager`.
 */
export class RelayConnection {
  private readonly downstream: RelayDownstream;
  private readonly ref: WorkspaceRef;
  private readonly resolveStreamPort: (ref: WorkspaceRef) => Promise<number>;
  private readonly connectUpstream: RelayUpstreamConnector;
  private readonly onActivity: (ref: WorkspaceRef) => void;
  private readonly dispatchAction: RelayActionDispatcher;
  private readonly ownerOfTab: (ref: WorkspaceRef, targetId: string) => BrowserTabOwner;
  private readonly schedule: RelayScheduler;

  private generationValue = 1;
  private upstream: RelayUpstream | null = null;
  /** Identity of the current upstream socket; stale handles are dropped by it. */
  private upstreamEpoch = 0;
  private inboundChain: Promise<void> = Promise.resolve();
  private closed = false;
  private reconnectAttempts = 0;
  private cancelReconnect: (() => void) | null = null;
  private consecutiveSendFailures = 0;
  private droppedDownstream = 0;
  private staleActions = 0;
  private staleUpstreamMessages = 0;
  private unparsedUpstreamMessages = 0;
  private lastUrl: string | null = null;
  private lastActiveTargetId: string | null = null;

  constructor(options: RelayConnectionOptions) {
    this.downstream = options.downstream;
    this.ref = options.ref;
    this.resolveStreamPort = options.resolveStreamPort;
    this.connectUpstream = options.connectUpstream;
    this.onActivity = options.onActivity ?? (() => {});
    this.dispatchAction = options.dispatchAction ?? defaultDispatchAction;
    this.ownerOfTab =
      options.ownerOfTab ?? ((ref, targetId) => browserTabService.ownerOf(ref, targetId));
    this.schedule = options.schedule ?? defaultSchedule;
  }

  /** The current client-facing generation (announced downstream on change). */
  get generation(): number {
    return this.generationValue;
  }

  /** Announce the generation and connect upstream. Runs from `open`. */
  async start(): Promise<void> {
    this.sendControl({ type: "relay_generation", generation: this.generationValue });
    await this.connect();
  }

  /**
   * Append one inbound message to the per-socket chain. Bun runs async
   * `message` handlers concurrently, so this is the ONLY serialization point:
   * actions are processed strictly in arrival order, one at a time.
   */
  onClientMessage(message: string | Uint8Array): void {
    if (this.closed) return;
    const raw = typeof message === "string" ? message : new TextDecoder().decode(message);
    this.inboundChain = this.inboundChain
      .then(() => this.processClientMessage(raw))
      .catch((error: unknown) => {
        logger.warn("browser", "browser.relay_message_failed", {
          scopeKey: workspaceRefKey(this.ref),
          ...normalizeError(error),
        });
      });
  }

  /** Resolves when every inbound message received so far has been processed. */
  whenInboundSettled(): Promise<void> {
    return this.inboundChain;
  }

  /**
   * Downstream is gone (client closed, or the listener is restarting and Bun
   * closes websockets with 1001). Closes the upstream and cancels reconnects;
   * a 1001 is a clean going-away, not an error.
   */
  onDownstreamClose(code: number): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelReconnect?.();
    this.cancelReconnect = null;
    this.closeUpstream();
    logger.debug("browser", "browser.relay_closed", {
      scopeKey: workspaceRefKey(this.ref),
      code,
      droppedDownstream: this.droppedDownstream,
      staleActions: this.staleActions,
      staleUpstreamMessages: this.staleUpstreamMessages,
      unparsedUpstreamMessages: this.unparsedUpstreamMessages,
    });
  }

  // -- upstream lifecycle ---------------------------------------------------

  private async connect(): Promise<void> {
    // Never rejects: a failed attempt (invalid port, connector throw) ends the
    // downstream socket instead of becoming an unhandled rejection from the
    // reconnect timer.
    try {
      await this.openUpstream();
    } catch (error) {
      logger.warn("browser", "browser.relay_upstream_failed", {
        scopeKey: workspaceRefKey(this.ref),
        ...normalizeError(error),
      });
      this.closeDownstream(CLOSE_INTERNAL_ERROR, "upstream connect failed");
    }
  }

  private async openUpstream(): Promise<void> {
    if (this.closed) return;
    const epoch = ++this.upstreamEpoch;
    this.sendControl({
      type: "relay_status",
      state: "connecting",
      generation: this.generationValue,
    });

    let port: number;
    try {
      port = await this.resolveStreamPort(this.ref);
    } catch (error) {
      logger.warn("browser", "browser.relay_stream_unavailable", {
        scopeKey: workspaceRefKey(this.ref),
        ...normalizeError(error),
      });
      this.sendControl({
        type: "relay_status",
        state: "stream_unavailable",
        generation: this.generationValue,
      });
      this.closeDownstream(CLOSE_INTERNAL_ERROR, "stream unavailable");
      return;
    }
    if (this.closed || epoch !== this.upstreamEpoch) return;

    this.upstream = this.connectUpstream(browserStreamUrl(port), {
      onOpen: () => this.onUpstreamOpen(epoch),
      onMessage: (data) => this.onUpstreamMessage(epoch, data),
      onClose: (code) => this.onUpstreamClosed(epoch, code),
    });
  }

  private onUpstreamOpen(epoch: number): void {
    if (this.closed || epoch !== this.upstreamEpoch) return;
    this.reconnectAttempts = 0;
    this.sendControl({
      type: "relay_status",
      state: "streaming",
      generation: this.generationValue,
    });
  }

  private onUpstreamMessage(epoch: number, data: string | Uint8Array): void {
    if (this.closed || epoch !== this.upstreamEpoch) {
      this.staleUpstreamMessages += 1;
      return;
    }
    const raw = typeof data === "string" ? data : new TextDecoder().decode(data);
    const parsed = parseObject(raw);
    if (!parsed) {
      // The stream protocol is JSON text. A non-JSON frame is never forwarded
      // raw: it could not be generation-stamped, and the pane only accepts
      // typed messages. Drop it and keep the socket (one bad frame is not a
      // dead upstream).
      this.unparsedUpstreamMessages += 1;
      logger.debug("browser", "browser.relay_upstream_unparsed", {
        scopeKey: workspaceRefKey(this.ref),
        bytes: raw.length,
      });
      return;
    }
    this.observeUpstream(parsed);
    this.sendMessage(
      JSON.stringify({ ...this.withTabOwners(parsed), generation: this.generationValue }),
    );
  }

  /**
   * Attach recorded ownership to a live `tabs` message. Ownership is metadata
   * the tab service holds (an agent tool open marks `agent`, a UI open
   * `user`), and the relay is the UI's live source, so the daemon's owner-less
   * list is never forwarded as-is. Every other message type is unchanged.
   */
  private withTabOwners(message: Record<string, unknown>): Record<string, unknown> {
    if (message.type !== "tabs" || !Array.isArray(message.tabs)) return message;
    const tabs = message.tabs.map((tab) => {
      if (!tab || typeof tab !== "object" || Array.isArray(tab)) return tab;
      const entry = tab as Record<string, unknown>;
      if (typeof entry.targetId !== "string" || entry.targetId === "") return entry;
      return { ...entry, owner: this.ownerOfTab(this.ref, entry.targetId) };
    });
    return { ...message, tabs };
  }

  /**
   * Page identity can change under an open upstream: a navigation or a tab
   * switch bumps the generation, so an action aimed at the previous page is
   * muted instead of attaching to the new one. The first value is a baseline,
   * not a change.
   */
  private observeUpstream(message: Record<string, unknown>): void {
    if (message.type === "url" && typeof message.url === "string") {
      if (this.lastUrl !== null && message.url !== this.lastUrl) {
        this.bumpGeneration("navigation");
      }
      this.lastUrl = message.url;
    }
    if (message.type === "tabs" && Array.isArray(message.tabs)) {
      const active = message.tabs.find(
        (tab): tab is Record<string, unknown> =>
          !!tab && typeof tab === "object" && (tab as Record<string, unknown>).active === true,
      );
      const targetId = typeof active?.targetId === "string" ? active.targetId : null;
      if (targetId) {
        if (this.lastActiveTargetId !== null && targetId !== this.lastActiveTargetId) {
          this.bumpGeneration("tab_change");
        }
        this.lastActiveTargetId = targetId;
      }
    }
  }

  private onUpstreamClosed(epoch: number, code: number): void {
    if (epoch !== this.upstreamEpoch) return;
    // Invalidate the handle first: a duplicate close event must not bump the
    // generation or schedule a second reconnect.
    this.upstreamEpoch += 1;
    this.upstream = null;
    if (this.closed) return;
    if (code === CLOSE_GOING_AWAY) {
      // Daemon going away (shutdown / session close): reconnecting would only
      // hammer a stream that is intentionally gone.
      this.sendControl({
        type: "relay_status",
        state: "upstream_closed",
        generation: this.generationValue,
      });
      this.closeDownstream(CLOSE_GOING_AWAY, "upstream going away");
      return;
    }
    this.bumpGeneration("upstream_closed");
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectAttempts >= RELAY_MAX_UPSTREAM_RECONNECTS) {
      this.closeDownstream(CLOSE_INTERNAL_ERROR, "upstream lost");
      return;
    }
    const delay =
      RELAY_RECONNECT_DELAYS_MS[
        Math.min(this.reconnectAttempts, RELAY_RECONNECT_DELAYS_MS.length - 1)
      ];
    this.reconnectAttempts += 1;
    this.cancelReconnect = this.schedule(delay, () => {
      this.cancelReconnect = null;
      void this.connect();
    });
  }

  private closeUpstream(): void {
    const upstream = this.upstream;
    this.upstream = null;
    if (!upstream) return;
    try {
      upstream.close(1000, "relay closed");
    } catch {
      // Already closed; nothing to do.
    }
  }

  // -- inbound --------------------------------------------------------------

  private async processClientMessage(raw: string): Promise<void> {
    if (this.closed) return;

    let message: RelayClientMessage;
    try {
      message = relayClientMessageSchema.parse(JSON.parse(raw));
    } catch {
      this.sendControl({
        type: "relay_error",
        code: "invalid_message",
        generation: this.generationValue,
      });
      return;
    }

    const isAck = message.type === ACK_TYPE;
    if (!isAck && message.generation !== this.generationValue) {
      // Muted, not answered: the pane already got the newer relay_generation.
      this.staleActions += 1;
      logger.debug("browser", "browser.relay_stale_action", {
        scopeKey: workspaceRefKey(this.ref),
        actionType: message.type,
        generation: this.generationValue,
      });
      return;
    }

    const upstream = this.upstream;
    if (!upstream || upstream.readyState !== SOCKET_OPEN) {
      this.sendControl({
        type: "relay_error",
        code: "upstream_unavailable",
        generation: this.generationValue,
      });
      return;
    }

    const { generation: _generation, ...action } = message;
    if (!isAck) this.onActivity(this.ref);
    await this.dispatchAction(action, upstream);
  }

  // -- downstream sends (every status checked) ------------------------------

  private bumpGeneration(reason: string): void {
    this.generationValue += 1;
    logger.debug("browser", "browser.relay_generation_bumped", {
      scopeKey: workspaceRefKey(this.ref),
      generation: this.generationValue,
      reason,
    });
    this.sendControl({
      type: "relay_generation",
      generation: this.generationValue,
    });
  }

  /** A control message must arrive; a failed send ends the socket. */
  private sendControl(message: RelayControlMessage): void {
    if (this.closed) return;
    const status = this.downstream.send(JSON.stringify(message));
    if (status <= 0) {
      this.closeDownstream(CLOSE_TRY_AGAIN_LATER, "backpressure");
    }
  }

  /**
   * A proxied message may be dropped under backpressure (frames are
   * latest-first, so the next one supersedes it), but a run of failures means
   * the client is not reading and the socket is closed instead.
   */
  private sendMessage(raw: string): void {
    if (this.closed) return;
    const status = this.downstream.send(raw);
    if (status > 0) {
      this.consecutiveSendFailures = 0;
      return;
    }
    this.consecutiveSendFailures += 1;
    this.droppedDownstream += 1;
    if (this.consecutiveSendFailures >= RELAY_MAX_CONSECUTIVE_SEND_FAILURES) {
      logger.warn("browser", "browser.relay_backpressure", {
        scopeKey: workspaceRefKey(this.ref),
        dropped: this.droppedDownstream,
      });
      this.closeDownstream(CLOSE_TRY_AGAIN_LATER, "backpressure");
    }
  }

  private closeDownstream(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelReconnect?.();
    this.cancelReconnect = null;
    this.closeUpstream();
    try {
      this.downstream.close(code, reason);
    } catch {
      // Already closed by the peer.
    }
    logger.debug("browser", "browser.relay_closed", {
      scopeKey: workspaceRefKey(this.ref),
      code,
      reason,
      droppedDownstream: this.droppedDownstream,
      staleActions: this.staleActions,
      staleUpstreamMessages: this.staleUpstreamMessages,
      unparsedUpstreamMessages: this.unparsedUpstreamMessages,
    });
  }
}

// ---------------------------------------------------------------------------
// Listener wiring: upgrade handler + websocket handlers
// ---------------------------------------------------------------------------

/** What the listener stores on an upgraded socket. Carries identity only. */
export interface RelaySocketData {
  ref: WorkspaceRef;
  scopeKey: string;
  connection: RelayConnection | null;
}

/** The slice of `Bun.Server` the upgrade needs (structurally satisfied). */
export interface RelayUpgradeServer {
  upgrade(request: Request, options: { data: RelaySocketData }): boolean;
}

export interface RelayUpgradeOptions {
  /** Ports TBAi serves pages on: live, plus replaced while its window is open. */
  servedPorts: readonly number[];
  /** Read-only scope resolver; overridable for focused tests. */
  resolveScope?: (ref: WorkspaceRef) => Promise<unknown>;
}

/** Whether a request path belongs to the relay (the listener's upgrade branch). */
export function isBrowserRelayPath(pathname: string): boolean {
  return pathname === BROWSER_RELAY_PATH;
}

/**
 * Parse `?scopeKey=project:<id>` / `?scopeKey=conversation:<id>` back into the
 * canonical ref and validate it with the one shared schema. Throws on anything
 * else (missing, empty id, unknown kind, duplicate shape).
 */
function parseRelayScopeKey(raw: string | null): WorkspaceRef {
  if (raw === null) throw new Error("missing scopeKey");
  const separator = raw.indexOf(":");
  if (separator <= 0 || separator === raw.length - 1) throw new Error("invalid scopeKey");
  const kind = raw.slice(0, separator);
  const id = raw.slice(separator + 1);
  const candidate =
    kind === "project"
      ? { kind, folderId: id }
      : kind === "conversation"
        ? { kind, conversationId: id }
        : { kind };
  return workspaceRefSchema.parse(candidate);
}

function rejectUpgrade(status: 400 | 403 | 503, code: string): Response {
  return new Response(code, { status });
}

/**
 * The listener's relay branch, called BEFORE Hono delegation.
 *
 * @returns `undefined` once the upgrade succeeded (Bun owns the socket), or a
 *   400/403/503 response when the caller is refused or resolution faulted.
 */
export async function handleBrowserRelayUpgrade(
  request: Request,
  server: RelayUpgradeServer,
  options: RelayUpgradeOptions,
): Promise<Response | undefined> {
  const origin = request.headers.get("origin");
  if (!isAllowedRelayOrigin(origin, options.servedPorts)) {
    return rejectUpgrade(403, "origin_not_allowed");
  }

  let ref: WorkspaceRef;
  try {
    ref = parseRelayScopeKey(new URL(request.url).searchParams.get("scopeKey"));
  } catch {
    return rejectUpgrade(400, "invalid_scope");
  }

  const resolveScope = options.resolveScope ?? resolveWorkspaceRoot;
  try {
    await resolveScope(ref);
  } catch (error) {
    if (error instanceof WorkbenchScopeError) return rejectUpgrade(403, "scope_not_allowed");
    // A database or resolver fault is not an authorization answer: answer it
    // as a fault (503), never as 403, and never let it throw through fetch.
    logger.warn("browser", "browser.relay_scope_resolution_failed", {
      scopeKey: workspaceRefKey(ref),
      ...normalizeError(error),
    });
    return rejectUpgrade(503, "scope_resolution_failed");
  }

  const upgraded = server.upgrade(request, {
    data: { ref, scopeKey: workspaceRefKey(ref), connection: null },
  });
  return upgraded ? undefined : rejectUpgrade(400, "upgrade_failed");
}

/** The listener's websocket handlers; one RelayConnection per socket. */
export const browserRelayWebSocketHandlers: Bun.WebSocketHandler<RelaySocketData> = {
  open(ws) {
    const ref = ws.data.ref;
    const connection = new RelayConnection({
      downstream: ws,
      ref,
      resolveStreamPort: resolveBrowserStreamPort,
      connectUpstream: connectBrowserStream,
      onActivity: (scope) => {
        browserSessionManager.activity(scope);
      },
      dispatchAction: (action, upstream) => forwardRelayAction(ref, action, upstream),
    });
    ws.data.connection = connection;
    void connection.start();
  },
  message(ws, message) {
    ws.data.connection?.onClientMessage(message);
  },
  close(ws, code) {
    ws.data.connection?.onDownstreamClose(code);
    ws.data.connection = null;
  },
};
