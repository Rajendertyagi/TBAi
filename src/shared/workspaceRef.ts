/**
 * The canonical workspace identity shared by the backend boundary and the
 * frontend workbench guards.
 *
 * A `WorkspaceRef` names a workspace by IDENTITY only - a registered project
 * folder or a conversation - never by path. Absolute roots are resolved
 * server-side (`src/services/workbench/scopeResolver.ts`) and never handed to
 * the renderer, so no client can smuggle a filesystem path into a scope.
 *
 * Zero React, zero Node: this module is imported by both trees, so it holds
 * only the union and its guards.
 */

export type WorkspaceRef =
  | { kind: "project"; folderId: string }
  | { kind: "conversation"; conversationId: string };

/** Narrows a ref to the registered-project variant. */
export function isProjectWorkspaceRef(
  ref: WorkspaceRef,
): ref is Extract<WorkspaceRef, { kind: "project" }> {
  return ref.kind === "project";
}

/** Narrows a ref to the simple-chat conversation variant. */
export function isConversationWorkspaceRef(
  ref: WorkspaceRef,
): ref is Extract<WorkspaceRef, { kind: "conversation" }> {
  return ref.kind === "conversation";
}
