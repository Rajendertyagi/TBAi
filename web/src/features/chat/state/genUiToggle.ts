/**
 * The Direct Chat GenUI toggle (UI state), scoped PER CONVERSATION.
 *
 * When on for a conversation, the next Direct sends ask the backend to append
 * the catalog guidance to Layer A for that turn only; when off (the default)
 * no catalog tokens are sent at all. A global sticky flag would silently tax
 * every unrelated chat with the ~25.5 KB prompt, so the state is a map keyed
 * by conversation id (with a draft key before the first send).
 *
 * The draft key is ONE-SHOT: the first send snapshots its value, and the
 * composer clears it as soon as a real conversation id exists, so it can
 * never leak into a later new chat as a silent default.
 *
 * In-memory Zustand state - a preference for the session, never persisted
 * conversation content.
 */

import { create } from "zustand";

/** Key used before a conversation exists (a draft / new chat). */
export const GENUI_DRAFT_KEY = "__draft__";

/** The map key for a conversation: its id, or the draft key. */
export function genUiScopeKey(conversationId: string | null | undefined): string {
  return conversationId ?? GENUI_DRAFT_KEY;
}

/** Whether the guidance is on for one conversation (default off). */
export function genUiGuidanceFor(
  byConversation: Readonly<Record<string, boolean>>,
  conversationId: string | null | undefined,
): boolean {
  return byConversation[genUiScopeKey(conversationId)] === true;
}

export interface GenUiToggleState {
  readonly byConversation: Readonly<Record<string, boolean>>;
  readonly setEnabled: (conversationId: string | null | undefined, enabled: boolean) => void;
  readonly toggle: (conversationId: string | null | undefined) => void;
}

export const useGenUiToggleStore = create<GenUiToggleState>()((set) => ({
  byConversation: {},
  setEnabled: (conversationId, enabled) =>
    set((state) => ({
      byConversation: { ...state.byConversation, [genUiScopeKey(conversationId)]: enabled },
    })),
  toggle: (conversationId) =>
    set((state) => {
      const key = genUiScopeKey(conversationId);
      return { byConversation: { ...state.byConversation, [key]: !state.byConversation[key] } };
    }),
}));
