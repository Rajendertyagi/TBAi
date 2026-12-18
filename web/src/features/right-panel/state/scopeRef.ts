import type { WorkspaceRef } from "@shared/workspaceRef";

/**
 * Frontend guards and stable keys for `WorkspaceRef`.
 *
 * `WorkspaceRef` itself has ONE definition, in `src/shared/workspaceRef.ts`,
 * shared with the Hono boundary. This module only adds the pieces the browser
 * needs: an unknown-value parser for persisted/foreign data and the stable scope
 * key used as the right-panel store's bucket name.
 *
 * The key format mirrors the backend's `workspaceRefKey`
 * (`src/services/workbench/scopeResolver.ts`): `project:<folderId>` /
 * `conversation:<conversationId>`. It is an identity string, never a path, and
 * is safe to log.
 */

/** Narrow an unknown value to a project ref. */
export function isProjectRef(value: unknown): value is { kind: "project"; folderId: string } {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.kind === "project" && typeof record.folderId === "string" && record.folderId !== "";
}

/** Narrow an unknown value to a conversation ref. */
export function isConversationRef(
  value: unknown,
): value is { kind: "conversation"; conversationId: string } {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.kind === "conversation" &&
    typeof record.conversationId === "string" &&
    record.conversationId !== ""
  );
}

/**
 * Parse an unknown value (persisted payload, HTTP body) into a `WorkspaceRef`.
 * Only the recognized fields are projected onto the result, so an unknown
 * extra field is dropped rather than carried, and a malformed value is
 * rejected instead of reinterpreted.
 */
export function parseWorkspaceRef(value: unknown): WorkspaceRef | null {
  if (isProjectRef(value)) return { kind: "project", folderId: value.folderId };
  if (isConversationRef(value)) {
    return { kind: "conversation", conversationId: value.conversationId };
  }
  return null;
}

/** Stable scope key for a ref (store bucket name, log id). Never a path. */
export function workspaceRefKey(ref: WorkspaceRef): string {
  return ref.kind === "project" ? `project:${ref.folderId}` : `conversation:${ref.conversationId}`;
}

/** Parse a stable scope key back into a ref, or null. */
export function parseWorkspaceRefKey(key: string): WorkspaceRef | null {
  if (key.startsWith("project:")) {
    const folderId = key.slice("project:".length);
    return folderId ? { kind: "project", folderId } : null;
  }
  if (key.startsWith("conversation:")) {
    const conversationId = key.slice("conversation:".length);
    return conversationId ? { kind: "conversation", conversationId } : null;
  }
  return null;
}

/**
 * The canonical scope ref for a conversation row's workspace fields.
 *
 * This is the frontend mirror of the server's `resolveWorkspaceScopeRef`
 * (`src/services/workbench/scopeResolver.ts`) - project chats resolve to their
 * registered folder so sibling chats share one scope; every other chat resolves
 * to itself. It is used only to decide WHO a chat-originated action belongs to;
 * the authoritative project/availability answer still comes from the backend.
 */
export function workspaceRefFromConversation(
  conversationId: string,
  row: { workspaceMode?: string | null; workspaceFolderId?: string | null },
): WorkspaceRef {
  if (row.workspaceMode === "project" && row.workspaceFolderId) {
    return { kind: "project", folderId: row.workspaceFolderId };
  }
  return { kind: "conversation", conversationId };
}

/**
 * Normalize an http(s) URL for tab identity/dedupe.
 *
 * Only http and https are accepted - the same URL policy the Browser will
 * enforce when it is real (no `file:`, no custom schemes). The URL parser
 * lowercases the host, drops default ports and resolves the path, so
 * `http://Example.com` and `http://example.com/` are one tab.
 * Returns null for an unparseable or disallowed URL.
 */
export function normalizeBrowserUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return parsed.href;
}
