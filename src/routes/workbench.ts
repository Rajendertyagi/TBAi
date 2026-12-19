/**
 * Workbench scope API (`/api/workbench`).
 *
 * The browser's only window into workspace scope resolution: it answers
 * "which workspace does this conversation belong to, and is it available?"
 * for workbench/browser identity. Every answer is built from IDs - the
 * resolved ref plus availability metadata - and NEVER carries an absolute
 * filesystem path; resolution happens entirely server-side in
 * `src/services/workbench/scopeResolver.ts`.
 *
 * This module does not replace `resolveConversationWorkspace` for tool
 * execution, and it never creates or migrates a workspace directory.
 *
 * It also serves browser screenshot media (`/screenshots/:id`): the id is
 * opaque, the bytes and MIME come from the bounded in-memory store, and no
 * host path is ever part of a request or a response.
 *
 * `/browser/*` is the scoped browser control surface (P3b): every route takes a
 * `WorkspaceRef` (in the body) or a stable scope key (in the query), proves it
 * through the read-only `resolveWorkspaceRoot()`, and then drives the managed
 * session for that scope through `BrowserTabService`. Clients never send a
 * session name, upstream port or host path, and no response echoes one -
 * failures are stable codes only.
 */
import { Hono, type Context } from "hono";
import { logger } from "../lib/logger";
import {
  workbenchBrowserMediaBodySchema,
  workbenchBrowserNavigateBodySchema,
  workbenchBrowserNewTabBodySchema,
  workbenchBrowserRefBodySchema,
  workbenchBrowserReloadBodySchema,
  workbenchBrowserScopeQuerySchema,
  workbenchBrowserTargetBodySchema,
  workbenchBrowserViewportBodySchema,
  workbenchRootBodySchema,
  workbenchScopeQuerySchema,
  workbenchScreenshotIdSchema,
} from "../lib/validation";
import {
  isWorkspaceRootAvailable,
  resolveWorkspaceRoot,
  resolveWorkspaceScopeRef,
  WorkbenchScopeError,
  type WorkbenchScopeErrorCode,
} from "../services/workbench/scopeResolver";
import {
  inspectBrowserInstall,
  type BrowserInstallDiagnostic,
} from "../services/browser/diagnostics";
import { BrowserSessionManagerError } from "../services/browser/sessionManager";
import { screenshotStore } from "../services/browser/screenshots";
import {
  browserTabService,
  BrowserTabError,
  type BrowserTabErrorCode,
  type BrowserTabService,
} from "../services/browser/tabs";
import { storageError } from "./shared";

/**
 * HTTP status per scope failure:
 * - 404: the identity is gone (conversation row or folder row) - the client's
 *   view is stale and should stop referencing it;
 * - 409: the identity exists but its directory is unavailable right now - a
 *   retryable/restorable state, not a client mistake.
 */
export const WORKBENCH_SCOPE_ERROR_STATUS: Record<WorkbenchScopeErrorCode, 404 | 409> = {
  conversation_missing: 404,
  folder_missing: 404,
  folder_unavailable: 409,
};

/**
 * HTTP status per browser control failure:
 * - 400: the input itself is invalid (a non-http(s) URL);
 * - 404: the tab identity is gone (stale client view);
 * - 502: the browser CLI failed - a downstream fault, not a bad request.
 */
export const BROWSER_TAB_ERROR_STATUS: Record<BrowserTabErrorCode, 400 | 404 | 502> = {
  invalid_url: 400,
  tab_not_found: 404,
  command_failed: 502,
};

/** Structured scope failure response: stable code only, never a path or folder name. */
function workbenchScopeError(c: Parameters<typeof storageError>[0], error: WorkbenchScopeError) {
  const status = WORKBENCH_SCOPE_ERROR_STATUS[error.code];
  // Stable IDs only - mirrors docs/logging.md's rule for workspace failures.
  logger.warn("workbench", "workbench.scope_failed", {
    code: error.code,
    scopeKey: error.scopeKey,
    statusCode: status,
  });
  return c.json({ error: error.code }, status);
}

/**
 * Browser control failure: stable code only. The CLI's own message can carry a
 * host path, so it is logged nowhere and returned never.
 */
function browserRouteError(c: Context, error: unknown) {
  if (error instanceof WorkbenchScopeError) return workbenchScopeError(c, error);
  if (error instanceof BrowserTabError) {
    const status = BROWSER_TAB_ERROR_STATUS[error.code];
    logger.warn("workbench", "workbench.browser_control_failed", {
      code: error.code,
      statusCode: status,
    });
    return c.json({ error: error.code }, status);
  }
  if (error instanceof BrowserSessionManagerError) {
    logger.warn("workbench", "workbench.browser_session_failed", { code: error.code });
    // Teardown in progress or every daemon slot busy: retry later.
    return c.json({ error: `browser_${error.code}` }, 503);
  }
  return storageError(c, error);
}

/** Parse a JSON body, defaulting to `{}` so Zod reports the missing fields. */
async function jsonBody(c: Context): Promise<unknown> {
  return c.req.json().catch(() => ({}));
}

/**
 * Allowlisted diagnostics DTO.
 *
 * The install inspector's result is not a response contract by itself: its
 * doctor checks carry CLI free text (`fix`) that can name host paths, and its
 * exit code is process detail. Only the stable facts the browser surface
 * switches on leave the server - the state, the three operator strings, the
 * version, and the failed check ids with their categories. Everything else
 * stays in the inspector's own typed result.
 */
export function browserDiagnosticsDto(diagnostic: BrowserInstallDiagnostic) {
  const failedCheckCategories: Record<string, string> = {};
  for (const id of diagnostic.failedChecks) {
    const check = diagnostic.checks.find((entry) => entry.id === id);
    if (check?.category) failedCheckCategories[id] = check.category;
  }
  return {
    state: diagnostic.state,
    message: diagnostic.message,
    installHint: diagnostic.installHint,
    version: diagnostic.version,
    failedChecks: diagnostic.failedChecks,
    failedCheckCategories,
  };
}

/** Injectable seams for route tests; production uses the process-wide services. */
export interface WorkbenchRouteDeps {
  /** Browser tab/control service; defaults to the shared one. */
  browserTabs?: BrowserTabService;
  /** Install diagnostic; defaults to the real inspector. */
  inspectInstall?: typeof inspectBrowserInstall;
}

/**
 * Build the workbench app. The default export is the production instance; the
 * factory exists so route tests drive a fake CLI instead of a real browser.
 */
export function createWorkbenchApp(deps: WorkbenchRouteDeps = {}): Hono {
  const app = new Hono();
  const browserTabs = deps.browserTabs ?? browserTabService;
  const inspectInstall = deps.inspectInstall ?? inspectBrowserInstall;

  /**
   * `GET /api/workbench/scope?conversationId=`
   *
   * The canonical scope ref for a conversation plus availability metadata.
   * `available: false` (directory missing) is still a 200: the scope identity is
   * known and the client renders an unavailable state; a 404/409 means the
   * identity itself could not be resolved.
   */
  app.get("/scope", async (c) => {
    try {
      const parsed = workbenchScopeQuerySchema.parse({
        conversationId: c.req.query("conversationId"),
      });
      const scope = await resolveWorkspaceScopeRef(parsed.conversationId);
      const available = await isWorkspaceRootAvailable(scope.ref);
      return c.json({
        ref: scope.ref,
        workspaceKind: scope.workspaceKind,
        available,
      });
    } catch (e) {
      if (e instanceof WorkbenchScopeError) return workbenchScopeError(c, e);
      return storageError(c, e);
    }
  });

  /**
   * `POST /api/workbench/root` `{ ref: WorkspaceRef }`
   *
   * Proves a ref resolves to an existing root on the server, and returns the ref
   * back with `available: true`. The root itself is internal: it is deliberately
   * absent from the response.
   */
  app.post("/root", async (c) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      const parsed = workbenchRootBodySchema.parse(body);
      await resolveWorkspaceRoot(parsed.ref);
      return c.json({
        ref: parsed.ref,
        workspaceKind: parsed.ref.kind,
        available: true,
      });
    } catch (e) {
      if (e instanceof WorkbenchScopeError) return workbenchScopeError(c, e);
      return storageError(c, e);
    }
  });

  // -- browser control -------------------------------------------------------

  /** `GET /browser/tabs?scopeKey=` - live tabs with owner metadata. */
  app.get("/browser/tabs", async (c) => {
    try {
      const { scopeKey: ref } = workbenchBrowserScopeQuerySchema.parse({
        scopeKey: c.req.query("scopeKey"),
      });
      await resolveWorkspaceRoot(ref);
      return c.json({ tabs: await browserTabs.listTabs(ref) });
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/tabs` - open a tab (UI opener, therefore `user`). */
  app.post("/browser/tabs", async (c) => {
    try {
      const body = workbenchBrowserNewTabBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      const tabs = await browserTabs.newTab(body.ref, {
        url: body.url,
        label: body.label,
        owner: "user",
      });
      return c.json({ tabs });
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/tabs/select` `{ ref, targetId }` - switch the active tab. */
  app.post("/browser/tabs/select", async (c) => {
    try {
      const body = workbenchBrowserTargetBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      return c.json({ tabs: await browserTabs.selectTab(body.ref, body.targetId) });
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/tabs/close` `{ ref, targetId }` - the last tab ends the session. */
  app.post("/browser/tabs/close", async (c) => {
    try {
      const body = workbenchBrowserTargetBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      return c.json(await browserTabs.closeTab(body.ref, body.targetId));
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/tabs/close-all` - close the whole session, keep the profile. */
  app.post("/browser/tabs/close-all", async (c) => {
    try {
      const body = workbenchBrowserRefBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      return c.json({ closed: await browserTabs.closeAllTabs(body.ref) });
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /**
   * `POST /browser/take-control` `{ ref, targetId }`
   *
   * The user takes a tab back from the agent: it becomes user-owned and the
   * agent's remembered target is forgotten, so later agent actions refuse it.
   */
  app.post("/browser/take-control", async (c) => {
    try {
      const body = workbenchBrowserTargetBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      await browserTabs.takeControl(body.ref, body.targetId);
      return c.json({ ok: true });
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/navigate` `{ ref, url }` - strict http(s) navigation. */
  app.post("/browser/navigate", async (c) => {
    try {
      const body = workbenchBrowserNavigateBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      return c.json({ ok: true, url: await browserTabs.navigate(body.ref, body.url) });
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/back` - history back in the active tab. */
  app.post("/browser/back", async (c) => {
    try {
      const body = workbenchBrowserRefBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      await browserTabs.back(body.ref);
      return c.json({ ok: true });
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/forward` - history forward in the active tab. */
  app.post("/browser/forward", async (c) => {
    try {
      const body = workbenchBrowserRefBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      await browserTabs.forward(body.ref);
      return c.json({ ok: true });
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/reload` `{ ref, hard? }` - plain or hard reload. */
  app.post("/browser/reload", async (c) => {
    try {
      const body = workbenchBrowserReloadBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      await browserTabs.reload(body.ref, { hard: body.hard ?? false });
      return c.json({ ok: true });
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/viewport` `{ ref, width, height }` - clamped to 320..1440 x 240..900. */
  app.post("/browser/viewport", async (c) => {
    try {
      const body = workbenchBrowserViewportBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      return c.json(await browserTabs.setViewport(body.ref, body.width, body.height));
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/media` `{ ref, colorScheme }` - light/dark emulation. */
  app.post("/browser/media", async (c) => {
    try {
      const body = workbenchBrowserMediaBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      return c.json({ colorScheme: await browserTabs.setMedia(body.ref, body.colorScheme) });
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/cookies/clear` - this scope's profile only. */
  app.post("/browser/cookies/clear", async (c) => {
    try {
      const body = workbenchBrowserRefBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      await browserTabs.clearCookies(body.ref);
      return c.json({ cleared: true });
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `POST /browser/html` - bounded page HTML for Copy Page HTML/Code. */
  app.post("/browser/html", async (c) => {
    try {
      const body = workbenchBrowserRefBodySchema.parse(await jsonBody(c));
      await resolveWorkspaceRoot(body.ref);
      return c.json(await browserTabs.pageHtml(body.ref));
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /** `GET /browser/diagnostics?scopeKey=` - typed install state, never a path. */
  app.get("/browser/diagnostics", async (c) => {
    try {
      const { scopeKey: ref } = workbenchBrowserScopeQuerySchema.parse({
        scopeKey: c.req.query("scopeKey"),
      });
      await resolveWorkspaceRoot(ref);
      const diagnostic = await inspectInstall();
      return c.json(browserDiagnosticsDto(diagnostic));
    } catch (error) {
      return browserRouteError(c, error);
    }
  });

  /**
   * `GET /api/workbench/screenshots/:id`
   *
   * Serves one registered browser screenshot as raw bytes. The id is opaque and
   * the only input; the content type is the magic-byte-detected MIME the store
   * recorded, never a client-supplied or extension-derived one. An unknown or
   * expired id is the same 404, and `nosniff` stops a browser from reinterpreting
   * the body as anything but the declared image.
   */
  app.get("/screenshots/:id", (c) => {
    const parsed = workbenchScreenshotIdSchema.safeParse(c.req.param("id"));
    if (!parsed.success) return c.json({ error: "screenshot_not_found" }, 404);
    const screenshot = screenshotStore.get(parsed.data);
    if (!screenshot) return c.json({ error: "screenshot_not_found" }, 404);
    return new Response(screenshot.data, {
      status: 200,
      headers: {
        "Content-Type": screenshot.mimeType,
        "X-Content-Type-Options": "nosniff",
        // The bytes are held in memory and expire; a cached copy would outlive
        // the id it was fetched under.
        "Cache-Control": "no-store",
      },
    });
  });

  return app;
}

const app = createWorkbenchApp();
export default app;
