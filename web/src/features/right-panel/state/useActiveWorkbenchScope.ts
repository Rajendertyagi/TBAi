import { useEffect, useState } from "react";
import type { WorkspaceRef } from "@shared/workspaceRef";
import { NEW_DRAFT_TAB_ID, parseTabKey, useChatTabsStore } from "../../chat/state/chatTabs";
import { probeConversation } from "../../chat/state/conversationExistence";
import { useFoldersStore } from "../../folders/state/foldersStore";
import { rightPanelConfig } from "../config";
import { useRightPanelStore } from "./rightPanelStore";
import { parseWorkspaceRefKey, workspaceRefFromConversation, workspaceRefKey } from "./scopeRef";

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
 * Conversation ids the workbench still holds state for - a stored bucket or
 * the pin - excluding the active conversation, whose own probe in
 * `useActiveWorkbenchScope` already prunes it. Sorted so the effect key is
 * stable regardless of object insertion order.
 */
function conversationSweepIds(
  scopes: Readonly<Record<string, unknown>>,
  pinned: WorkspaceRef | null,
  activeConversationRef: string | null,
): string[] {
  const ids = new Set<string>();
  for (const key of Object.keys(scopes)) {
    const ref = parseWorkspaceRefKey(key);
    if (ref?.kind === "conversation") ids.add(ref.conversationId);
  }
  if (pinned?.kind === "conversation") ids.add(pinned.conversationId);
  if (activeConversationRef) ids.delete(activeConversationRef);
  return [...ids].sort();
}

/**
 * CONFIRMED-ONLY pruning, independent of the active tab.
 *
 * - Project scopes: once the registered-folder registry has loaded an
 *   authoritative list, project scopes it no longer contains are removed (and
 *   a stale project pin cleared). A failed or unloaded folder list never
 *   reaches this effect, so unknown/network state prunes nothing.
 * - Conversation scopes: every conversation that is merely pinned or still
 *   has a stored bucket is probed with the same bounded retry/backoff. Only a
 *   confirmed 404 (`gone`) prunes; `unknown` (5xx, transport failure, abort,
 *   unreadable body) retries and then leaves the scope in place. Without this,
 *   a deleted conversation that was not the active tab survived every restart.
 */
export function useWorkbenchScopePruning(): void {
  const foldersLoaded = useFoldersStore((s) => s.foldersLoaded);
  const folders = useFoldersStore((s) => s.folders);
  const scopes = useRightPanelStore((s) => s.scopes);
  const pinnedScopeRef = useRightPanelStore((s) => s.pinnedScopeRef);
  const activeConversationRef = useChatTabsStore((s) => {
    const parsed = s.localActiveKey ? parseTabKey(s.localActiveKey) : null;
    return parsed && parsed.ref !== NEW_DRAFT_TAB_ID ? parsed.ref : null;
  });
  const sweepKey = conversationSweepIds(scopes, pinnedScopeRef, activeConversationRef).join("\n");

  useEffect(() => {
    if (!foldersLoaded) return;
    useRightPanelStore.getState().pruneProjectScopes(folders.map((folder) => folder.id));
  }, [foldersLoaded, folders]);

  useEffect(() => {
    if (!sweepKey) return;
    let cancelled = false;
    const retryTimers = new Set<ReturnType<typeof setTimeout>>();

    const attempt = (id: string, retryIndex: number): void => {
      void probeConversation(id).then((probe) => {
        if (cancelled) return;
        if (probe.status === "unknown") {
          const delay = PROBE_RETRY_DELAYS_MS[retryIndex];
          if (delay !== undefined) {
            const timer = setTimeout(() => {
              retryTimers.delete(timer);
              attempt(id, retryIndex + 1);
            }, delay);
            retryTimers.add(timer);
          }
          return;
        }
        // Confirmed 404 only: an existing row keeps its bucket and pin.
        if (probe.status === "gone") {
          useRightPanelStore.getState().pruneConversationScope(id);
        }
      });
    };

    for (const id of sweepKey.split("\n")) attempt(id, 0);
    return () => {
      cancelled = true;
      for (const timer of retryTimers) clearTimeout(timer);
      retryTimers.clear();
    };
  }, [sweepKey]);
}
