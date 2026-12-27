/**
 * Window-local state for the top workspace-context strip and its contexts.
 *
 * This is deliberately NOT shared preferences: each window owns its own
 * displayed context, open contexts, remembered chat per context, dismissed
 * project tabs, sticky chat placement and per-context draft identity. Zustand
 * state is per JS context (per window); the record survives a RELOAD of that
 * window through `sessionStorage` (`contextTabsPersistence`), not an app
 * restart. On restart the URL/route is authoritative: open contexts come back
 * from shared tab membership, and the displayed context is re-derived from the
 * active conversation.
 *
 * Folder registry and conversation membership stay shared (backend) and are
 * never written here. Draft identity here is window-local UI state: the
 * composer TEXT stays runtime-owned, the idempotency key is replayed on retry.
 */
import { create } from "zustand";
import { CHATS_CONTEXT } from "./workspaceContext";
import {
  clearContextTabsRecord,
  DEFAULT_CONTEXT_TABS,
  persistContextTabsRecord,
  readContextTabsRecord,
  type ContextDraft,
  type ContextDraftPick,
} from "./contextTabsPersistence";

export type { ContextDraft, ContextDraftPick } from "./contextTabsPersistence";
export { parseContextTabsRecord } from "./contextTabsPersistence";

export interface ContextTabsState {
  /** Displayed top-level context; null is the standalone `Chats` context. */
  activeContextId: string | null;
  /** Explicitly opened contexts in this window (ordered). */
  openContextIds: string[];
  /** Last chat seen per context, for returning to it. */
  lastChatByContext: Record<string, string>;
  /** Sticky placement: the context a chat's host was mounted in this window. */
  chatContextById: Record<string, string>;
  /** Project tabs hidden in THIS window only (never a folder close). */
  dismissedContextIds: string[];
  /** Per-context draft identity (one draft per context). */
  draftsByContext: Record<string, ContextDraft>;
  /**
   * Project whose selection is acknowledged but not yet navigable because its
   * chat metadata is unresolved. Transient window-local state (never persisted):
   * the top strip displays it while the workspace waits for a confirmed row.
   */
  pendingContextId: string | null;
  setPendingContext: (contextId: string | null) => void;
  setActiveContext: (contextId: string | null) => void;
  /** Ensure a context is mounted/open in this window. */
  openContext: (contextId: string) => void;
  /** Drop an explicitly opened context (it may still hold chats/drafts). */
  closeContext: (contextId: string) => void;
  rememberChat: (contextId: string | null, chatId: string) => void;
  /** Drop a remembered chat for one context (e.g. after it was reassigned away, R2g). */
  forgetLastChat: (contextId: string, chatId: string) => void;
  /** Record the sticky placement of a chat host (never migrates mid-session). */
  placeChat: (chatId: string, contextId: string) => void;
  /** Forget a genuinely closed chat's placement. */
  forgetChat: (chatId: string) => void;
  dismissContext: (contextId: string) => void;
  reopenContext: (contextId: string) => void;
  /** Create the context's draft if absent and return it. */
  ensureDraft: (contextId: string) => ContextDraft;
  /** Record the engine chosen for the context's current draft. */
  setDraftEngine: (contextId: string, engine: "direct" | "opencode") => void;
  /** Record the full generation config for a draft (context or specific draftId). */
  setDraftPick: (contextId: string, pick: ContextDraftPick) => void;
  /** Patch one draft's generation config by draftId without touching shared stores. */
  patchDraftPick: (draftId: string, patch: Partial<ContextDraftPick>) => void;
  /** Bind a materialized conversation to the context's draft only when that record is still the originating draft. */
  bindDraftIfCurrent: (input: {
    contextId: string;
    draftId: string;
    clientRequestId: string;
    conversationId: string;
    engine: "direct" | "opencode";
  }) => boolean;
  /** Replace the context's draft with a fresh identity (new draft after a send). */
  resetDraft: (contextId: string) => ContextDraft;
  /** Drop a context's draft (or only if it matches `draftId`). */
  discardDraft: (contextId: string, draftId?: string) => void;
  /** Drop a draft by its unique draftId regardless of displayed context. */
  discardDraftById: (draftId: string) => void;
  /** Drop any draft record whose materialized conversation was closed. */
  discardDraftsForConversations: (conversationIds: readonly string[]) => void;
}

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `d-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  }
}

/** Default per-draft generation config (zero shared-store coupling). */
export const DEFAULT_DRAFT_PICK: ContextDraftPick = {
  engine: "direct",
  providerId: null,
  modelId: null,
  reasoningLevel: null,
  agent: "",
  model: "",
  variant: "",
  autoApprove: false,
};

function freshDraft(): ContextDraft {
  return {
    draftId: newId(),
    clientRequestId: newId(),
    engine: null,
    materializedKey: null,
    pick: { ...DEFAULT_DRAFT_PICK },
  };
}

export const useContextTabsStore = create<ContextTabsState>((set, get) => ({
  ...readContextTabsRecord(),
  pendingContextId: null,

  setPendingContext: (contextId) => {
    if (get().pendingContextId === contextId) return;
    // Transient by design: not part of the persisted record.
    set({ pendingContextId: contextId });
  },

  setActiveContext: (contextId) => {
    // An explicit selection supersedes any pending project click: a late probe
    // resolution must never override a context the user chose meanwhile (e.g.
    // via the Sidebar while staying on /chat/new, where neither the route nor
    // the active ref changes to cancel the pending click).
    if (get().activeContextId === contextId) {
      if (get().pendingContextId !== null) set({ pendingContextId: null });
      return;
    }
    set({ activeContextId: contextId, pendingContextId: null });
    persistContextTabsRecord(get());
  },

  openContext: (contextId) => {
    if (get().openContextIds.includes(contextId)) return;
    set((state) => ({ openContextIds: [...state.openContextIds, contextId] }));
    persistContextTabsRecord(get());
  },

  closeContext: (contextId) => {
    if (!get().openContextIds.includes(contextId)) return;
    set((state) => ({
      openContextIds: state.openContextIds.filter((id) => id !== contextId),
    }));
    persistContextTabsRecord(get());
  },

  rememberChat: (contextId, chatId) => {
    const key = contextId ?? CHATS_CONTEXT;
    if (get().lastChatByContext[key] === chatId) return;
    // Last-seen chat only. PLACEMENT (`chatContextById`) is authoritative from
    // conversation metadata and is never rewritten by panel activation -
    // otherwise two contexts hosting a panel transiently would ping-pong.
    set((current) => ({
      lastChatByContext: { ...current.lastChatByContext, [key]: chatId },
    }));
    persistContextTabsRecord(get());
  },

  forgetLastChat: (contextId, chatId) => {
    if (get().lastChatByContext[contextId] !== chatId) return;
    set((current) => {
      const lastChatByContext = { ...current.lastChatByContext };
      delete lastChatByContext[contextId];
      return { lastChatByContext };
    });
    persistContextTabsRecord(get());
  },

  placeChat: (chatId, contextId) => {
    if (get().chatContextById[chatId] === contextId) return;
    set((state) => ({ chatContextById: { ...state.chatContextById, [chatId]: contextId } }));
    persistContextTabsRecord(get());
  },

  forgetChat: (chatId) => {
    if (!(chatId in get().chatContextById)) return;
    set((state) => {
      const next = { ...state.chatContextById };
      delete next[chatId];
      return { chatContextById: next };
    });
    persistContextTabsRecord(get());
  },

  dismissContext: (contextId) => {
    set((state) => ({
      dismissedContextIds: [...new Set([...state.dismissedContextIds, contextId])],
      openContextIds: state.openContextIds.filter((id) => id !== contextId),
      activeContextId: state.activeContextId === contextId ? null : state.activeContextId,
      // Dismissing the pending context cancels its pending selection too.
      pendingContextId: state.pendingContextId === contextId ? null : state.pendingContextId,
    }));
    persistContextTabsRecord(get());
  },

  reopenContext: (contextId) => {
    set((state) => ({
      dismissedContextIds: state.dismissedContextIds.filter((id) => id !== contextId),
      openContextIds: state.openContextIds.includes(contextId)
        ? state.openContextIds
        : [...state.openContextIds, contextId],
    }));
    persistContextTabsRecord(get());
  },

  ensureDraft: (contextId) => {
    const existing = get().draftsByContext[contextId];
    // A materialized draft is finished: opening the draft again starts a new
    // identity (its panel keeps the old conversation through the alias).
    if (existing && existing.materializedKey === null) return existing;
    if (existing) return get().resetDraft(contextId);
    const draft = freshDraft();
    set((state) => ({ draftsByContext: { ...state.draftsByContext, [contextId]: draft } }));
    persistContextTabsRecord(get());
    return draft;
  },

  setDraftEngine: (contextId, engine) => {
    const draft = get().draftsByContext[contextId];
    if (!draft || draft.engine === engine) return;
    set((state) => ({
      draftsByContext: {
        ...state.draftsByContext,
        [contextId]: { ...state.draftsByContext[contextId]!, engine },
      },
    }));
    persistContextTabsRecord(get());
  },

  setDraftPick: (contextId, pick) => {
    const draft = get().draftsByContext[contextId];
    if (!draft) return;
    set((state) => ({
      draftsByContext: {
        ...state.draftsByContext,
        [contextId]: { ...state.draftsByContext[contextId]!, engine: pick.engine, pick },
      },
    }));
    persistContextTabsRecord(get());
  },

  patchDraftPick: (draftId, patch) => {
    const entry = Object.entries(get().draftsByContext).find(([, d]) => d.draftId === draftId);
    if (!entry) return;
    const [contextId, draft] = entry;
    const base = draft.pick ?? DEFAULT_DRAFT_PICK;
    const nextPick: ContextDraftPick = { ...base, ...patch };
    set((state) => ({
      draftsByContext: {
        ...state.draftsByContext,
        [contextId]: { ...draft, engine: nextPick.engine, pick: nextPick },
      },
    }));
    persistContextTabsRecord(get());
  },

  bindDraftIfCurrent: ({ contextId, draftId, clientRequestId, conversationId, engine }) => {
    const current = get().draftsByContext[contextId];
    // The async create may resolve after the user replaced the draft: a
    // delayed response must never modify the replacement.
    if (!current || current.draftId !== draftId || current.clientRequestId !== clientRequestId) {
      return false;
    }
    set((state) => ({
      draftsByContext: {
        ...state.draftsByContext,
        [contextId]: { ...current, engine, materializedKey: conversationId },
      },
    }));
    persistContextTabsRecord(get());
    return true;
  },

  resetDraft: (contextId) => {
    const draft = freshDraft();
    set((state) => ({ draftsByContext: { ...state.draftsByContext, [contextId]: draft } }));
    persistContextTabsRecord(get());
    return draft;
  },

  discardDraft: (contextId, draftId) => {
    const existing = get().draftsByContext[contextId];
    if (!existing) return;
    if (draftId && existing.draftId !== draftId) return;
    set((state) => {
      const next = { ...state.draftsByContext };
      delete next[contextId];
      return { draftsByContext: next };
    });
    persistContextTabsRecord(get());
  },

  discardDraftById: (draftId) => {
    const entry = Object.entries(get().draftsByContext).find(([, d]) => d.draftId === draftId);
    if (!entry) return;
    get().discardDraft(entry[0], draftId);
  },

  discardDraftsForConversations: (conversationIds) => {
    const targets = new Set(conversationIds);
    if (targets.size === 0) return;
    const current = get().draftsByContext;
    const doomed = Object.entries(current).filter(
      ([, draft]) => draft.materializedKey !== null && targets.has(draft.materializedKey),
    );
    if (doomed.length === 0) return;
    set((state) => {
      const next = { ...state.draftsByContext };
      for (const [contextId] of doomed) delete next[contextId];
      return { draftsByContext: next };
    });
    persistContextTabsRecord(get());
  },
}));

/** Read a context's draft without subscribing (non-React callers). */
export function peekContextDraft(contextId: string): ContextDraft | undefined {
  return useContextTabsStore.getState().draftsByContext[contextId];
}

/** Find a draft record and its owning context by unique draftId. */
export function findDraftById(
  draftsByContext: Readonly<Record<string, ContextDraft>>,
  draftId: string,
): { contextId: string; draft: ContextDraft } | null {
  for (const [contextId, draft] of Object.entries(draftsByContext)) {
    if (draft.draftId === draftId) return { contextId, draft };
  }
  return null;
}

/** Displayed context id: `activeContextId`, with null meaning `Chats`. */
export function displayedContextKey(): string {
  return useContextTabsStore.getState().activeContextId ?? CHATS_CONTEXT;
}

/** Reset window-local context state (tests only). */
export function resetContextTabsForTests(): void {
  clearContextTabsRecord();
  useContextTabsStore.setState({ ...DEFAULT_CONTEXT_TABS, pendingContextId: null });
}
