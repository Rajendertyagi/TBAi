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
 * - `pending` - a conversation ref exists and its probe has not produced a
 *   CONFIRMED answer yet: it is still in flight, or every attempt came back
 *   `unknown` (5xx, transport failure, abort, unreadable body). Rendering
 *   "Global" here would mislabel every project chat for one round trip after
 *   each switch - and worse, it would present a fetch failure as an
 *   authoritative empty answer. The pill shows a neutral loading state instead.
 *   A previously resolved scope for the SAME ref is kept while it re-resolves.
 * - `global` - no active conversation, a draft, a conversation the server
 *   confirmed is a simple chat, or one the server confirmed is gone (404).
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

/**
 * Backoff before each retry of an `unknown` probe. `unknown` covers 5xx,
 * transport failure, abort and unreadable bodies (`conversationExistence.ts`) -
 * none of them is evidence that the row is absent, so the scope must not fall
 * back to "Global" on them. After the last delay the scope simply stays
 * pending; the probe runs again on the next mount or conversation change.
 */
export const PROBE_RETRY_DELAYS_MS: readonly number[] = [400, 1_000, 2_500];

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
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    // Bounded: at most one attempt per entry in PROBE_RETRY_DELAYS_MS plus the
    // initial one. `unknown` never resolves the scope; only `exists` and `gone`
    // are confirmed answers. Each retry is cancelled with the effect, so a ref
    // change or unmount stops the chain.
    const attempt = (retryIndex: number): void => {
      void probeConversation(conversationRef).then((probe) => {
        if (cancelled) return;
        if (probe.status === "unknown") {
          const delay = PROBE_RETRY_DELAYS_MS[retryIndex];
          if (delay !== undefined) {
            retryTimer = setTimeout(() => attempt(retryIndex + 1), delay);
          }
          return;
        }
        if (probe.status === "gone") {
          // Confirmed 404: the row is proven missing, so Global is truthful.
          setResolved({ ref: conversationRef, folderId: null });
          return;
        }
        const { workspaceMode, workspaceFolderId } = probe.data;
        setResolved({
          ref: conversationRef,
          folderId: workspaceMode === "project" ? (workspaceFolderId ?? null) : null,
        });
      });
    };

    attempt(0);
    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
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
