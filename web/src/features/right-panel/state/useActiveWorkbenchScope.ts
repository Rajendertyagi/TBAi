import { useEffect, useState } from "react";
import { NEW_DRAFT_TAB_ID, parseTabKey, useChatTabsStore } from "../../chat/state/chatTabs";
import { probeConversation } from "../../chat/state/conversationExistence";
import { useFoldersStore } from "../../folders/state/foldersStore";
import { rightPanelConfig } from "../config";

/**
 * The project the workbench is currently scoped to, resolved from the ACTIVE
 * conversation through existing stores - no second project registry:
 *
 * - `chatTabs.localActiveKey` names the active conversation (Direct or OpenCode).
 * - `probeConversation` is the existing one-request conversation read; it
 *   carries `workspaceMode` / `workspaceFolderId`.
 * - `foldersStore` is the existing registered-folder registry, used for the
 *   display name and colour.
 *
 * Three states, because "not known yet" is not "Global":
 *
 * - `pending` - a conversation ref exists and its probe has not answered yet.
 *   Rendering "Global" here would mislabel every project chat for one round
 *   trip after each switch, so the pill shows a neutral loading state instead.
 *   A previously resolved scope for the SAME ref is kept while it re-resolves.
 * - `global` - no active conversation, a draft, or a conversation the server
 *   says is a simple chat.
 * - `project` - the conversation belongs to a registered folder.
 */
export type ActiveWorkbenchScope =
  | { kind: "global" }
  | { kind: "pending" }
  | {
      kind: "project";
      folderId: string;
      /** Folder alias when set, else its name, else a neutral fallback. */
      name: string;
      /** The folder's stored palette colour, or null while it is unknown. */
      color: string | null;
    };

interface ResolvedScope {
  ref: string;
  /** Registered folder id, or null when the conversation has no project scope. */
  folderId: string | null;
}

export function useActiveWorkbenchScope(): ActiveWorkbenchScope {
  const localActiveKey = useChatTabsStore((s) => s.localActiveKey);
  const folders = useFoldersStore((s) => s.folders);
  const ensureFoldersLoaded = useFoldersStore((s) => s.ensureFoldersLoaded);
  const [resolved, setResolved] = useState<ResolvedScope | null>(null);

  const parsed = localActiveKey ? parseTabKey(localActiveKey) : null;
  const conversationRef = parsed && parsed.ref !== NEW_DRAFT_TAB_ID ? parsed.ref : null;

  useEffect(() => {
    // A failed folder load must not break the pill: it degrades to the
    // fallback label instead of rejecting an unhandled promise.
    void ensureFoldersLoaded().catch(() => {});
  }, [ensureFoldersLoaded]);

  useEffect(() => {
    if (!conversationRef) return;
    let cancelled = false;
    void probeConversation(conversationRef).then((probe) => {
      if (cancelled) return;
      // A gone/unknown row cannot establish a project scope; it falls back to
      // Global exactly like the chat header's breadcrumb default. The probe is
      // retried on the next mount or ref change, never treated as authoritative.
      if (probe.status !== "exists") {
        setResolved({ ref: conversationRef, folderId: null });
        return;
      }
      const { workspaceMode, workspaceFolderId } = probe.data;
      setResolved({
        ref: conversationRef,
        folderId: workspaceMode === "project" ? (workspaceFolderId ?? null) : null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [conversationRef]);

  if (!conversationRef) return { kind: "global" };
  // Pending: the probe for THIS ref has not answered yet. A resolution for a
  // different ref is stale and must not be shown for this one.
  if (!resolved || resolved.ref !== conversationRef) return { kind: "pending" };
  if (!resolved.folderId) return { kind: "global" };

  const folder = folders.find((f) => f.id === resolved.folderId);
  return {
    kind: "project",
    folderId: resolved.folderId,
    name: folder?.alias || folder?.name || rightPanelConfig.copy.projectFallback,
    color: folder?.color ?? null,
  };
}
