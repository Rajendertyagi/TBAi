import { logger } from "@/lib/logger";
import { apiFetch } from "@/lib/platform";

export interface RenameConversationOptions {
  title: string;
}

export interface SetConversationStatusOptions {
  status: "regular" | "archived";
}

type MutationReason = "message" | "metadata";
type MutationListener = (reason: MutationReason) => void;
const mutationListeners = new Set<MutationListener>();

/**
 * Subscribe to conversation mutations. `message` means a message was persisted
 * (scope metadata cannot have changed); `metadata` means a row's own fields
 * (title, status, workspace binding) changed. Consumers that only need scope
 * metadata must ignore `message`.
 */
export function subscribeConversationMutations(listener: MutationListener): () => void {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

/**
 * Emit an invalidation event across the application. Defaults to `message`:
 * the common caller is message persistence.
 */
export function notifyConversationMutations(reason: MutationReason = "message"): void {
  mutationListeners.forEach((listener) => {
    try {
      listener(reason);
    } catch (err) {
      logger.debug("chat", "conversation_mutation_listener_failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

/**
 * Domain operation for renaming a conversation.
 * Issues a PATCH request to /api/conversations/:id.
 */
export async function renameConversation(conversationId: string, title: string): Promise<void> {
  const cleanTitle = title.trim();
  if (!cleanTitle) {
    throw new Error("Title cannot be empty");
  }

  const res = await apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: cleanTitle }),
  });

  if (!res.ok) {
    logger.debug("chat", "rename_conversation_failed", {
      conversationId,
      status: res.status,
    });
    throw new Error(`Failed to rename conversation (${res.status})`);
  }

  notifyConversationMutations("metadata");
}

/** Where a conversation can be reassigned to (R2g). */
export type ConversationWorkspaceTarget =
  | { kind: "project"; folderId: string }
  | { kind: "simple" };

/**
 * Domain operation for reassigning a conversation's workspace binding (R2g):
 * move a standalone chat into a project, move a project chat to another
 * project, or return it to standalone `Chats`. Issues a PATCH request to
 * /api/conversations/:id; the backend validates the effective state (a live,
 * non-chat folder for project targets) and clears the folder for simple ones.
 *
 * Callers own the safety guards (not open in this window, not running) - this
 * operation only performs the validated server change and notifies metadata
 * listeners so probe caches refresh.
 */
export async function reassignConversationWorkspace(
  conversationId: string,
  target: ConversationWorkspaceTarget,
): Promise<void> {
  const res = await apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(
      target.kind === "project"
        ? { workspaceMode: "project", workspaceFolderId: target.folderId }
        : { workspaceMode: "simple", workspaceFolderId: null },
    ),
  });

  if (!res.ok) {
    logger.debug("chat", "reassign_conversation_failed", {
      conversationId,
      status: res.status,
    });
    throw new Error(`Failed to move conversation (${res.status})`);
  }

  notifyConversationMutations("metadata");
}

/**
 * Domain operation for updating conversation status (regular vs archived).
 * Issues a PATCH request to /api/conversations/:id.
 */
export async function setConversationStatus(
  conversationId: string,
  status: "regular" | "archived",
): Promise<void> {
  const res = await apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });

  if (!res.ok) {
    logger.debug("chat", "set_conversation_status_failed", {
      conversationId,
      status: res.status,
    });
    throw new Error(`Failed to update conversation status (${res.status})`);
  }

  notifyConversationMutations("metadata");
}
