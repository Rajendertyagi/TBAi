import { create } from "zustand";
import { logger } from "../../../lib/logger";
import { ROUTES } from "../../../config/routes";
import { usePreferencesStore } from "../../preferences/state/preferencesStore";
import { PreferencesConflictError } from "../../preferences/api/preferences";
import type { SharedTabRef } from "../../preferences/state/types";
import { CHATS_CONTEXT, tabBelongsToContext } from "../../workspace/state/workspaceContext";
import { useContextTabsStore } from "../../workspace/state/contextTabsStore";
import { peekDraftOrigin } from "./materializeDraft";

export const NEW_DRAFT_TAB_ID = "new";
const DEFAULT_GROUP_ID = "main";

/** Context owning the draft composer currently displayed in this window. */
export function displayedContextKey(): string {
  return useContextTabsStore.getState().activeContextId ?? CHATS_CONTEXT;
}

/**
 * Shared tabs placed in the DISPLAYED workspace context, in membership order.
 * Closing a chat must never select a neighbour from another project, so this
 * uses the same fail-closed predicate as keyboard cycling
 * (`tabBelongsToContext`): a tab with unknown placement is a candidate only
 * when it is the active tab - and the active tab is the one being closed, so
 * neighbours are always confirmed members of this context.
 */
function displayedContextSharedTabs(
  sharedTabs: readonly SharedTabRef[],
  activeRef?: string | null,
): SharedTabRef[] {
  const contexts = useContextTabsStore.getState();
  const displayed = contexts.activeContextId ?? CHATS_CONTEXT;
  return sharedTabs.filter((tab) =>
    tabBelongsToContext({
      placedContextId: contexts.chatContextById[tab.ref],
      contextKey: displayed,
      isActive: tab.ref === activeRef,
    }),
  );
}

/** Stay in the displayed context by selecting (and creating) its draft. */
function selectDisplayedDraft(): void {
  const draft = useContextTabsStore.getState().ensureDraft(displayedContextKey());
  useChatTabsStore.setState({ hasLocalDraft: true, localActiveKey: draftKey(draft.draftId) });
}

/**
 * Unified tab model: chat threads and Code conversations live in one strip.
 * - Chat tab: `{ kind: "chat", ref: threadId | "new" }`, key `chat:<ref>`.
 * - Agent tab (OpenCode Code mode): `{ kind: "agent", ref: conversationId }`, key `agent:<ref>`.
 *
 * Shared workspace state (SQLite authoritative): ordered real-conversation
 * membership only (`sharedTabs` in preferences snapshot). No global active
 * pointer. Each window owns local active selection/route and local draft state.
 */
export interface Tab {
  key: string;
  kind: "chat" | "agent" | "draft";
  /** threadId for chat tabs; conversationId for agent tabs; draftId for draft tabs. */
  ref: string;
  /** Local presentation of a real conversation not in shared membership. */
  detached?: boolean;
}

export interface MembershipFailure {
  message: string;
  at: number;
}

export interface ChatTabsState {
  /** Per-window local active tab key (URL-authoritative via useWorkspaceFocusSync). */
  localActiveKey: string | undefined;
  /** Local draft tab is per-window and never shared. */
  hasLocalDraft: boolean;
  /** Real conversations presented locally but not in shared membership. */
  detachedRefs: Record<string, true>;
  /** Transient per-window shared-membership failures (survives navigation). */
  membershipFailures: Record<string, MembershipFailure>;
  /** Explicit closes suppress delayed/non-awaited shared adds (race protection). */
  suppressedDelayedAdds: Record<string, number>;
  groupId: string;

  /** Presentation-only: select/open locally. Never mutates shared membership. */
  presentChat: (threadId: string) => void;
  /** Presentation-only: select/open locally. Never mutates shared membership. */
  presentAgent: (conversationId: string) => void;
  /** Presentation-only: select/open a specific draft instance locally. */
  presentDraft: (draftId: string) => void;
  /** Local selection only. */
  selectLocal: (key: string) => void;
  /** Local draft open/select. */
  openNewDraft: () => void;
  /** Local draft resolution after materialization. No shared mutation. */
  resolveDraftId: (
    id: string,
    engine?: "direct" | "opencode",
    contextId?: string,
    draftId?: string,
  ) => void;
  /** Re-derive the displayed draft flag after a context switch. */
  syncDisplayedDraft: () => void;
  /** Explicit user close: shared membership removal (CAS) + local behavior. */
  requestSharedClose: (conversationId: string) => Promise<void>;
  /** Explicit user batch close: atomic shared mutation + local behavior. */
  requestSharedCloseBatch: (input: {
    mode: "others" | "right" | "all";
    anchorConversationId?: string;
  }) => Promise<void>;
  /** Explicit user reorder: shared mutation (CAS). */
  requestSharedReorder: (conversationId: string, toIndex: number) => Promise<void>;
  /** Explicit user open/add: shared mutation (CAS), then local selection. */
  requestSharedOpen: (conversationId: string, kind: "chat" | "agent") => Promise<void>;
  /**
   * Delayed/non-awaited shared add after materialization. Failure-isolated,
   * never recreates/resends. Stale 409 must NOT auto-retry with fresh revision.
   * Suppressed if user explicitly closed before commit.
   */
  requestDelayedSharedOpen: (conversationId: string, kind: "chat" | "agent") => void;
  /** Explicit retry of shared membership only (never materialize/resend). */
  retrySharedOpen: (conversationId: string, kind: "chat" | "agent") => Promise<void>;
  /** Clear a transient membership failure after success or explicit dismiss. */
  clearMembershipFailure: (conversationId: string) => void;
  /** Mark a conversation detached locally (remote close / not in shared membership). */
  markDetached: (conversationId: string) => void;
  /** Remove local detached marker (e.g. after explicit shared open). */
  clearDetached: (conversationId: string) => void;
  /** Local-only close for draft or detached presentation cleanup. */
  closeLocal: (key: string) => void;

  /** Backward-compatible aliases (presentation-only). */
  openChat: (threadId: string) => void;
  openAgent: (conversationId: string) => void;
  /** Backward-compatible: explicit close by key (draft local, real => shared close). */
  close: (key: string) => void;
}

export function chatKey(ref: string): string {
  return `chat:${ref}`;
}

export function agentKey(ref: string): string {
  return `agent:${ref}`;
}

export function draftKey(draftId: string): string {
  return `draft:${draftId}`;
}

export function isDraftKey(key: string): boolean {
  return key.startsWith("draft:") && key.length > 6;
}

export function tabKey(kind: "chat" | "agent" | "draft", ref: string): string {
  if (kind === "draft") return draftKey(ref);
  return kind === "agent" ? agentKey(ref) : chatKey(ref);
}

export function parseTabKey(key: string): { kind: "chat" | "agent" | "draft"; ref: string } | null {
  if (key.startsWith("chat:")) {
    const ref = key.slice(5);
    return ref.length > 0 ? { kind: "chat", ref } : null;
  }
  if (key.startsWith("agent:")) {
    const ref = key.slice(6);
    return ref.length > 0 ? { kind: "agent", ref } : null;
  }
  if (key.startsWith("draft:")) {
    const ref = key.slice(6);
    return ref.length > 0 ? { kind: "draft", ref } : null;
  }
  return null;
}

export function sharedTabsToTabs(sharedTabs: SharedTabRef[]): Tab[] {
  return sharedTabs.map((t) => ({
    key: tabKey(t.kind, t.ref),
    kind: t.kind,
    ref: t.ref,
  }));
}

/** Visible tabs for this window: shared tabs + local draft + detached active tab if needed. */
export function visibleTabs(
  state: Pick<ChatTabsState, "localActiveKey" | "hasLocalDraft" | "detachedRefs"> & {
    sharedTabs?: SharedTabRef[];
  },
): Tab[] {
  const shared = sharedTabsToTabs(
    state.sharedTabs ?? usePreferencesStore.getState().snapshot?.sharedTabs ?? [],
  );
  const tabs: Tab[] = [];
  if (state.hasLocalDraft) {
    const draft = useContextTabsStore.getState().draftsByContext[displayedContextKey()];
    if (draft) {
      tabs.push({ key: draftKey(draft.draftId), kind: "draft", ref: draft.draftId });
    } else {
      tabs.push({ key: chatKey(NEW_DRAFT_TAB_ID), kind: "chat", ref: NEW_DRAFT_TAB_ID });
    }
  }
  tabs.push(...shared);
  const active = state.localActiveKey;
  if (active) {
    const parsed = parseTabKey(active);
    if (
      parsed &&
      parsed.kind !== "draft" &&
      parsed.ref !== NEW_DRAFT_TAB_ID &&
      !tabs.some((t) => t.key === active)
    ) {
      tabs.push({ key: active, kind: parsed.kind, ref: parsed.ref, detached: true });
    }
  }
  return tabs;
}

export function activeTab(state: ChatTabsState): Tab | undefined {
  const tabs = visibleTabs(state);
  if (!state.localActiveKey) return tabs[0];
  return tabs.find((t) => t.key === state.localActiveKey) ?? tabs[0];
}

export function urlForTab(tab: Tab): string {
  if (tab.kind === "draft") return ROUTES.CHAT_NEW;
  if (tab.kind === "agent") return ROUTES.code(tab.ref);
  return ROUTES.chat(tab.ref);
}

export function threadUrl(remoteId: string, engine?: string | null): string {
  return engine === "opencode" ? ROUTES.code(remoteId) : ROUTES.chat(remoteId);
}

export function shouldNavigateToThread(
  pathname: string,
  remoteId: string,
  engine?: string | null,
): boolean {
  return pathname !== threadUrl(remoteId, engine);
}

export function routeStillReferencesRef(pathname: string, ref: string): boolean {
  if (!ref || ref === NEW_DRAFT_TAB_ID) return pathname === ROUTES.CHAT_NEW;
  return pathname === ROUTES.chat(ref) || pathname === ROUTES.code(ref);
}

function isSuppressed(state: ChatTabsState, conversationId: string): boolean {
  return Boolean(state.suppressedDelayedAdds[conversationId]);
}

export const useChatTabsStore = create<ChatTabsState>((set, get) => ({
  localActiveKey: undefined,
  hasLocalDraft: false,
  detachedRefs: {},
  membershipFailures: {},
  suppressedDelayedAdds: {},
  groupId: DEFAULT_GROUP_ID,

  presentChat: (threadId) => {
    if (threadId === NEW_DRAFT_TAB_ID) {
      // The displayed context owns this draft; ensure its identity exists.
      const draft = useContextTabsStore.getState().ensureDraft(displayedContextKey());
      set({ localActiveKey: draftKey(draft.draftId), hasLocalDraft: true });
      return;
    }
    set({ localActiveKey: chatKey(threadId) });
  },

  presentAgent: (conversationId) => {
    set({ localActiveKey: agentKey(conversationId) });
  },

  presentDraft: (draftId) => {
    set({ localActiveKey: draftKey(draftId), hasLocalDraft: true });
  },

  selectLocal: (key) => set({ localActiveKey: key }),

  openNewDraft: () => {
    const draft = useContextTabsStore.getState().ensureDraft(displayedContextKey());
    set({ hasLocalDraft: true, localActiveKey: draftKey(draft.draftId) });
  },

  resolveDraftId: (id, engine, contextId, draftId) => {
    const key = engine === "opencode" ? agentKey(id) : chatKey(id);
    const owner = contextId ?? displayedContextKey();
    const origin = peekDraftOrigin(id);
    const record = useContextTabsStore.getState().draftsByContext[owner];
    const originDraftId = draftId ?? origin?.draftId ?? record?.draftId;
    // A delayed completion belongs to the draft INSTANCE that sent it. If the
    // user replaced that draft (same project context, new draft id/key), the
    // response must touch neither the newer draft record nor window selection.
    const isCurrentDraft =
      originDraftId !== undefined
        ? record?.draftId === originDraftId
        : !origin ||
          (record !== undefined &&
            record.draftId === origin.draftId &&
            record.clientRequestId === origin.clientRequestId);
    if (isCurrentDraft) {
      // The panel has materialized in place via updateParameters(): discard the
      // unsent draft slot so `+ New Chat` opens a fresh draft panel.
      useContextTabsStore.getState().discardDraft(owner, originDraftId);
    }
    const displayed = displayedContextKey();
    const originKey = originDraftId ? draftKey(originDraftId) : null;
    set((s) => ({
      hasLocalDraft:
        owner === displayed
          ? Boolean(useContextTabsStore.getState().draftsByContext[owner])
          : s.hasLocalDraft,
      // Bind to the ORIGINATING draft: a materialization in a parked context or
      // after the user moved to another tab never steals the window selection.
      localActiveKey:
        owner === displayed &&
        ((originKey !== null && s.localActiveKey === originKey) ||
          (isCurrentDraft && s.localActiveKey === chatKey(NEW_DRAFT_TAB_ID)))
          ? key
          : s.localActiveKey,
    }));
  },

  syncDisplayedDraft: () => {
    const context = displayedContextKey();
    const draft = useContextTabsStore.getState().draftsByContext[context];
    set({ hasLocalDraft: Boolean(draft) });
  },

  requestSharedClose: async (conversationId) => {
    set((s) => ({
      suppressedDelayedAdds: { ...s.suppressedDelayedAdds, [conversationId]: Date.now() },
    }));
    const keyChat = chatKey(conversationId);
    const keyAgent = agentKey(conversationId);
    const wasActive = get().localActiveKey === keyChat || get().localActiveKey === keyAgent;
    const sharedBefore = usePreferencesStore.getState().snapshot?.sharedTabs ?? [];
    const closedIndex = displayedContextSharedTabs(sharedBefore, conversationId).findIndex(
      (t) => t.ref === conversationId,
    );
    const result = await usePreferencesStore.getState().closeSharedTab(conversationId);
    if (result.ok === false) {
      logger.debug("chat", "shared_tab_close_failed", {
        conversationId,
        reason: result.reason,
      });
      // Conflict/error: preserve current local route/active conversation; require explicit action.
      return;
    }
    // Navigate only when confirmed successful AND resulting snapshot no longer contains the conversation.
    const stillMember = result.snapshot.sharedTabs.some((t) => t.ref === conversationId);
    if (stillMember) return;
    // The conversation is gone: any draft host aliased to it is finished too
    // (this path is used by the legacy strip, which never touches drafts).
    useContextTabsStore.getState().discardDraftsForConversations([conversationId]);
    // The user may have switched tabs while the close was in flight: only
    // apply the neighbour/draft fallback when the closing tab is STILL the
    // active one. A newer selection is never overridden by a stale close.
    const stillActive = get().localActiveKey === keyChat || get().localActiveKey === keyAgent;
    if (wasActive && stillActive) {
      // Local close behavior, scoped to the displayed context: select its next
      // neighbour, and when none remains there stay in that context with a
      // fresh draft (never jump to another project's chat).
      const remaining = displayedContextSharedTabs(result.snapshot.sharedTabs, conversationId);
      if (remaining.length > 0) {
        const nextIndex = Math.min(Math.max(closedIndex, 0), remaining.length - 1);
        const next = remaining[nextIndex] ?? remaining[remaining.length - 1]!;
        set({ localActiveKey: tabKey(next.kind, next.ref) });
      } else {
        selectDisplayedDraft();
      }
    }
  },

  requestSharedCloseBatch: async (input) => {
    // Suppress delayed membership additions for tabs being removed (race: delayed add may enter after batch close).
    const sharedBefore = usePreferencesStore.getState().snapshot?.sharedTabs ?? [];
    const activeAtStart = get().localActiveKey;
    let toSuppress: string[] = [];
    if (input.mode === "all") {
      toSuppress = sharedBefore.map((t) => t.ref);
    } else if (input.anchorConversationId) {
      const idx = sharedBefore.findIndex((t) => t.ref === input.anchorConversationId);
      if (idx >= 0) {
        toSuppress =
          input.mode === "others"
            ? sharedBefore.filter((t) => t.ref !== input.anchorConversationId).map((t) => t.ref)
            : sharedBefore.slice(idx + 1).map((t) => t.ref);
      }
    }
    if (toSuppress.length > 0) {
      set((s) => {
        const next = { ...s.suppressedDelayedAdds };
        const now = Date.now();
        for (const ref of toSuppress) next[ref] = now;
        return { suppressedDelayedAdds: next };
      });
    }

    const result = await usePreferencesStore.getState().closeSharedTabsBatch(input);
    if (result.ok === false) {
      logger.debug("chat", "shared_tab_close_batch_failed", {
        mode: input.mode,
        reason: result.reason,
      });
      // Conflict/error: preserve current local route/active conversation.
      return;
    }
    const shared = result.snapshot.sharedTabs;
    // Batch close removed these; their aliased draft hosts are finished too.
    const remaining = new Set(shared.map((tab) => tab.ref));
    useContextTabsStore
      .getState()
      .discardDraftsForConversations(
        sharedBefore.map((tab) => tab.ref).filter((ref) => !remaining.has(ref)),
      );
    const active = get().localActiveKey;
    const parsed = active ? parseTabKey(active) : null;
    const activeRef = parsed && parsed.kind !== "draft" ? parsed.ref : null;
    const stillMember = activeRef ? shared.some((t) => t.ref === activeRef) : false;
    // The user selected a surviving chat while the batch close was in flight:
    // never override that newer selection with a stale fallback.
    if (active !== activeAtStart && stillMember) return;
    if (activeRef && activeRef !== NEW_DRAFT_TAB_ID && !stillMember) {
      // If this window was viewing an affected conversation, it becomes detached (preserve route/view).
      if (
        input.mode === "all" ||
        (input.anchorConversationId && input.anchorConversationId !== activeRef)
      ) {
        set((s) => ({ detachedRefs: { ...s.detachedRefs, [activeRef]: true } }));
      } else if (input.anchorConversationId === activeRef && input.mode === "others") {
        // kept
      } else {
        const inContext = displayedContextSharedTabs(shared, activeRef);
        const next = inContext[0];
        if (next) {
          set({ localActiveKey: tabKey(next.kind, next.ref) });
        } else {
          // Stay in the displayed context with its draft.
          selectDisplayedDraft();
        }
      }
    }
  },

  requestSharedReorder: async (conversationId, toIndex) => {
    try {
      await usePreferencesStore.getState().reorderSharedTab(conversationId, toIndex);
    } catch (err) {
      logger.debug("chat", "shared_tab_reorder_failed", {
        conversationId,
        errorType: err instanceof Error ? err.name : typeof err,
      });
    }
  },

  requestSharedOpen: async (conversationId, kind) => {
    set((s) => {
      const next = { ...s.suppressedDelayedAdds };
      delete next[conversationId];
      return { suppressedDelayedAdds: next };
    });
    try {
      await usePreferencesStore.getState().openSharedTab(conversationId, kind);
    } catch (err) {
      if (err instanceof PreferencesConflictError) {
        // Stale 409: authoritative snapshot applied by store; no auto-retry.
        // Select locally; conversation remains accessible (may be detached).
        set({ localActiveKey: tabKey(kind, conversationId) });
        return;
      }
      set({ localActiveKey: tabKey(kind, conversationId) });
      set((s) => ({
        membershipFailures: {
          ...s.membershipFailures,
          [conversationId]: {
            message: err instanceof Error ? err.message : "Failed to add to shared workspace",
            at: Date.now(),
          },
        },
      }));
      return;
    }
    set((s) => {
      const next = { ...s.detachedRefs };
      delete next[conversationId];
      const failures = { ...s.membershipFailures };
      delete failures[conversationId];
      return {
        detachedRefs: next,
        localActiveKey: tabKey(kind, conversationId),
        membershipFailures: failures,
      };
    });
  },

  requestDelayedSharedOpen: (conversationId, kind) => {
    void (async () => {
      if (isSuppressed(get(), conversationId)) return;
      try {
        await usePreferencesStore.getState().openSharedTab(conversationId, kind);
        if (isSuppressed(get(), conversationId)) {
          // Explicit close (single/batch) already queued its close operation and set
          // suppression. Do NOT issue a second close or refresh-as-retry: that would
          // queue another serialized close, can turn a failed batch into a partial
          // individual close, and violates no-automatic-retry on explicit close failure.
          return;
        }
        set((s) => {
          const failures = { ...s.membershipFailures };
          delete failures[conversationId];
          const detached = { ...s.detachedRefs };
          delete detached[conversationId];
          return { membershipFailures: failures, detachedRefs: detached };
        });
      } catch (err) {
        if (err instanceof PreferencesConflictError) {
          // Stale 409 from delayed add: MUST NOT auto-retry with fresh revision.
          // Refresh authoritative state, preserve close, require explicit action.
          await usePreferencesStore.getState().refresh();
          if (isSuppressed(get(), conversationId)) return;
          set((s) => ({
            membershipFailures: {
              ...s.membershipFailures,
              [conversationId]: {
                message:
                  "Workspace changed. Retry adding to shared workspace if you still want it open.",
                at: Date.now(),
              },
            },
          }));
          return;
        }
        if (isSuppressed(get(), conversationId)) return;
        set((s) => ({
          membershipFailures: {
            ...s.membershipFailures,
            [conversationId]: {
              message: err instanceof Error ? err.message : "Failed to add to shared workspace",
              at: Date.now(),
            },
          },
        }));
      }
    })();
  },

  retrySharedOpen: async (conversationId, kind) => {
    set((s) => {
      const next = { ...s.suppressedDelayedAdds };
      delete next[conversationId];
      return { suppressedDelayedAdds: next };
    });
    try {
      await usePreferencesStore.getState().openSharedTab(conversationId, kind);
      set((s) => {
        const failures = { ...s.membershipFailures };
        delete failures[conversationId];
        const detached = { ...s.detachedRefs };
        delete detached[conversationId];
        return {
          membershipFailures: failures,
          detachedRefs: detached,
          localActiveKey: tabKey(kind, conversationId),
        };
      });
    } catch (err) {
      if (err instanceof PreferencesConflictError) {
        await usePreferencesStore.getState().refresh();
      }
      set((s) => ({
        membershipFailures: {
          ...s.membershipFailures,
          [conversationId]: {
            message: err instanceof Error ? err.message : "Failed to add to shared workspace",
            at: Date.now(),
          },
        },
      }));
    }
  },

  clearMembershipFailure: (conversationId) =>
    set((s) => {
      const failures = { ...s.membershipFailures };
      delete failures[conversationId];
      return { membershipFailures: failures };
    }),

  markDetached: (conversationId) =>
    set((s) => ({ detachedRefs: { ...s.detachedRefs, [conversationId]: true } })),

  clearDetached: (conversationId) =>
    set((s) => {
      const detached = { ...s.detachedRefs };
      delete detached[conversationId];
      return { detachedRefs: detached };
    }),

  closeLocal: (key) => {
    const parsed = parseTabKey(key);
    const closingDraft = isDraftKey(key) || key === chatKey(NEW_DRAFT_TAB_ID);
    if (closingDraft) {
      // Closing the unsent draft is explicit: its identity goes with it.
      if (parsed?.kind === "draft") {
        useContextTabsStore.getState().discardDraftById(parsed.ref);
      } else {
        useContextTabsStore.getState().discardDraft(displayedContextKey());
      }
    }
    const wasActive = get().localActiveKey === key;
    const shared = displayedContextSharedTabs(
      usePreferencesStore.getState().snapshot?.sharedTabs ?? [],
      parsed?.ref,
    ).filter((tab) => tab.ref !== parsed?.ref);
    // Decide the fallback OUTSIDE the updater: creating the draft is a store
    // action, not state computation.
    const stayOnDraft = wasActive && !shared[0] && !closingDraft;
    const nextDraft = stayOnDraft
      ? useContextTabsStore.getState().ensureDraft(displayedContextKey())
      : null;
    const fallback: Partial<ChatTabsState> | null = !wasActive
      ? null
      : shared[0]
        ? { localActiveKey: tabKey(shared[0].kind, shared[0].ref) }
        : closingDraft
          ? { localActiveKey: undefined }
          : null;
    set((s) => {
      const next: Partial<ChatTabsState> = {};
      if (closingDraft) {
        next.hasLocalDraft = Boolean(
          useContextTabsStore.getState().draftsByContext[displayedContextKey()],
        );
      }
      if (parsed && parsed.kind !== "draft" && parsed.ref !== NEW_DRAFT_TAB_ID) {
        const detached = { ...s.detachedRefs };
        delete detached[parsed.ref];
        next.detachedRefs = detached;
      }
      if (fallback) Object.assign(next, fallback);
      if (nextDraft) {
        // No chat left in the displayed context: stay there on its draft, in
        // the same update (the draft record was ensured above).
        next.hasLocalDraft = true;
        next.localActiveKey = draftKey(nextDraft.draftId);
      }
      return next;
    });
  },

  openChat: (threadId) => get().presentChat(threadId),
  openAgent: (conversationId) => get().presentAgent(conversationId),
  close: (key) => {
    if (isDraftKey(key) || key === chatKey(NEW_DRAFT_TAB_ID)) {
      get().closeLocal(key);
      return;
    }
    const parsed = parseTabKey(key);
    if (!parsed) return;
    void get().requestSharedClose(parsed.ref);
  },
}));

/** Path→conversation id extraction (compatibility). */
export function conversationIdFromPath(pathname: string): string | null {
  return ROUTES.parseConversationId(pathname);
}
