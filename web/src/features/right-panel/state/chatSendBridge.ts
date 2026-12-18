import { create } from "zustand";

/**
 * Chat <-> workbench send bridge.
 *
 * The right workbench is hoisted OUTSIDE every `AssistantRuntimeProvider`
 * (AppShell mounts the chat hosts inside Dockview and the panel beside
 * `<main>`), so "Fix with AI" / "Send to Chat" cannot reach a thread through
 * React context. Each chat host - Direct and OpenCode, mounted INSIDE its own
 * runtime - publishes its send action here under its workspace scope key, and
 * the workbench dispatches through the entry of the scope it displays (the
 * pinned scope when pinned, else the active chat).
 *
 * What stays authoritative in the runtime:
 * - the published `send` re-reads running / send-disabled / offline from the
 *   live runtime at click time - the bridge never caches a verdict;
 * - `disabled` is only the render-time mirror the toolbar needs for its
 *   disabled attribute (which is always one render behind);
 * - the synchronous one-shot guard stays in `useOneShotSend`, which marks a
 *   dispatch sent only after the bridge accepted it.
 *
 * Entries are keyed by scope AND conversation: two chats in one project share
 * a scope bucket, so the resolver prefers the active chat, then the newest
 * publisher. An unmounting host withdraws only its own entry (by publish
 * order), never a newer host's for the same conversation.
 */
export interface ChatSendEntry {
  /** The chat host that published this entry. */
  conversationId: string;
  /** Dispatch one prompt into that host's runtime; false when refused. */
  send: (prompt: string) => boolean;
  /** Render-time gates (running, send-disabled or offline). */
  disabled: boolean;
  /** This chat is the active tab; preferred when several share a scope. */
  active: boolean;
  /** Publish sequence: the newest entry wins a tie between equal `active`. */
  order: number;
}

/** What a host publishes; the store assigns the order token. */
export type ChatSendPublication = Omit<ChatSendEntry, "order">;

interface ChatSendBridgeState {
  /** Entries per scope key, then per conversation id. */
  byScope: Record<string, Record<string, ChatSendEntry>>;
  /** Publish one host's send action; returns the order token for withdrawal. */
  publish: (scopeKey: string, entry: ChatSendPublication) => number;
  /** Remove one entry, but only the exact publication identified by `order`. */
  withdraw: (scopeKey: string, conversationId: string, order: number) => void;
  /** Mirror the render-time gates; a no-op when the entry is gone or equal. */
  setDisabled: (scopeKey: string, conversationId: string, disabled: boolean) => void;
  /** Mirror active-tab status; a no-op when the entry is gone or equal. */
  setActive: (scopeKey: string, conversationId: string, active: boolean) => void;
}

/** Publish counter; the store's tie-breaker, reset only by tests. */
let nextOrder = 0;

export const useChatSendBridgeStore = create<ChatSendBridgeState>((set) => ({
  byScope: {},

  publish: (scopeKey, entry) => {
    const order = ++nextOrder;
    set((state) => ({
      byScope: {
        ...state.byScope,
        [scopeKey]: {
          ...(state.byScope[scopeKey] ?? {}),
          [entry.conversationId]: { ...entry, order },
        },
      },
    }));
    return order;
  },

  withdraw: (scopeKey, conversationId, order) => {
    set((state) => {
      const scope = state.byScope[scopeKey];
      if (!scope || scope[conversationId]?.order !== order) return state;
      const nextScope = { ...scope };
      delete nextScope[conversationId];
      const byScope = { ...state.byScope };
      if (Object.keys(nextScope).length === 0) delete byScope[scopeKey];
      else byScope[scopeKey] = nextScope;
      return { byScope };
    });
  },

  setDisabled: (scopeKey, conversationId, disabled) => {
    set((state) => {
      const entry = state.byScope[scopeKey]?.[conversationId];
      if (!entry || entry.disabled === disabled) return state;
      return {
        byScope: {
          ...state.byScope,
          [scopeKey]: { ...state.byScope[scopeKey], [conversationId]: { ...entry, disabled } },
        },
      };
    });
  },

  setActive: (scopeKey, conversationId, active) => {
    set((state) => {
      const entry = state.byScope[scopeKey]?.[conversationId];
      if (!entry || entry.active === active) return state;
      return {
        byScope: {
          ...state.byScope,
          [scopeKey]: { ...state.byScope[scopeKey], [conversationId]: { ...entry, active } },
        },
      };
    });
  },
}));

/**
 * Resolve the entry the workbench should dispatch to for one displayed scope.
 * The active chat wins inside a shared project scope; otherwise the newest
 * publisher does. Returns the stored entry object so the selector identity is
 * stable between unrelated store updates.
 */
export function resolveChatSendEntry(
  byScope: Record<string, Record<string, ChatSendEntry>>,
  scopeKey: string | null,
  activeConversationId: string | null,
): ChatSendEntry | null {
  if (!scopeKey) return null;
  const entries = byScope[scopeKey];
  if (!entries) return null;
  if (activeConversationId) {
    const exact = entries[activeConversationId];
    if (exact) return exact;
  }
  let best: ChatSendEntry | null = null;
  for (const entry of Object.values(entries)) {
    if (best === null) best = entry;
    else if (entry.active !== best.active) {
      if (entry.active) best = entry;
    } else if (entry.order > best.order) best = entry;
  }
  return best;
}

/** Test-only reset: the registry is module state with no persistence. */
export function resetChatSendBridgeForTests(): void {
  nextOrder = 0;
  useChatSendBridgeStore.setState({ byScope: {} });
}
