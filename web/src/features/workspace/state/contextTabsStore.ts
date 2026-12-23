/**
 * Window-local state for the top workspace-context strip.
 *
 * This is deliberately NOT shared preferences: each window owns its own
 * displayed context, remembered chat per context and set of dismissed project
 * tabs. Zustand state is per JS context (per window); `sessionStorage`
 * (`tbai:context-tabs:v1`) survives a RELOAD of that window but not an app
 * restart. On restart the URL/route is authoritative: open contexts come back
 * from shared tab membership, and the displayed context is re-derived from the
 * active conversation. Folder registry and conversation membership stay shared
 * and are never written here.
 */
import { create } from "zustand";

const STORAGE_KEY = "tbai:context-tabs:v1";

export interface ContextTabsState {
  /** Displayed top-level context; null is the standalone `Chats` context. */
  activeContextId: string | null;
  /** Last chat seen per context, for returning to it. */
  lastChatByContext: Record<string, string>;
  /** Project tabs hidden in THIS window only (never a folder close). */
  dismissedContextIds: string[];
  setActiveContext: (contextId: string | null) => void;
  rememberChat: (contextId: string | null, chatId: string) => void;
  dismissContext: (contextId: string) => void;
  reopenContext: (contextId: string) => void;
}

interface PersistedShape {
  activeContextId: string | null;
  lastChatByContext: Record<string, string>;
  dismissedContextIds: string[];
}

const DEFAULTS: PersistedShape = {
  activeContextId: null,
  lastChatByContext: {},
  dismissedContextIds: [],
};

/** Parse defensively: a corrupt/old blob falls back to defaults, never throws. */
function readPersisted(): PersistedShape {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<PersistedShape>;
    const lastChatByContext: Record<string, string> = {};
    if (parsed.lastChatByContext && typeof parsed.lastChatByContext === "object") {
      for (const [key, value] of Object.entries(parsed.lastChatByContext)) {
        if (typeof value === "string") lastChatByContext[key] = value;
      }
    }
    return {
      activeContextId: typeof parsed.activeContextId === "string" ? parsed.activeContextId : null,
      lastChatByContext,
      dismissedContextIds: Array.isArray(parsed.dismissedContextIds)
        ? parsed.dismissedContextIds.filter((id): id is string => typeof id === "string")
        : [],
    };
  } catch {
    return DEFAULTS;
  }
}

function persist(state: PersistedShape): void {
  try {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        activeContextId: state.activeContextId,
        lastChatByContext: state.lastChatByContext,
        dismissedContextIds: state.dismissedContextIds,
      } satisfies PersistedShape),
    );
  } catch {
    // Storage unavailable/full: window-local state still works in memory.
  }
}

export const useContextTabsStore = create<ContextTabsState>((set, get) => ({
  ...readPersisted(),

  setActiveContext: (contextId) => {
    set({ activeContextId: contextId });
    persist(get());
  },

  rememberChat: (contextId, chatId) => {
    const key = contextId ?? "";
    if (get().lastChatByContext[key] === chatId) return;
    set((state) => ({ lastChatByContext: { ...state.lastChatByContext, [key]: chatId } }));
    persist(get());
  },

  dismissContext: (contextId) => {
    set((state) => ({
      dismissedContextIds: [...new Set([...state.dismissedContextIds, contextId])],
      activeContextId: state.activeContextId === contextId ? null : state.activeContextId,
    }));
    persist(get());
  },

  reopenContext: (contextId) => {
    set((state) => ({
      dismissedContextIds: state.dismissedContextIds.filter((id) => id !== contextId),
    }));
    persist(get());
  },
}));
