import crypto from "node:crypto";
import { logger, normalizeError } from "../lib/logger";
import {
  browserRelayWebSocketHandlers,
  handleBrowserRelayUpgrade,
  isBrowserRelayPath,
  RELAY_BACKPRESSURE_LIMIT,
  RELAY_MAX_PAYLOAD_LENGTH,
  RELAY_WS_IDLE_TIMEOUT_S,
  type RelaySocketData,
} from "./browser/relay";
import { isPortEnvLocked, persistConfiguredPort } from "./server-port";
import { browserBridgePointer } from "./opencode/browserPluginProvisioning";

export type BunServer = ReturnType<typeof Bun.serve>;
export type FetchHandler = (req: Request) => Response | Promise<Response>;

/**
 * Single-listener ownership for the one application web server.
 *
 * This module deliberately does NOT import the Hono app (`../routes`) or
 * `../server`: route modules import FROM here, so importing them back would
 * close an evaluation cycle (`routes/index` → `routes/server` → `server` →
 * `routes/index`) that leaves `app` in TDZ whenever the routes are loaded
 * without going through the server entry first (e.g. isolated route tests).
 * The fetch handler is injected once at boot via `initListenerFetch`.
 */

// Single application server invariant: exactly one listener at a time.
// `activeServer`/`activePort` are the only ownership record — restart swaps
// them, never duplicates them.
let fetchHandler: FetchHandler | null = null;
let activeServer: BunServer | null = null;
let activePort = 0;
// The port the live listener replaced, or 0 when it has not replaced one.
// The CORS policy needs it: a page still on the old port asks the new origin
// whether it is up, and that request is cross-origin — so the new listener
// has to trust the page it replaced. See `src/config/cors.ts`.
let replacedPort = 0;
// When the live listener replaced the port above, so the trust can be given
// an end. 0 when it has replaced none.
let replacedAt = 0;

/**
 * How long the live listener keeps trusting the origin it replaced.
 *
 * The window exists for ONE thing: the browser-mode restart probe. The page
 * is still on the OLD origin when the new listener comes up, and it polls the
 * new origin for readiness (`web/src/features/desktop/ServerSection.tsx`,
 * `READY_TIMEOUT_MS` = 15 s). That poll is cross-origin, so the new listener
 * has to trust the old page's origin while it happens.
 *
 * The window is the probe's budget plus a margin: the browser's deadline
 * starts a few milliseconds after the restart response arrives, so a window of
 * exactly the probe's timeout would close just as the probe gives up.
 *
 * It is a WINDOW, not a grant. The trust ends when the window ends, whether
 * or not anything asked for it. Without it the replaced origin stayed trusted
 * for the life of the process, and any other page on that loopback port could
 * read the API — including the OpenCode proxy's session and event routes.
 */
export const REPLACED_PORT_TRUST_WINDOW_MS = 20_000;

/** Transport backstop (see server.ts): Bun's max is 255; 240 covers stalls. */
const LISTENER_IDLE_TIMEOUT_S = 240;

// Delay before the replaced listener stops, so the in-flight restart response
// already on the wire has time to flush. NOT a timing fix: correctness never
// depends on it — worst case the old origin serves a few extra requests until
// the client navigates to the new one.
const OLD_LISTENER_CLOSE_DELAY_MS = 500;

/** How far above the configured port the boot heal scan may go. */
const HEAL_SCAN_LIMIT = 100;

/** Register the Hono fetch handler once at boot, before any bind. */
export function initListenerFetch(fetch: FetchHandler): void {
  fetchHandler = fetch;
}

function requireFetch(): FetchHandler {
  if (!fetchHandler) throw new Error("listener_not_initialized");
  return fetchHandler;
}

/** The currently owned listener, if any (signal handlers resolve lazily). */
export function getActiveServer(): BunServer | null {
  return activeServer;
}

/** The port the single server is currently listening on (0 before boot). */
export function getActivePort(): number {
  return activePort;
}

/**
 * The port the live listener replaced (0 when it has replaced none).
 *
 * Kept for the CORS policy: after a restart the page is still on the old
 * port for a moment and asks the new origin whether it is up. That request
 * carries the OLD origin, so the new listener has to trust it.
 *
 * The trust is bounded: it lasts `REPLACED_PORT_TRUST_WINDOW_MS` from the
 * replacement and no longer. A port that has not been trusted for that long
 * is reported as 0, so the CORS policy never sees it — the replaced origin
 * does not stay trusted for the life of the process.
 *
 * @returns The replaced port while the transition window is open, 0 after it.
 */
export function getReplacedPort(): number {
  if (replacedPort === 0) return 0;
  if (Date.now() - replacedAt >= REPLACED_PORT_TRUST_WINDOW_MS) return 0;
  return replacedPort;
}

/**
 * The ports TBAi serves its own pages on: the live listener's port, and the
 * port it replaced while the restart transition window is still open.
 *
 * This is the ONE served-port source. It lives here because this module owns
 * the listener and therefore knows both ports; the HTTP CORS policy and the
 * browser WebSocket relay's Origin check both consume it (`servedPagePorts()`)
 * rather than each deriving a list of their own. The replaced port is what
 * makes a port change work in a browser: the page is still on the old origin
 * when the new listener comes up, so a reconnect from it must not be refused.
 *
 * @returns Ports greater than zero; empty before the listener is bound.
 */
export function servedPagePorts(): number[] {
  return [activePort, getReplacedPort()].filter((port) => port > 0);
}

// Per-boot instance identity for the Tauri shell's ownership proof. The
// launcher passes TBAI_INSTANCE_ID (a fresh UUID per boot); a direct
// `bun run dev` boot mints its own. Process memory only — never persisted,
// never machine-derived — so a match proves THIS launch's server answered.
const INSTANCE_ID = process.env.TBAI_INSTANCE_ID?.trim() || crypto.randomUUID();

/** This boot's instance ID, served at GET /api/server/instance. */
export function getInstanceId(): string {
  return INSTANCE_ID;
}

function isAddrInUse(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /in use|EADDRINUSE|address.*use/i.test(msg);
}

function bindListener(port: number): BunServer {
  // Resolve the Hono handler at bind time: an uninitialized listener must
  // still fail at boot, not on the first request.
  const fetch = requireFetch();
  // Bun.serve binds synchronously and throws (EADDRINUSE) when the port is
  // occupied — the caller keeps the old listener untouched in that case.
  // Explicitly binds to 127.0.0.1 so the socket is strictly loopback (never LAN-exposed).
  //
  // The relay upgrade branch runs BEFORE Hono delegation: a WebSocket upgrade
  // cannot be answered by a Hono route. Every other request is the app's.
  return Bun.serve<RelaySocketData>({
    hostname: "127.0.0.1",
    fetch(req, server) {
      if (isBrowserRelayPath(new URL(req.url).pathname)) {
        return handleBrowserRelayUpgrade(req, server, { servedPorts: servedPagePorts() });
      }
      return fetch(req);
    },
    port,
    idleTimeout: LISTENER_IDLE_TIMEOUT_S,
    // WebSocket limits are separate from the HTTP idle timeout: the relay
    // carries ack-paced frames, not request/response traffic.
    websocket: {
      idleTimeout: RELAY_WS_IDLE_TIMEOUT_S,
      sendPings: true,
      maxPayloadLength: RELAY_MAX_PAYLOAD_LENGTH,
      backpressureLimit: RELAY_BACKPRESSURE_LIMIT,
      open: browserRelayWebSocketHandlers.open,
      message: browserRelayWebSocketHandlers.message,
      close: browserRelayWebSocketHandlers.close,
    },
  });
}

function setActive(server: BunServer, port: number): void {
  activeServer = server;
  activePort = port;
}

/**
 * Mirrors the live listener origin into the browser bridge pointer.
 *
 * The port is the one the socket actually bound (`server.port`), falling back
 * to the requested port for fake servers without one. Best-effort like the
 * port mirror file: a pointer failure is logged and never breaks the listener.
 */
function publishBridgePointer(server: BunServer, requestedPort: number): void {
  const livePort =
    typeof server.port === "number" && server.port >= 1 && server.port <= 65535
      ? server.port
      : requestedPort;
  if (!Number.isInteger(livePort) || livePort < 1) return;
  try {
    browserBridgePointer.write(livePort);
  } catch (err) {
    logger.warn("opencode", "opencode.browser_bridge_pointer_write_failed", {
      ...normalizeError(err),
    });
  }
}

/**
 * Boot bind with self-heal: an explicitly configured port (PORT env) that is
 * occupied is an operator conflict and fails honestly; anything else scans
 * upward and persists the winner so the mirror file, the next boot, and the
 * Tauri shell all agree on where this instance actually lives.
 */
export function bindBootPort(port: number): { server: BunServer; port: number } {
  // A fresh boot replaces nothing.
  replacedPort = 0;
  replacedAt = 0;
  try {
    const server = bindListener(port);
    setActive(server, port);
    publishBridgePointer(server, port);
    return { server, port };
  } catch (err) {
    if (!isAddrInUse(err) || isPortEnvLocked()) throw err;
    for (let next = port + 1; next <= port + HEAL_SCAN_LIMIT; next++) {
      try {
        persistConfiguredPort(next);
        logger.info("server", "port_healed", {
          message: `port ${port} occupied, bound ${next}`,
        });
        const server = bindListener(next);
        setActive(server, next);
        publishBridgePointer(server, next);
        return { server, port: next };
      } catch (healErr) {
        if (!isAddrInUse(healErr)) throw healErr;
      }
    }
    throw err;
  }
}

/**
 * Rebind the single application server to a new port WITHOUT re-running
 * subsystem init and WITHOUT full shutdown (the DB stays open, scheduler
 * timers and MCP connections survive — only the HTTP listener moves).
 *
 * Order is the safety: bind the new listener first (throws on conflict, old
 * untouched), persist second (rollback: close the new listener, keep the
 * old), and only then swap active + close the old listener after the
 * in-flight restart response flushes. Returns restarted:false when the port
 * is already active — no work, no disruption.
 */
export async function restartListener(port: number): Promise<{ port: number; restarted: boolean }> {
  if (!activeServer) throw new Error("server_not_running");
  if (port === activePort) return { port: activePort, restarted: false };
  const previous = activeServer;
  const previousPort = activePort;
  let next: BunServer;
  try {
    next = bindListener(port);
  } catch (err) {
    throw new Error(`port_bind_failed: ${(err as Error)?.message ?? err}`, { cause: err });
  }
  try {
    persistConfiguredPort(port);
  } catch (err) {
    try {
      next.stop();
    } catch {
      /* rollback best-effort; old listener still owns the port */
    }
    throw new Error(`port_persist_failed: ${(err as Error)?.message ?? err}`, { cause: err });
  }
  setActive(next, port);
  // The listener moved: rewrite the bridge pointer so the plugin follows the
  // live origin. The bearer token is per-launch and deliberately unchanged.
  publishBridgePointer(next, port);
  // The page that triggered this restart is still on the old port, and it asks
  // the new origin whether it is up. That request is cross-origin, so the new
  // listener has to trust the old page's origin (see `src/config/cors.ts`) —
  // for the transition window, and no longer.
  replacedPort = previousPort;
  replacedAt = Date.now();
  logger.info("server", "restarted", { message: `http://localhost:${port}` });
  setTimeout(() => {
    try {
      previous.stop();
    } catch (err) {
      logger.warn("server", "restart_old_stop_failed", { ...normalizeError(err) });
    }
  }, OLD_LISTENER_CLOSE_DELAY_MS);
  return { port, restarted: true };
}
