/**
 * Internal OpenCode browser bridge (`/api/internal/opencode-browser`).
 *
 * The provisioned OpenCode plugin (owned by
 * `services/opencode/browserPluginProvisioning.ts`) runs inside the managed
 * OpenCode server. When the agent calls its `browser` / `browser_action` tools,
 * the plugin posts here over loopback, authenticated with the per-launch bearer
 * token from the bridge pointer. This route turns that call into the same
 * browser work a Direct Chat tool call performs, in the workspace scope of the
 * conversation the OpenCode session belongs to.
 *
 *   POST /api/internal/opencode-browser
 *   Authorization: Bearer <token from DATA_DIR/opencode-browser-bridge.json>
 *   { serviceOwner, sessionID, tool: "browser" | "browser_action", input }
 *   -> 200 { result }
 *
 * This is deliberately NOT under `/api/opencode`: it never proxies OpenCode and
 * is not a renderer API. It is an internal door for the plugin, and the
 * renderer has no reason (and no token) to call it. Nothing here trusts the
 * caller's claimed identity beyond the pair lookup: the pair must match a
 * conversation row exactly, and its workspace resolves server-side.
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import { logger } from "../lib/logger";
import {
  browserActionSchemaFull,
  browserReadSchema,
  openCodeSessionIdSchema,
} from "../lib/validation";
import { isLoopbackHost } from "../services/opencode/historyBoundary";
import { BRIDGE_POINTER_FILE } from "../services/opencode/browserPluginProvisioning";
import { getActiveServer } from "../services/server-listener";
import {
  BridgeSessionUnmappedError,
  executeBridgeTool,
  parseBearerToken,
  readBridgePointer,
  resolveBridgeTarget,
  verifyBridgeToken,
  type BridgeToolCall,
} from "../services/browser/bridge";
import {
  browserSessionManager,
  BrowserSessionManagerError,
  type BrowserSessionManager,
} from "../services/browser/sessionManager";
import {
  browserTabService,
  BrowserTabError,
  type BrowserTabErrorCode,
  type BrowserTabService,
} from "../services/browser/tabs";
import { WorkbenchScopeError } from "../services/workbench/scopeResolver";
import { ToolError } from "../services/tools";

/**
 * HTTP status per browser tab failure - the same mapping the workbench browser
 * control surface uses: a bad input is the caller's (400), a gone tab is a
 * stale view (404), a CLI failure is downstream (502).
 */
const BROWSER_TAB_ERROR_STATUS: Record<BrowserTabErrorCode, 400 | 404 | 502> = {
  invalid_url: 400,
  tab_not_found: 404,
  command_failed: 502,
};

/**
 * Bridge request body.
 *
 * `input` reuses the EXACT tool schemas the Direct tool layer uses, so a call
 * the bridge accepts is a call the tool would accept (and vice versa). The
 * identity fields are strictly bounded strings; `serviceOwner` is additionally
 * proven by the row lookup - a valid-looking owner that owns nothing is 403.
 */
const bridgeRequestSchema = z.discriminatedUnion("tool", [
  z
    .object({
      serviceOwner: z.string().min(1).max(500),
      sessionID: openCodeSessionIdSchema,
      tool: z.literal("browser"),
      input: browserReadSchema,
    })
    .strict(),
  z
    .object({
      serviceOwner: z.string().min(1).max(500),
      sessionID: openCodeSessionIdSchema,
      tool: z.literal("browser_action"),
      input: browserActionSchemaFull,
    })
    .strict(),
]);

/**
 * Whether this request arrived through a loopback identity.
 *
 * Three layers, strongest first:
 * - the live listener's peer address (`server.requestIP`) when a listener is
 *   bound - the real remote address of the socket;
 * - the `Host` authority the caller addressed, when present - a request aimed
 *   at a LAN address is refused even if it somehow arrived;
 * - the `Origin`, when a browser sent one - a non-loopback page is refused.
 *
 * The listener binds 127.0.0.1 (`services/server-listener.ts`), so a
 * non-loopback peer cannot connect at all. These checks express the refusal
 * the bind alone cannot, and keep the route honest if the bind ever changes.
 * Locality is defense-in-depth only; the bearer token is the primary boundary.
 * In-process callers (tests) carry no peer and no authority; they are allowed
 * because there is no socket to judge.
 */
function isLoopbackRequest(c: Context): boolean {
  const server = getActiveServer();
  if (server) {
    try {
      const peer = server.requestIP(c.req.raw);
      if (peer && !isLoopbackHost(peer.address)) return false;
    } catch {
      // Synthetic request without a socket: fall through to the headers.
    }
  }
  const host = c.req.header("host");
  if (host) {
    try {
      if (!isLoopbackHost(new URL(`http://${host}`).hostname)) return false;
    } catch {
      return false;
    }
  }
  const origin = c.req.header("origin");
  if (origin) {
    try {
      if (!isLoopbackHost(new URL(origin).hostname)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** Refusal logger: stable code only - never the token, never the tool input. */
function logRefusal(code: string, statusCode: number): void {
  logger.warn("opencode", "opencode.browser_bridge_refused", { code, statusCode });
}

/**
 * Map an execution failure to a stable response.
 *
 * Known refusals keep their own code; anything unknown becomes a generic 500.
 * Error messages are deliberately not logged or returned: browser CLI text can
 * carry page content and host paths.
 */
function bridgeError(c: Context, error: unknown) {
  if (error instanceof BridgeSessionUnmappedError) {
    logRefusal("session_unmapped", 403);
    return c.json({ error: "session_unmapped" }, 403);
  }
  if (error instanceof WorkbenchScopeError) {
    const status = error.code === "folder_unavailable" ? 409 : 404;
    logRefusal(error.code, status);
    return c.json({ error: error.code }, status);
  }
  if (error instanceof BrowserTabError) {
    const status = BROWSER_TAB_ERROR_STATUS[error.code];
    logRefusal(error.code, status);
    return c.json({ error: error.code }, status);
  }
  if (error instanceof BrowserSessionManagerError) {
    logRefusal(`browser_${error.code}`, 503);
    return c.json({ error: `browser_${error.code}` }, 503);
  }
  if (error instanceof ToolError) {
    logRefusal("tool_error", 400);
    return c.json({ error: "tool_error" }, 400);
  }
  logger.error("opencode", "opencode.browser_bridge_failed", {
    errorType: error instanceof Error ? error.name : typeof error,
  });
  return c.json({ error: "internal_error" }, 500);
}

/** Injectable seams for route tests; production uses the process-wide services. */
export interface OpenCodeBridgeRouteDeps {
  /** Bridge pointer file; defaults to the listener-published one. */
  pointerFile?: string;
  /** Browser session manager; defaults to the shared one. */
  sessions?: BrowserSessionManager;
  /** Browser tab service; defaults to the shared one. */
  tabs?: BrowserTabService;
}

/**
 * Build the bridge app. The default export is the production instance; the
 * factory exists so route tests can drive fake services and a sandbox pointer.
 */
export function createOpenCodeBridgeApp(deps: OpenCodeBridgeRouteDeps = {}): Hono {
  const app = new Hono();
  const pointerFile = deps.pointerFile ?? BRIDGE_POINTER_FILE;
  const sessions = deps.sessions ?? browserSessionManager;
  const tabs = deps.tabs ?? browserTabService;

  app.post("/", async (c) => {
    if (!isLoopbackRequest(c)) {
      logRefusal("non_loopback", 403);
      return c.json({ error: "non_loopback" }, 403);
    }

    // Credential first: the pointer is the only source of the expected token,
    // and a missing pointer means this launch never published one (not yet
    // listening, or shutting down) - a retryable state, not a bad credential.
    const pointer = readBridgePointer(pointerFile);
    const expected = pointer.pointer?.token ?? "";
    if (!expected) {
      logger.warn("opencode", "opencode.browser_bridge_unavailable", {
        reason: pointer.reason ?? "unreadable",
      });
      return c.json({ error: "bridge_unavailable" }, 503);
    }
    const presented = parseBearerToken(c.req.header("authorization"));
    if (!verifyBridgeToken(presented, expected)) {
      logRefusal("unauthorized", 401);
      return c.json({ error: "unauthorized" }, 401);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    let request: z.infer<typeof bridgeRequestSchema>;
    try {
      request = bridgeRequestSchema.parse(body);
    } catch {
      logRefusal("invalid_request", 400);
      return c.json({ error: "invalid_request" }, 400);
    }

    try {
      const target = await resolveBridgeTarget(request.serviceOwner, request.sessionID, sessions);
      // Narrow explicitly (no cast): the schema's union is the tool contract.
      const call: BridgeToolCall =
        request.tool === "browser"
          ? { tool: "browser", input: request.input }
          : { tool: "browser_action", input: request.input };
      // The request's signal is the plugin's cancellation: aborting the fetch
      // kills the in-flight CLI call instead of leaving it running unobserved.
      const result = await executeBridgeTool(
        target,
        call,
        { abortSignal: c.req.raw.signal },
        { sessions, tabs },
      );
      return c.json({ result });
    } catch (error) {
      return bridgeError(c, error);
    }
  });

  return app;
}

const app = createOpenCodeBridgeApp();
export default app;
