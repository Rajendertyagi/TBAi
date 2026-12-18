import { useEffect, useState } from "react";
import type { WorkspaceRef } from "@shared/workspaceRef";
import { NEW_DRAFT_TAB_ID, parseTabKey, useChatTabsStore } from "../../chat/state/chatTabs";
import { probeConversation } from "../../chat/state/conversationExistence";
import { useFoldersStore } from "../../folders/state/foldersStore";
import { rightPanelConfig } from "../config";
import { useRightPanelStore } from "./rightPanelStore";
import { workspaceRefFromConversation, workspaceRefKey } from "./scopeRef";

/**
 * The scope the ACTIVE chat resolves to - four states, because "not known yet"
 * and "no chat" are different answers:
 *
 * - `project` - the active conversation belongs to a registered project
 *   folder, so it resolves to `{ kind: "project", folderId }`. Every chat in
 *   that project shares the scope.
 * - `conversation` - a simple chat resolves to `{ kind: "conversation",
 *   conversationId }`; it never shares state with another simple chat.
 * - `none` - there is no active conversation, the active tab is the NEW draft,
 *   or the server CONFIRMED the conversation is gone (404).
 * - `pending` - a conversation ref exists and its probe has not produced a
 *   confirmed answer: in flight, or every attempt came back `unknown` (5xx,
 *   transport failure, abort, unreadable body). Rendering "none" here would
 *   present a fetch failure as an authoritative empty answer.
 *
 * Resolution uses the existing stores only - never a second project registry:
 * `chatTabs.localActiveKey` names the conversation, `probeConversation` is the
 * one-request read carrying `workspaceMode`/`workspaceFolderId`, and
 * `foldersStore` supplies the display name/colour.
 */
export type ActiveWorkbenchScope =
  | {
      kind: "project";
      ref: Extract<WorkspaceRef, { kind: "project" }>;
      folderId: string;
      /** Folder alias when set, else its name, else a neutral fallback. */
      name: string;
      /** The folder's stored palette colour, or null while it is unknown. */
      color: string | null;
    }
  | {
      kind: "conversation";
      ref: Extract<WorkspaceRef, { kind: "conversation" }>;
      conversationId: string;
    }
  | { kind: "none" }
  | { kind: "pending" };

/** The ref a resolved scope names, or null for `none`/`pending`. */
export function scopeRefOf(scope: ActiveWorkbenchScope): WorkspaceRef | null {
  return scope.kind === "project" || scope.kind === "conversation" ? scope.ref : null;
}

/** The stable store key of a resolved scope, or null for `none`/`pending`. */
export function scopeKeyOf(scope: ActiveWorkbenchScope): string | null {
  const ref = scopeRefOf(scope);
  return ref ? workspaceRefKey(ref) : null;
}

/** User-facing label for the scope pill. */
export function scopeLabel(scope: ActiveWorkbenchScope): string {
  switch (scope.kind) {
    case "project":
      return scope.name;
    case "conversation":
      return rightPanelConfig.copy.conversationScope;
    case "none":
      return rightPanelConfig.copy.noScope;
    case "pending":
      return rightPanelConfig.copy.resolvingScope;
  }
}

interface ResolvedScope {
  ref: string;
  /** The resolved workspace ref, or null when the server confirmed it gone. */
  workspaceRef: WorkspaceRef | null;
}

/**
 * Backoff before each retry of an `unknown` probe. `unknown` covers 5xx,
 * transport failure, abort and unreadable bodies (`conversationExistence.ts`) -
 * none of them is evidence that the row is absent, so the scope must not fall
 * back to `none` on them. After the last delay the scope stays pending; the
 * probe runs again on the next mount or conversation change.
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
          // Confirmed 404: the row is proven missing. Drop only that simple
          // chat's own bucket (a project bucket is shared with its siblings
          // and is never touched by one conversation's disappearance).
          useRightPanelStore.getState().pruneConversationScope(conversationRef);
          setResolved({ ref: conversationRef, workspaceRef: null });
          return;
        }
        setResolved({
          ref: conversationRef,
          workspaceRef: workspaceRefFromConversation(conversationRef, probe.data),
        });
      });
    };

    attempt(0);
    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [conversationRef]);

  if (!conversationRef) return { kind: "none" };
  // Pending: the probe for THIS ref has not answered yet. A resolution for a
  // different ref is stale and must not be shown for this one.
  if (!resolved || resolved.ref !== conversationRef) return { kind: "pending" };
  if (!resolved.workspaceRef) return { kind: "none" };

  const ref = resolved.workspaceRef;
  if (ref.kind === "project") {
    const folder = folders.find((f) => f.id === ref.folderId);
    return {
      kind: "project",
      ref,
      folderId: ref.folderId,
      name: folder?.alias || folder?.name || rightPanelConfig.copy.projectFallback,
      color: folder?.color ?? null,
    };
  }
  return { kind: "conversation", ref, conversationId: ref.conversationId };
}

/**
 * The scope actually DISPLAYED by the workbench: the pinned ref when one is
 * set, else the active chat's scope. Pinning only changes what is displayed -
 * every scope keeps its own bucket and tabs.
 */
export function useDisplayedWorkbenchScope(): { scope: ActiveWorkbenchScope; pinned: boolean } {
  const pinnedRef = useRightPanelStore((s) => s.pinnedScopeRef);
  const folders = useFoldersStore((s) => s.folders);
  const active = useActiveWorkbenchScope();

  if (!pinnedRef) return { scope: active, pinned: false };
  if (pinnedRef.kind === "project") {
    const folder = folders.find((f) => f.id === pinnedRef.folderId);
    return {
      pinned: true,
      scope: {
        kind: "project",
        ref: pinnedRef,
        folderId: pinnedRef.folderId,
        name: folder?.alias || folder?.name || rightPanelConfig.copy.projectFallback,
        color: folder?.color ?? null,
      },
    };
  }
  return {
    pinned: true,
    scope: {
      kind: "conversation",
      ref: pinnedRef,
      conversationId: pinnedRef.conversationId,
    },
  };
}

/**
 * CONFIRMED-ONLY project pruning: once the registered-folder registry has
 * loaded an authoritative list, project scopes it no longer contains are
 * removed (and a stale project pin is cleared). A failed or unloaded folder
 * list never reaches this effect, so unknown/network state prunes nothing.
 */
export function useWorkbenchScopePruning(): void {
  const foldersLoaded = useFoldersStore((s) => s.foldersLoaded);
  const folders = useFoldersStore((s) => s.folders);
  useEffect(() => {
    if (!foldersLoaded) return;
    useRightPanelStore.getState().pruneProjectScopes(folders.map((folder) => folder.id));
  }, [foldersLoaded, folders]);
}
