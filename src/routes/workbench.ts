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
 */
import { Hono } from "hono";
import { logger } from "../lib/logger";
import {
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
import { screenshotStore } from "../services/browser/screenshots";
import { storageError } from "./shared";

const app = new Hono();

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

export default app;
