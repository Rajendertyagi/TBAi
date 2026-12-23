/**
 * Per-context draft engine/model pick.
 *
 * The unified draft picker is a single shared UI store, but each context owns
 * its draft: switching contexts must not carry another context's engine/model
 * into this one, and the route reset for a fresh draft must not wipe the pick
 * the context already made. The pick is stored on the context's draft record
 * (window-local, like the draft identity) and restored at each switch.
 *
 * `setState` is used deliberately: a context switch is window-local and must
 * never write shared preferences.
 */
import { useWelcomeEngineStore, type WelcomeEngine } from "../../chat/state/welcomeEngine";
import { useContextTabsStore, type ContextDraftPick } from "./contextTabsStore";
import { CHATS_CONTEXT } from "./workspaceContext";

/** What a brand-new draft starts with (the historical defaults). */
export const DEFAULT_DRAFT_PICK: ContextDraftPick = {
  engine: "direct",
  agent: "",
  model: "",
  variant: "",
  autoApprove: false,
};

/** Restore the context's draft pick into the shared picker store. */
export function restoreDraftPick(contextId: string): void {
  const record = useContextTabsStore.getState().draftsByContext[contextId];
  useWelcomeEngineStore.setState(record?.pick ?? DEFAULT_DRAFT_PICK);
}

/**
 * The draft route's reset: a brand-new draft starts clean, but a context draft
 * that already owns a pick keeps it (that is what makes the pick per-context).
 * `autoApprove` is a session permission preference, not part of the engine
 * choice, so the default reset leaves it untouched (the historical behavior).
 */
export function resetDraftPickForDisplayedContext(): void {
  const contextId = useContextTabsStore.getState().activeContextId ?? CHATS_CONTEXT;
  const record = useContextTabsStore.getState().draftsByContext[contextId];
  if (record?.pick) {
    restoreDraftPick(contextId);
    return;
  }
  useWelcomeEngineStore.setState({
    engine: "direct",
    agent: "",
    model: "",
    variant: "",
  });
}

/** Record the shared picker store into the displayed context's draft. */
export function recordDisplayedDraftPick(contextId: string): void {
  const record = useContextTabsStore.getState().draftsByContext[contextId];
  if (!record) return;
  const state = useWelcomeEngineStore.getState();
  const pick: ContextDraftPick = {
    engine: state.engine as WelcomeEngine,
    agent: state.agent,
    model: state.model,
    variant: state.variant,
    autoApprove: state.autoApprove,
  };
  const current = record.pick;
  if (
    current &&
    current.engine === pick.engine &&
    current.agent === pick.agent &&
    current.model === pick.model &&
    current.variant === pick.variant &&
    current.autoApprove === pick.autoApprove
  ) {
    return;
  }
  useContextTabsStore.getState().setDraftPick(contextId, pick);
}
