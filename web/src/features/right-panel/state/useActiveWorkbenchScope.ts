import { useEffect, useState } from "react";
import type { WorkspaceRef } from "@shared/workspaceRef";
import { apiFetch } from "../../../lib/platform";
import { NEW_DRAFT_TAB_ID, parseTabKey, useChatTabsStore } from "../../chat/state/chatTabs";
import { probeConversation } from "../../chat/state/conversationExistence";
import { useFoldersStore } from "../../folders/state/foldersStore";
import { useContextTabsStore } from "../../workspace/state/contextTabsStore";
import { folderIdOfContext } from "../../workspace/state/workspaceContext";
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
 * - `none` - under `Chats` with no active conversation, or when the server
 *   CONFIRMED the conversation is gone (404). A SELECTED project context is
 *   never `none`: it resolves to the project even with zero chats or a draft.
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
  const activeContextId = useContextTabsStore((s) => s.activeContextId);
  const [resolved, setResolved] = useState<ResolvedScope | null>(null);

  const parsed = localActiveKey ? parseTabKey(localActiveKey) : null;
  const conversationRef = parsed && parsed.ref !== NEW_DRAFT_TAB_ID ? parsed.ref : null;
  // The selected PROJECT context is a real workbench owner even before it has
  // a chat: a registered project with zero chats, or its unsent draft, shares
  // the project's scope. `Chats` has no project, so it resolves through the
  // active standalone conversation only.
  const activeContextFolderId = folderIdOfContext(activeContextId ?? "");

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

  if (!conversationRef) {
    // No conversation is active: the SELECTED project context still owns the
    // workbench (zero chats, or an unsent draft). Under `Chats` there is no
    // project, so nothing is claimed until a standalone chat is active.
    if (!activeContextFolderId) return { kind: "none" };
    const folder = folders.find((entry) => entry.id === activeContextFolderId);
    const ref: Extract<WorkspaceRef, { kind: "project" }> = {
      kind: "project",
      folderId: activeContextFolderId,
    };
    return {
      kind: "project",
      ref,
      folderId: activeContextFolderId,
      name: folder?.alias || folder?.name || rightPanelConfig.copy.projectFallback,
      color: folder?.color ?? null,
    };
  }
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
  const scopes = useRightPanelStore((s) => s.scopes);
  const pinnedScopeRef = useRightPanelStore((s) => s.pinnedScopeRef);
  const activeConversationRef = useChatTabsStore((s) => {
    const parsed = s.localActiveKey ? parseTabKey(s.localActiveKey) : null;
    return parsed && parsed.ref !== NEW_DRAFT_TAB_ID ? parsed.ref : null;
  });
  const conversationSweep = conversationSweepIds(
    scopes,
    pinnedScopeRef,
    activeConversationRef,
  ).join("\n");
  const projectSweep = projectSweepIds(scopes, pinnedScopeRef).join("\n");

  useEffect(() => {
    if (!conversationSweep) return undefined;
    return sweepConfirmedGone(
      conversationSweep.split("\n"),
      async (id) => (await probeConversation(id)).status,
      (id) => useRightPanelStore.getState().pruneConversationScope(id),
    );
  }, [conversationSweep]);

  // Project scopes are pruned ONLY on a confirmed 404 from the folder registry -
  // never from an open-only list. "Remove from workspace" closes a folder
  // (is_open = 0); the folder and its saved workbench state must survive that,
  // and a network failure is not evidence of deletion.
  useEffect(() => {
    if (!projectSweep) return undefined;
    return sweepProjectScopes(projectSweep.split("\n"));
  }, [projectSweep]);
}

/**
 * Confirm-only project sweep.
 *
 * Each id is pruned INDIVIDUALLY on its own confirmed 404 (`pruneProjectScope`).
 * A snapshot call with the confirmed-existing set would also delete a scope
 * created after the sweep started, which is not a deletion.
 */
function sweepProjectScopes(ids: readonly string[]): () => void {
  let cancelled = false;
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();

  const attempt = (id: string, retryIndex: number): void => {
    void probeFolderExistence(id).then((verdict) => {
      if (cancelled) return;
      if (verdict === "unknown") {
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
      if (verdict === "gone") useRightPanelStore.getState().pruneProjectScope(id);
    });
  };

  for (const id of ids) attempt(id, 0);
  return () => {
    cancelled = true;
    for (const timer of retryTimers) clearTimeout(timer);
    retryTimers.clear();
  };
}

/**
 * Project scope ids the workbench still holds state for (stored buckets or the
 * pin), sorted for a stable effect key.
 */
function projectSweepIds(
  scopes: Readonly<Record<string, unknown>>,
  pinned: WorkspaceRef | null,
): string[] {
  const ids = new Set<string>();
  for (const key of Object.keys(scopes)) {
    const ref = parseWorkspaceRefKey(key);
    if (ref?.kind === "project") ids.add(ref.folderId);
  }
  if (pinned?.kind === "project") ids.add(pinned.folderId);
  return [...ids].sort();
}

/** Existence probe for one registered folder: 2xx exists, 404 confirmed gone. */
async function probeFolderExistence(folderId: string): Promise<ProbeVerdict> {
  try {
    const res = await apiFetch(`/api/folders/${encodeURIComponent(folderId)}`);
    if (res.ok) return "exists";
    if (res.status === 404) return "gone";
    return "unknown";
  } catch {
    return "unknown";
  }
}

type ProbeVerdict = "exists" | "gone" | "unknown";

/**
 * Bounded confirm-only sweep shared by the conversation and project halves.
 *
 * `unknown` (5xx, transport failure, abort, unreadable body) retries with the
 * documented backoff and then leaves the state in place: a fetch failure is
 * never an authoritative empty answer. Only a confirmed `gone` invokes
 * `onGone`. Returns the canceller for the effect cleanup.
 */
function sweepConfirmedGone(
  ids: readonly string[],
  probe: (id: string) => Promise<ProbeVerdict>,
  onGone: (id: string) => void,
): () => void {
  let cancelled = false;
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();

  const attempt = (id: string, retryIndex: number): void => {
    void probe(id).then((verdict) => {
      if (cancelled) return;
      if (verdict === "unknown") {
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
      if (verdict === "gone") onGone(id);
    });
  };

  for (const id of ids) attempt(id, 0);
  return () => {
    cancelled = true;
    for (const timer of retryTimers) clearTimeout(timer);
    retryTimers.clear();
  };
}
