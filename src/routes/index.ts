import { Hono } from "hono";
import { cors } from "hono/cors";
import fs from "node:fs";
import path from "node:path";
import { sanitizeStreamError } from "../lib/redact";
import { db } from "../db";
import { WEB_DIST_DIR } from "../config/web-dist";
import { isAllowedCorsOrigin } from "../config/cors";
import { servedPagePorts } from "../services/server-listener";
import { accountingMiddleware, metricsText, logLossMetricsText } from "../services/http-metrics";
import {
  logger,
  runWithRequestContext,
  getRequestContext,
  resolveInboundCorrelation,
} from "../lib/logger";
import { errorLogFields } from "../lib/errors";
import mcpApp from "./mcp";
import logsApp from "./logs";
import schedulerApp from "./scheduler";
import chatApp from "./chat/index";
import toolsApp from "./tools";
import providersApp from "./providers";
import conversationsApp from "./conversations";
import memoriesApp from "./memories";
import quickMessagesApp from "./quick-messages";
import workspaceApp from "./workspace";
import foldersApp from "./folders";
import workbenchApp, { previewLibsCors } from "./workbench";
import { PREVIEW_LIBS_ROUTE_PREFIX } from "../config/preview-libs";
import opencodeApp from "./opencode";
import opencodeBridgeApp from "./opencodeBridge";
import serverApp from "./server";
import preferencesApp from "./preferences";

/**
 * Application composition root: middleware + sub-app mounts.
 * Feature routes live in their own modules (chat/tools/providers/
 * conversations/memories/mcp/logs/scheduler); this file owns only
 * cross-cutting concerns (CORS, request correlation, error handling).
 */
const app = new Hono<{ Variables: { requestId: string } }>();

/**
 * CORS reads the ports TBAi serves its own pages on - the live listener's
 * port, plus the port it replaced while the restart window is open - from
 * `services/server-listener.ts`, which owns the listener and is therefore the
 * only module that knows both. (The browser WebSocket relay's Origin check
 * reads the same set.)
 *
 * The replaced port is what makes a port change work in a browser: the page is
 * still on the old origin when the new one comes up, and it asks the new
 * origin whether it is ready. That request is cross-origin, so the new
 * listener has to trust the page it replaced.
 *
 * The trust is BOUNDED: the listener reports the replaced port only while the
 * restart transition is still open (`REPLACED_PORT_TRUST_WINDOW_MS`), so the
 * old origin does not stay trusted for the life of the process.
 */
// The preview-libs exception is registered FIRST, deliberately. Hono's `cors`
// answers OPTIONS itself and never calls `next()`, so a route-scoped branch
// registered after it would never run. The route is read-only static content
// and answers its own `Access-Control-Allow-Origin: *` for GET/OPTIONS (see
// `previewLibsCors`); every other path below keeps the origin allowlist.
app.use(`${PREVIEW_LIBS_ROUTE_PREFIX}/*`, previewLibsCors);
app.use(
  "*",
  cors({
    /**
     * Only the origins TBAi actually serves a page from may read a response:
     * the packaged desktop webview, and TBAi's own pages on the port the
     * listener is on (or the one it just replaced).
     *
     * The ports are DERIVED, never listed: the port is the user's choice, so
     * a fixed port in the policy would break the first time the user moved
     * off it — and it already had: the browser-mode restart probes the new
     * origin from the page that is still on the old one, and that request is
     * cross-origin.
     *
     * A request with **no** `Origin` header gets no CORS headers at all: it
     * is a same-origin or a non-browser request, and neither is subject to
     * CORS. The pre-narrowing policy answered `Access-Control-Allow-Origin: *`
     * there, which handed a wildcard to anything that asked.
     *
     * The origins, and the evidence for each, are in `src/config/cors.ts`.
     */
    origin: (origin) => (isAllowedCorsOrigin(origin, servedPagePorts()) ? origin : null),
    /**
     * The methods the app actually calls.
     *
     * `PATCH` was missing from this list, and the app calls it in fifteen
     * places (conversation rename, folder rename, memory edit, quick-message
     * edit, scheduler job edit, the auto-approve toggle, the OpenCode chip).
     * A `PATCH` is never a "simple" request, so the browser preflights it —
     * and a preflight whose `Access-Control-Allow-Methods` omits the
     * requested method FAILS, so the browser never sends the request. In the
     * packaged app, where every API call is cross-origin, that blocked all
     * of them. The method list has to name the methods the app uses:
     * omitting one is not a restriction, it is a broken client.
     */
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: [
      "Content-Type",
      "Accept",
      "X-TBAI-Operation-ID",
      // The browser's only OpenCode scope input. It names the session; the
      // backend resolves the workspace. The browser no longer sends a
      // directory of its own choosing, and `x-opencode-directory` is
      // deliberately not allowed here either.
      "x-tbai-session",
      "x-request-id",
    ],
    exposeHeaders: ["x-resumable-stream-id", "x-request-id", "Content-Type"],
  }),
);

// High-frequency poll paths whose 200s are noise, not audit. They stay fully
// error-covered (status >= 400 always logs above); only the routine hits drop
// to debug. A pending elicitation itself is an info event at the MCP funnel.
const DEBUG_PATHS = ["/api/mcp/elicit/pending"];

// Paths whose request START is not worth an info line: static assets,
// health/readiness/metrics probes, high-frequency polls, and the log viewer's
// own stream (logging it would log the logger). These still get completion and
// error coverage — only the start line is suppressed. A start line exists at
// all because a request that hangs or never completes is otherwise invisible:
// its completion line simply never arrives.
const QUIET_START_PATHS = [
  "/assets/",
  "/favicon",
  "/healthz",
  "/readyz",
  "/metrics",
  "/api/logs/stream",
  "/api/logs/recent",
  "/api/mcp/elicit/pending",
];

// Request correlation: every inbound request gets a requestId carried in an
// AsyncLocalStorage context (no globals), so chat → provider → tool → MCP →
// storage logs can be followed with one id. Explicit fields always win.
//
// Two ids, two scopes:
//   requestId   — this HTTP request (minted here, or echoed from x-request-id).
//   operationId — the ONE user action this request is part of, minted by the
//                 frontend and sent on X-TBAI-Operation-ID. A single action
//                 (send a prompt, open a Code session) fans out into several
//                 requests; they all share the operationId while each keeps
//                 its own requestId. Absent when nothing user-initiated is
//                 behind the request (probes, scheduler runs).
app.use("*", async (c, next) => {
  const { requestId, operationId } = resolveInboundCorrelation(c.req.raw.headers);
  c.set("requestId", requestId);
  const started = Date.now();
  const method = c.req.method;
  const path = c.req.path;
  return runWithRequestContext({ requestId, operationId }, async () => {
    if (!QUIET_START_PATHS.some((p) => path.startsWith(p))) {
      logger.info("http", "http.request_start", { method, path });
    }
    await next();
    const status = c.res.status;
    const message = `${method} ${path}`;
    const durationMs = Date.now() - started;
    if (status >= 400) {
      // Central error coverage: every failed response is logged here, so
      // routes never need their own error lines (see docs/logging.md).
      // Thrown errors bypass this (next() rejects) and land in onError below.
      logger[status >= 500 ? "error" : "warn"]("http", "http.error", {
        message,
        statusCode: status,
        durationMs,
      });
      return;
    }
    if (DEBUG_PATHS.some((p) => path.startsWith(p))) {
      logger.debug("http", "http.request", { message, statusCode: status, durationMs });
      return;
    }
    logger.info("http", "http.request", { message, statusCode: status, durationMs });
  });
});

// Feature sub-apps (each owns its own path prefix internally).
app.route("/", chatApp);
app.route("/", toolsApp);
app.route("/", providersApp);
app.route("/", conversationsApp);
app.route("/", memoriesApp);
app.route("/", quickMessagesApp);
app.route("/", workspaceApp);
app.route("/api/folders", foldersApp);

// MCP client management API (generic MCP servers: STDIO / Streamable HTTP / SSE).
app.route("/api/mcp", mcpApp);

// Live application logs (in-memory ring buffer; post-redaction).
app.route("/api/logs", logsApp);

// Built-in scheduler / cron (SQLite-backed, Bun.cron + one-time timers).
app.route("/api/scheduler", schedulerApp);

// OpenCode agent mode: managed server proxy + session lifecycle seam.
app.route("/api/opencode", opencodeApp);

// Internal loopback bridge the provisioned OpenCode plugin calls for browser
// tools (token-authenticated; resolves its session pair to a workspace scope).
app.route("/api/internal/opencode-browser", opencodeBridgeApp);

// Single application server identity + explicit port restart.
app.route("/api/server", serverApp);

// Shared workspace preferences (authoritative snapshot + CAS mutations).
app.route("/api/preferences", preferencesApp);

// Workbench scope resolution (project-aware workspace identity; read-only,
// never returns an absolute path to the renderer).
app.route("/api/workbench", workbenchApp);

// Error handler — classify once for safe structured fields and user copy.
// Raw exception text never crosses either boundary.
app.onError((err, c) => {
  const ctx = getRequestContext();
  const requestId = (c.get("requestId") as string | undefined) ?? ctx?.requestId ?? "req_unknown";
  logger.error("http", "http.error", {
    requestId,
    ...(ctx?.operationId ? { operationId: ctx.operationId } : {}),
    ...errorLogFields(err),
  });
  return c.json(
    {
      error: sanitizeStreamError(err),
      requestId,
      ...(ctx?.operationId ? { operationId: ctx.operationId } : {}),
    },
    500,
  );
});

// Health check
app.get("/api/health", (c) => c.json({ status: "ok" }));

// ---- Operational composition (owned here, with everything else) ----
//
// Observability endpoints, request accounting, and the static SPA fallback
// live in the composition root — the ONLY module that registers on the
// shared app besides the feature mounts above. This placement is
// load-bearing: server.ts must never register routes, because any module
// imported after traffic has built Hono's matcher would throw
// ("matcher already built") instead of registering. Import order can never
// cause that here — composition runs once, before any request.

/**
 * Where the built SPA is served from.
 *
 * `<installRoot>/dist/web` in a checkout and `<dirname(executable)>/web` when
 * packaged — the same `dist/` that holds the compiled `tbai-server`, so one
 * folder is the whole product and local output cannot diverge from what ships.
 *
 * Anchored to the install rather than to `process.cwd()`: the served directory
 * must not depend on where the process was launched. Resolution and its
 * rationale live in `src/config/web-dist.ts`.
 *
 * `WEB_DIST_DIR` remains the only seam that redirects this, which is what lets the
 * e2e suite and the CPU-profiling run serve a different artifact without touching
 * production code.
 */
const DIST_DIR = WEB_DIST_DIR;

// A missing served directory is a deployment fault, and the symptom (every
// route falls through to a 404) is indistinguishable from a routing bug. Say so
// once, at composition, naming the path that was tried.
if (!fs.existsSync(DIST_DIR)) {
  logger.warn("server", "web_dist_missing", {
    webDistDir: DIST_DIR,
    message: "served SPA directory does not exist; GET / will 404",
  });
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

// Cache policy for the static SPA shell (the single place browsers or the
// desktop webview can go stale). index.html is the mutable entry point and
// must revalidate every load; Vite content-hashes every other asset
// (`name-<hash>.ext`), so those are immutable for a year. Anything else
// keeps the previous behavior (no directives).
function cacheControlFor(rel: string): string | null {
  const base = path.basename(rel);
  if (base === "index.html") return "no-cache";
  if (/-[0-9A-Za-z_-]{6,}\.[a-z0-9]+$/.test(base)) {
    return "public, max-age=31536000, immutable";
  }
  return null;
}

// Resolve a path inside DIST_DIR, refusing any traversal (../) that escapes
// the static root. Returns null when the decoded path resolves outside DIST_DIR
// — the SPA fallback then takes over.
function safeStaticPath(rel: string): string | null {
  const normalized = path.posix.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, "");
  const resolved = path.resolve(DIST_DIR, `.${normalized}`);
  if (resolved !== DIST_DIR && !resolved.startsWith(DIST_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

// Observability endpoints. Registered before the SPA catch-all so they win
// precedence; they do no I/O beyond a DB ping (readyz) and the in-memory
// counters (metrics), so they are safe to poll from a watchdog / soak test.
app.get("/healthz", (c) => {
  void c;
  return new Response("ok", { status: 200 });
});

app.get("/readyz", async (c) => {
  void c;
  try {
    // Cheap DB liveness probe: if SQLite is healthy the query succeeds.
    db.query("SELECT 1 AS ok").get();
  } catch {
    return Response.json(
      { ready: false, error: "db_unavailable" },
      {
        status: 503,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      },
    );
  }
  return Response.json(
    { ready: true },
    {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    },
  );
});

app.get("/metrics", (c) => {
  void c;
  return new Response(`${metricsText()}\n${logLossMetricsText()}`, {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
});

// Request-accounting middleware (see services/http-metrics). Registered here,
// after the feature mounts, exactly as before — Hono runs it for every route
// including the catch-all below.
app.use(accountingMiddleware);

// Serve the built web app (dist/web) as a static fallback. API routes take
// precedence because they are registered first; this catch-all is added last.
// Used by the desktop build, where WEB_DIST_DIR points at the bundled
// resources/web folder. Files stream via Bun.file().stream() so a large asset
// is not fully buffered in memory; the path is traversal-checked.
app.get("*", (c) => {
  const url = new URL(c.req.url);
  let rel: string;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (rel === "/") rel = "/index.html";

  const filePath = safeStaticPath(rel);
  if (filePath) {
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (stat?.isFile()) {
      const ext = path.extname(filePath);
      const headers: Record<string, string> = {
        "Content-Type": MIME[ext] || "application/octet-stream",
      };
      const cache = cacheControlFor(rel);
      if (cache) headers["Cache-Control"] = cache;
      return new Response(Bun.file(filePath).stream(), { headers });
    }
  }

  // SPA fallback to index.html
  const index = path.join(DIST_DIR, "index.html");
  if (fs.existsSync(index)) {
    return new Response(Bun.file(index).stream(), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  }
  return c.notFound();
});

export default app;
