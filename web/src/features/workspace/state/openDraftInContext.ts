/**
 * Open a new draft in a specific workspace context.
 *
 * Used by every entry point that starts a new chat from a project scope (folder
 * header, welcome scope picker, top strip): the draft belongs to the context it
 * was opened in, so the context is selected first and the draft identity is
 * created there. Nothing is written to shared preferences - the selection is
 * window-local, and the draft's scope is derived from its owning context.
 */
import { ROUTES } from "../../../config/routes";
import { useChatTabsStore } from "../../chat/state/chatTabs";
import { useContextTabsStore } from "./contextTabsStore";

export function openDraftInContext(
  contextId: string,
  navigate: (path: string, options?: { replace?: boolean }) => void,
): void {
  const contexts = useContextTabsStore.getState();
  contexts.openContext(contextId);
  contexts.setActiveContext(contextId);
  // Creates the context's draft identity if absent and selects `chat:new`.
  useChatTabsStore.getState().openNewDraft();
  navigate(ROUTES.CHAT_NEW);
}
