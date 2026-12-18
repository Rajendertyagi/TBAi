/**
 * Read-only workspace scope resolution for the workbench.
 *
 * Two answers, both derived only from persisted identity:
 *
 *   resolveWorkspaceScopeRef(conversationId) -> WorkspaceRef
 *   resolveWorkspaceRoot(ref)                -> the canonical root directory
 *
 * This resolver is DELIBERATELY separate from `resolveConversationWorkspace`:
 * that function is the mutating path every tool/filesystem consumer uses (it
 * creates a simple chat's scratch dir and migrates legacy layouts), while the
 * workbench only needs to know where a scope IS. A simple chat whose scratch
 * directory is gone is an unavailable workspace here - never a mkdir.
 *
 * Hard rules, enforced by construction and by tests:
 * - never call `getWorkspaceDir()` and never fall back to the global default
 *   workspace: the root always comes from the conversation's bound folder;
 * - never write to disk or the database (`fs.statSync` is the only fs call);
 * - the root is for internal server use only - callers (the route) must never
 *   return an absolute path to the renderer.
 */
import fs from "node:fs";
import { conversationService } from "../storage";
import { folderService } from "../folders";
import { canonicalizeRoot } from "../tools";
import type { Conversation, Folder } from "../../types";
import type { WorkspaceRef } from "../../shared/workspaceRef";

/**
 * Structured scope failures. Each one is an explicit state, never a silent
 * switch to another directory:
 * - `conversation_missing`  - no conversation row for the id (or it has no bound workspace);
 * - `folder_missing`        - the conversation's folder row is gone or soft-deleted;
 * - `folder_unavailable`    - the folder exists but its directory is not on disk.
 */
export type WorkbenchScopeErrorCode =
  | "conversation_missing"
  | "folder_missing"
  | "folder_unavailable";

/** Typed scope failure carrying the stable scope key for logs. */
export class WorkbenchScopeError extends Error {
  constructor(
    readonly code: WorkbenchScopeErrorCode,
    /** `project:<folderId>` / `conversation:<conversationId>` - safe to log. */
    readonly scopeKey: string,
    message: string,
  ) {
    super(message);
    this.name = "WorkbenchScopeError";
  }
}

/** The resolved scope: the ref plus the workspace kind it denotes. */
export interface ResolvedWorkspaceScope {
  ref: WorkspaceRef;
  /**
   * `project` for a registered project folder, `conversation` for a simple
   * chat's private scratch workspace. Mirrors `ref.kind` and is spelled out so
   * responses do not depend on the client re-deriving it.
   */
  workspaceKind: WorkspaceRef["kind"];
}

/** Stable, path-free key for a ref (log lines and store buckets). */
export function workspaceRefKey(ref: WorkspaceRef): string {
  return ref.kind === "project" ? `project:${ref.folderId}` : `conversation:${ref.conversationId}`;
}

/** User-facing message per failure code. Never contains a path or a folder name. */
const SCOPE_ERROR_MESSAGES: Record<WorkbenchScopeErrorCode, string> = {
  conversation_missing: "Conversation not found",
  folder_missing: "Workspace folder not found",
  folder_unavailable: "Workspace folder is unavailable",
};

function scopeError(code: WorkbenchScopeErrorCode, scopeKey: string): WorkbenchScopeError {
  return new WorkbenchScopeError(code, scopeKey, SCOPE_ERROR_MESSAGES[code]);
}

/** Load the conversation row, or fail with `conversation_missing`. */
async function loadConversation(conversationId: string): Promise<Conversation> {
  const conversation = await conversationService.get(conversationId);
  if (!conversation) {
    throw scopeError("conversation_missing", `conversation:${conversationId}`);
  }
  return conversation;
}

/** Load the non-deleted folder bound to a conversation, or fail with `folder_missing`. */
async function loadBoundFolder(
  conversation: Conversation,
  scopeKey: string,
): Promise<{ folder: Folder; folderId: string }> {
  const folderId = conversation.workspaceFolderId;
  if (!folderId) {
    // Every conversation gets a folder at creation; a row without one is legacy
    // or corrupt. The workbench cannot invent one (that would be a write), so
    // the identity is reported missing instead.
    throw scopeError("conversation_missing", scopeKey);
  }
  const folder = await folderService.get(folderId);
  if (!folder) throw scopeError("folder_missing", scopeKey);
  return { folder, folderId };
}

/**
 * Resolve the canonical workbench/browser scope for a conversation.
 *
 * A project chat resolves to its registered project folder
 * (`{ kind: "project", folderId }`) so sibling chats in one project share a
 * scope; a simple chat resolves to itself (`{ kind: "conversation",
 * conversationId }`) so it never shares state. Reads only; throws
 * `WorkbenchScopeError` for `conversation_missing` / `folder_missing`.
 */
export async function resolveWorkspaceScopeRef(
  conversationId: string,
): Promise<ResolvedWorkspaceScope> {
  const conversation = await loadConversation(conversationId);
  const { folderId } = await loadBoundFolder(conversation, `conversation:${conversationId}`);

  const ref: WorkspaceRef =
    conversation.workspaceMode === "project"
      ? { kind: "project", folderId }
      : { kind: "conversation", conversationId };
  return { ref, workspaceKind: ref.kind };
}

/**
 * Resolve the canonical root directory for a workspace ref, server-side only.
 *
 * Project refs resolve to the registered folder's root; conversation refs to
 * that simple chat's scratch root WITHOUT creating it. The directory must
 * already exist - a missing one is `folder_unavailable`, never a mkdir and
 * never a fallback to the global default workspace. Throws
 * `WorkbenchScopeError`; the result must not be returned to the renderer.
 *
 * A ref may only address its own kind of workspace (§2.3.1): a project ref
 * pointing at a chat-kind folder is `folder_missing`, and a literal
 * conversation ref for a project chat (or for a conversation whose folder is
 * not a chat folder) is rejected instead of resolving a second identity.
 */
export async function resolveWorkspaceRoot(ref: WorkspaceRef): Promise<string> {
  const scopeKey = workspaceRefKey(ref);
  if (ref.kind === "project") {
    const folder = await folderService.get(ref.folderId);
    // A chat-kind folder is one simple chat's private scratch workspace: a
    // project ref must never address it (cross-kind smuggling).
    if (!folder || folder.kind === "chat") throw scopeError("folder_missing", scopeKey);
    return requireRoot(folder.path, scopeKey);
  }

  const conversation = await loadConversation(ref.conversationId);
  // A project chat's canonical scope is its project folder (§2.3.1): a
  // literal conversation ref would give it a second, unshared identity.
  if (conversation.workspaceMode === "project") {
    throw scopeError("conversation_missing", scopeKey);
  }
  const { folder } = await loadBoundFolder(conversation, scopeKey);
  // ...and a simple chat's bound folder is always its hidden chat workspace.
  if (folder.kind !== "chat") throw scopeError("folder_missing", scopeKey);
  return requireRoot(folder.path, scopeKey);
}

/**
 * Whether a ref's root is currently on disk. `false` only for
 * `folder_unavailable`; every other failure is rethrown, because "the identity
 * is gone" is not the same answer as "the directory is missing".
 */
export async function isWorkspaceRootAvailable(ref: WorkspaceRef): Promise<boolean> {
  try {
    await resolveWorkspaceRoot(ref);
    return true;
  } catch (error) {
    if (error instanceof WorkbenchScopeError && error.code === "folder_unavailable") return false;
    throw error;
  }
}

/** The canonical form of a bound folder path, proven to be an existing directory. */
function requireRoot(folderPath: string, scopeKey: string): string {
  const root = canonicalizeRoot(folderPath);
  let isDir = false;
  try {
    isDir = fs.statSync(root).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) throw scopeError("folder_unavailable", scopeKey);
  return root;
}
