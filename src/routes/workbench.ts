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
import { Hono, type Context, type Next } from "hono";
import path from "node:path";
import {
  isSafePreviewLibFileName,
  PREVIEW_LIBS_DIR,
  PREVIEW_LIBS_IMMUTABLE_CACHE_CONTROL,
  PREVIEW_LIBS_MANIFEST_NAME,
  PREVIEW_LIBS_MAX_FILE_BYTES,
  PREVIEW_LIBS_MAX_MANIFEST_BYTES,
  PREVIEW_LIBS_REVALIDATE_CACHE_CONTROL,
  type PreviewLibsManifest,
} from "../config/preview-libs";
import { logger } from "../lib/logger";
import {
  ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS,
  workbenchArtifactTranspileBodySchema,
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
import {
  artifactSizeLimitError,
  artifactTranspiler,
  type ArtifactTranspiler,
} from "../services/workbench/artifactTranspile";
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
  /** Preview-libs build output; defaults to the configured `dist/web/preview-libs`. */
  previewLibsDir?: string;
  /** Artifact compiler; defaults to the shared caller-cancellable instance. */
  artifactTranspiler?: ArtifactTranspiler;
}

/**
 * Route-scoped CORS for the preview-libs static route ONLY.
 *
 * A `srcDoc` iframe without `allow-same-origin` has an opaque origin, so its
 * module fetches arrive with `Origin: null` - an origin the global policy
 * refuses by design. This route is read-only static content, so it answers
 * `Access-Control-Allow-Origin: *` itself (plus
 * `Cross-Origin-Resource-Policy: cross-origin`) for GET and OPTIONS, and never
 * consults the global allowlist.
 *
 * Mounted BEFORE the global CORS middleware in `src/routes/index.ts` because
 * Hono's `cors` answers OPTIONS itself and never calls `next()`: if the global
 * one ran first, this branch would never execute. Every other `/api/*` path
 * keeps `isAllowedCorsOrigin`.
 */
export async function previewLibsCors(c: Context, next: Next): Promise<Response | undefined> {
  const method = c.req.method;
  if (method !== "GET" && method !== "OPTIONS") {
    await next();
    return;
  }

  c.header("Access-Control-Allow-Origin", "*");
  c.header("Cross-Origin-Resource-Policy", "cross-origin");
  if (method === "OPTIONS") {
    c.header("Access-Control-Allow-Methods", "GET, OPTIONS");
    const requestedHeaders = c.req.header("Access-Control-Request-Headers");
    if (requestedHeaders) c.header("Access-Control-Allow-Headers", requestedHeaders);
    return c.body(null, 204);
  }
  await next();
  return;
}

/** Whether a JSON value is a flat string record. */
function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === "string")
  );
}

/**
 * Parse and validate the preview-libs manifest.
 *
 * Every file name is checked with the same predicate the route applies to a
 * request, so a corrupt or hostile manifest cannot widen the allowlist to a
 * path. Unknown fields are ignored; a wrong shape is a failed build, not a
 * partially trusted one.
 *
 * @param raw - Manifest JSON text.
 * @returns The manifest, or null when it is not a valid one.
 */
export function parsePreviewLibsManifest(raw: string): PreviewLibsManifest | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const { version, modules, globals, files } = record;
  if (version !== 1) return null;
  if (!isStringRecord(modules)) return null;
  if (globals !== undefined && !isStringRecord(globals)) return null;
  if (!Array.isArray(files) || !files.every((entry) => typeof entry === "string")) return null;

  const names = [
    ...Object.values(modules),
    ...Object.values(globals ?? {}),
    ...(files as string[]),
  ];
  if (!names.every(isSafePreviewLibFileName)) return null;
  return { version: 1, modules, globals: (globals as Record<string, string>) ?? {}, files };
}

/** Every file the route may serve: the manifest itself plus everything it lists. */
export function allowedPreviewLibFiles(manifest: PreviewLibsManifest): Set<string> {
  return new Set([
    PREVIEW_LIBS_MANIFEST_NAME,
    ...manifest.files,
    ...Object.values(manifest.modules),
    ...Object.values(manifest.globals),
  ]);
}

/**
 * Read and validate the manifest from a preview-libs directory.
 *
 * @param dir - Preview-libs directory.
 * @returns The manifest, or null when it is missing, too large or invalid.
 */
async function readPreviewLibsManifest(dir: string): Promise<PreviewLibsManifest | null> {
  const file = Bun.file(path.join(dir, PREVIEW_LIBS_MANIFEST_NAME));
  if (!(await file.exists())) return null;
  if (file.size > PREVIEW_LIBS_MAX_MANIFEST_BYTES) return null;
  return parsePreviewLibsManifest(await file.text());
}

/** The build output is missing or unusable: a deployment state, never a silent 404. */
function previewLibsUnavailable(c: Context) {
  logger.warn("workbench", "workbench.preview_libs_unavailable");
  return c.json(
    {
      error: "preview_libs_unavailable",
      message: "Preview libraries are not built. Run `bun run build:preview-libs`.",
    },
    503,
  );
}

/** Not in the manifest allowlist (or not a flat file name): nothing to say about it. */
function previewLibNotFound(c: Context) {
  return c.json({ error: "preview_lib_not_found" }, 404);
}

/**
 * Build the workbench app. The default export is the production instance; the
 * factory exists so route tests drive a fake CLI instead of a real browser.
 */
export function createWorkbenchApp(deps: WorkbenchRouteDeps = {}): Hono {
  const app = new Hono();
  const browserTabs = deps.browserTabs ?? browserTabService;
  const inspectInstall = deps.inspectInstall ?? inspectBrowserInstall;
  const previewLibsDir = deps.previewLibsDir ?? PREVIEW_LIBS_DIR;
  const transpiler = deps.artifactTranspiler ?? artifactTranspiler;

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

  /**
   * `POST /artifacts/transpile` `{ code, language? }`
   *
   * Compiles ONE complete artifact source to browser ESM and returns the
   * module plus the scanner's export/import metadata. Failures are STRUCTURED
   * compile errors (never a generic 500), so the artifact pane can render them
   * and "Fix with AI" can quote them.
   *
   * Unlike the read-only preview-libs GET, this route is an ordinary `/api/*`
   * POST and keeps the global `isAllowedCorsOrigin` policy - the sandbox's
   * opaque origin is not allowed to call it. The parent app compiles, then
   * hands the result to the sandbox.
   */
  app.post("/artifacts/transpile", async (c) => {
    try {
      const parsed = workbenchArtifactTranspileBodySchema.safeParse(await jsonBody(c));
      if (!parsed.success) {
        const oversized = parsed.error.issues.some(
          (issue) => issue.code === "too_big" && issue.path[0] === "code",
        );
        if (oversized) {
          logger.warn("workbench", "workbench.artifact_transpile_rejected", {
            kind: "size",
            limit: ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS,
          });
          return c.json(artifactSizeLimitError(), 413);
        }
        return c.json({ error: "Invalid request", issues: parsed.error.issues }, 400);
      }

      const outcome = await transpiler.transpile({
        code: parsed.data.code,
        language: parsed.data.language,
        signal: c.req.raw.signal,
      });
      if (outcome.status === "ok") return c.json(outcome.result);
      if (outcome.status === "superseded") {
        // The caller aborted this compile (version switch, Reload, unmount);
        // the answer is intentionally empty.
        return c.json({ error: "transpile_superseded" }, 409);
      }
      const status = outcome.error.kind === "size" ? 413 : 400;
      logger.warn("workbench", "workbench.artifact_transpile_failed", {
        kind: outcome.error.kind,
        statusCode: status,
      });
      return c.json(outcome.error, status);
    } catch (error) {
      return storageError(c, error);
    }
  });

  /**
   * `GET /api/workbench/preview-libs/*`
   *
   * Serves the pre-built browser ESM modules the artifact sandbox imports, and
   * nothing else: the manifest is the allowlist, every name is a flat file
   * name, and the directory is fixed server-side. Content-hashed files are
   * immutable; the stable manifest is revalidated. Read-only by construction -
   * only GET and OPTIONS exist on this path.
   *
   * A missing or invalid build answers a typed 503, never a bare 404: the
   * sandbox cannot tell a 404 apart from a typo in an import specifier, and the
   * operator needs to know the pre-build did not run.
   *
   * CORS is deliberately NOT mounted here: the composed app registers
   * `previewLibsCors` for this path before the global policy
   * (`src/routes/index.ts`), and that listener-level mount is the one that
   * answers the sandbox's opaque-origin preflight. A second mount inside this
   * sub-app would be dead in production and misleading about ownership.
   */
  app.get("/preview-libs/:file{.+}", async (c) => {
    // Hono decodes the parameter; the safe-name predicate then rejects anything
    // that is not one flat file name, so a decoded "../" can never reach a join.
    const requested = c.req.param("file");
    if (!requested || !isSafePreviewLibFileName(requested)) return previewLibNotFound(c);

    const manifest = await readPreviewLibsManifest(previewLibsDir);
    if (!manifest) return previewLibsUnavailable(c);
    if (!allowedPreviewLibFiles(manifest).has(requested)) return previewLibNotFound(c);

    const root = path.resolve(previewLibsDir);
    const filePath = path.resolve(root, requested);
    if (path.dirname(filePath) !== root) return previewLibNotFound(c);

    const file = Bun.file(filePath);
    // The manifest and the directory can disagree only while a rebuild is
    // running; that is the same "not available" state, not a client error.
    if (!(await file.exists())) return previewLibsUnavailable(c);
    if (file.size > PREVIEW_LIBS_MAX_FILE_BYTES) {
      logger.error("workbench", "workbench.preview_lib_too_large", { bytes: file.size });
      return c.json({ error: "preview_lib_too_large" }, 500);
    }

    const isManifest = requested === PREVIEW_LIBS_MANIFEST_NAME;
    return c.body(file.stream(), 200, {
      "Content-Type": isManifest
        ? "application/json; charset=utf-8"
        : "text/javascript; charset=utf-8",
      "Cache-Control": isManifest
        ? PREVIEW_LIBS_REVALIDATE_CACHE_CONTROL
        : PREVIEW_LIBS_IMMUTABLE_CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
  });

  return app;
}

const app = createWorkbenchApp();
export default app;
