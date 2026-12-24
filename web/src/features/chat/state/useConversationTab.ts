import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { threadListAdapter } from "../../../app/adapter";
import { threadEngine } from "../../../adapters/remoteThreadListAdapter";
import { ConversationNotFoundError } from "./conversationExistence";
import { logger } from "../../../lib/logger";
import { ROUTES } from "../../../config/routes";
import { usePreferencesStore } from "../../preferences/state/preferencesStore";
import { evictIfGone } from "./tabReconciliation";
import {
  NEW_DRAFT_TAB_ID,
  displayedContextKey,
  routeStillReferencesRef,
  threadUrl,
  urlForTab,
  useChatTabsStore,
  visibleTabs,
} from "./chatTabs";
import { useWelcomeEngineStore } from "./welcomeEngine";
import { resetDraftPickForDisplayedContext } from "../../workspace/state/draftEngineSync";
import { useContextTabsStore } from "../../workspace/state/contextTabsStore";
import { tabBelongsToContext } from "../../workspace/state/workspaceContext";
import { markValidationRedirect } from "../../workspace/routeFocus";

/**
 * Route?tab presentation binding with existence validation.
 *
 * Opens local presentation for the route id, then verifies the conversation
 * still exists server-side. A deleted/missing id closes every tab pointing at
 * it (confirmed-gone only). Presentation binding only: never mutates shared
 * membership, never resurrects a closed shared tab. A valid existing
 * conversation not in shared membership becomes a local detached presentation.
 */
export function useConversationTab(
  ref: string | undefined,
  kind: "chat" | "agent",
): { isDraft: boolean } {
  const navigate = useNavigate();
  const location = useLocation();
  const isDraft = kind === "chat" && (!ref || ref === NEW_DRAFT_TAB_ID);

  useEffect(() => {
    if (isDraft) {
      useChatTabsStore.getState().presentChat(NEW_DRAFT_TAB_ID);
      return;
    }
    if (!ref) return;
    const state = useChatTabsStore.getState();
    if (kind === "chat") state.presentChat(ref);
    else state.presentAgent(ref);

    // Mark detached if not in shared membership (local presentation only).
    const shared = usePreferencesStore.getState().snapshot?.sharedTabs ?? [];
    if (!shared.some((t) => t.ref === ref)) {
      useChatTabsStore.getState().markDetached(ref);
    } else {
      useChatTabsStore.getState().clearDetached(ref);
    }

    let cancelled = false;
    void (async () => {
      try {
        const meta = await threadListAdapter.fetch(ref);
        if (cancelled) return;
        const engine = threadEngine(meta);
        if (kind === "agent" && engine !== "opencode") {
          logger.info("chat", "tab_engine_mismatch", {
            threadId: ref,
            expected: "opencode",
            actual: engine,
          });
          const target = threadUrl(ref, engine);
          // Validation owns this route correction; focus sync must not write
          // the URL while the pathname still addresses the mismatched ref.
          markValidationRedirect(ref, target);
          useChatTabsStore.getState().presentChat(ref);
          navigate(target, { replace: true });
          return;
        }
        if (kind === "chat" && engine === "opencode") {
          logger.info("chat", "tab_engine_mismatch", {
            threadId: ref,
            expected: "direct",
            actual: engine,
          });
          const target = threadUrl(ref, engine);
          markValidationRedirect(ref, target);
          useChatTabsStore.getState().presentAgent(ref);
          navigate(target, { replace: true });
          return;
        }
      } catch (err) {
        if (cancelled) return;
        if (!(err instanceof ConversationNotFoundError)) {
          logger.debug("chat", "tab_reconcile_probe_failed", {
            threadId: ref,
            kind,
            errorType: err instanceof Error ? err.name : typeof err,
            message: "conversation validation unknown, retaining",
          });
          return;
        }
        logger.info("chat", "tab_reconcile_gone", { threadId: ref, kind });
        evictIfGone(ref, "gone");
        if (routeStillReferencesRef(location.pathname, ref)) {
          // The draft is the FALLBACK, not a neighbour: a close that already
          // opened a draft must still let the agent intent branch decide.
          // Neighbours come ONLY from the displayed context (same fail-closed
          // predicate as shortcuts/close): a confirmed-gone chat must never
          // yank the window into another project.
          const contexts = useContextTabsStore.getState();
          const displayed = displayedContextKey();
          const tabs = visibleTabs(useChatTabsStore.getState()).filter(
            (t) =>
              t.ref !== NEW_DRAFT_TAB_ID &&
              t.ref !== ref &&
              tabBelongsToContext({
                placedContextId: contexts.chatContextById[t.ref],
                contextKey: displayed,
                isActive: false,
              }),
          );
          const next = tabs[0];
          if (next) {
            const target = urlForTab(next);
            markValidationRedirect(ref, target);
            navigate(target, { replace: true });
          } else if (kind === "agent") {
            // Preserve Code/OpenCode intent for the fallback draft ON ITS OWN
            // context draft record (window-local): the draft effect restores
            // that pick when the draft mounts, so no route state or
            // module-global handoff is needed - and the intent can never leak
            // into another context's draft or a later unrelated draft (the
            // record is discarded/reset with the draft itself).
            const contextKey = displayedContextKey();
            const contexts = useContextTabsStore.getState();
            contexts.ensureDraft(contextKey);
            contexts.setDraftPick(contextKey, {
              engine: "opencode",
              agent: "",
              model: "",
              variant: "",
              autoApprove: useWelcomeEngineStore.getState().autoApprove,
            });
            markValidationRedirect(ref, ROUTES.CHAT_NEW);
            navigate(ROUTES.CHAT_NEW, { replace: true });
          } else {
            markValidationRedirect(ref, ROUTES.CHAT_NEW);
            navigate(ROUTES.CHAT_NEW, { replace: true });
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isDraft, kind, ref, navigate, location.pathname]);

  useEffect(() => {
    if (!(kind === "chat" && isDraft)) return;
    // Restore this context draft's own pick - including a validation-fallback
    // OpenCode pick recorded on its record - or reset a fresh draft clean.
    // Context switches while staying on the draft route are handled by
    // WorkspaceContexts restoring the newly displayed context's pick.
    resetDraftPickForDisplayedContext();
  }, [kind, isDraft]);

  return { isDraft };
}
