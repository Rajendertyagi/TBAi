/**
 * Top-level workspace context identity.
 *
 * The dual-level tab contract has exactly one top strip: project names plus ONE
 * `Chats` entry. Each entry is a whole workspace context with its own Dockview
 * layout, its own draft and its own remembered active chat:
 *
 *   - `chats`      - every standalone conversation, plus the standalone draft;
 *   - `project:<folderId>` - one registered project folder.
 *
 * The key is window-local navigation identity. It is never persisted in
 * SQLite and never written to shared preferences; the folder id inside it is
 * the canonical server-side project identity.
 */
import type { ConversationRow } from "../../chat/state/conversationExistence";

export const CHATS_CONTEXT = "chats";
const PROJECT_PREFIX = "project:";

/** Context key of a project folder. */
export function projectContext(folderId: string): string {
  return `${PROJECT_PREFIX}${folderId}`;
}

/** Whether this key names a project context. */
export function isProjectContext(contextKey: string): boolean {
  return contextKey.startsWith(PROJECT_PREFIX);
}

/** Folder id of a project context, or null for `chats`. */
export function folderIdOfContext(contextKey: string): string | null {
  return isProjectContext(contextKey) ? contextKey.slice(PROJECT_PREFIX.length) : null;
}

/** Welcome-scope projection of a context (draft creation scope). */
export function scopeForContext(contextKey: string): {
  mode: "simple" | "project";
  folderId: string | null;
} {
  const folderId = folderIdOfContext(contextKey);
  return folderId ? { mode: "project", folderId } : { mode: "simple", folderId: null };
}

/**
 * The context a conversation row belongs to. The discriminator is
 * `workspaceMode`, never folder-id nullability: a simple chat also carries a
 * hidden per-chat folder id.
 */
export function contextForConversation(
  row: Pick<ConversationRow, "workspaceMode" | "workspaceFolderId">,
): string {
  if (row.workspaceMode === "project" && row.workspaceFolderId) {
    return projectContext(row.workspaceFolderId);
  }
  return CHATS_CONTEXT;
}

/** Human label for a context in logs/tests (never user-facing copy). */
export function contextLabel(contextKey: string, projectName?: string | null): string {
  if (!isProjectContext(contextKey)) return "Chats";
  return projectName || `Project ${folderIdOfContext(contextKey) ?? "?"}`;
}

/** Stored strip selection (`null` = Chats) to a context key. */
export function contextFromStored(stored: string | null): string {
  return stored ?? CHATS_CONTEXT;
}

/**
 * Whether a tab belongs to a workspace context, for shortcut cycling and
 * close-neighbour selection. ONE predicate for both, so they can never
 * disagree:
 *
 * - a KNOWN placement decides (`placed === contextKey`);
 * - an UNKNOWN placement fails closed - the tab is not a candidate - EXCEPT
 *   the active tab, which is by definition the one being displayed.
 *
 * Unknown placement therefore can never make a shortcut or a close jump
 * across a project boundary; it only becomes reachable once its metadata
 * probe resolves and placement is recorded.
 */
export function tabBelongsToContext(input: {
  placedContextId: string | undefined;
  contextKey: string;
  isActive: boolean;
}): boolean {
  if (input.placedContextId !== undefined) return input.placedContextId === input.contextKey;
  return input.isActive;
}

/**
 * Live Dockview tab-order providers, one per mounted workspace context.
 *
 * Dockview is the sole visual tab-order authority: a drag reorder is
 * window-local layout state, never written to shared membership. Keyboard
 * cycling reads the displayed context's provider so Ctrl+Tab/Ctrl+1..9 follow
 * what the user sees. This is a live view, not duplicated state: providers
 * read the mounted Dockview API on every call and are cleared on unmount.
 */
const tabOrderProviders = new Map<string, () => readonly string[]>();

/** Register (or replace) a context's live tab-order provider. */
export function registerContextTabOrderProvider(
  contextKey: string,
  provider: () => readonly string[],
): void {
  tabOrderProviders.set(contextKey, provider);
}

/** Drop a context's provider (only when it is still the registered one). */
export function unregisterContextTabOrderProvider(
  contextKey: string,
  provider?: () => readonly string[],
): void {
  if (provider && tabOrderProviders.get(contextKey) !== provider) return;
  tabOrderProviders.delete(contextKey);
}

/** Canonical tab keys in Dockview visual order, or undefined when unavailable. */
export function getContextTabOrder(contextKey: string): readonly string[] | undefined {
  return tabOrderProviders.get(contextKey)?.();
}

/** Context key to the stored strip selection (`Chats` is stored as null). */
export function storedFromContext(contextKey: string | null): string | null {
  return !contextKey || contextKey === CHATS_CONTEXT ? null : contextKey;
}

/**
 * The displayed context: derived from the active conversation when its row is
 * known, else the stored window-local selection, else `Chats`.
 */
export function deriveDisplayedContext(
  activeProbe:
    | { status: "exists"; data: Pick<ConversationRow, "workspaceMode" | "workspaceFolderId"> }
    | { status: "gone"; data: null }
    | { status: "unknown"; data: null }
    | undefined,
  storedActiveContextId: string | null,
): string {
  const derived =
    activeProbe?.status === "exists" ? contextForConversation(activeProbe.data) : undefined;
  return derived ?? storedActiveContextId ?? CHATS_CONTEXT;
}
