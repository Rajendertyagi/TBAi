import { useEffect, useRef } from "react";
import { useLocation, useNavigate, type Location } from "react-router";
import { threadListAdapter } from "../../../app/adapter";
import { threadEngine } from "../../../adapters/remoteThreadListAdapter";
import { ConversationNotFoundError } from "./conversationExistence";
import { logger } from "../../../lib/logger";
import { ROUTES } from "../../../config/routes";
import { usePreferencesStore } from "../../preferences/state/preferencesStore";
import { evictIfGone } from "./tabReconciliation";
import {
  NEW_DRAFT_TAB_ID,
  routeStillReferencesRef,
  threadUrl,
  urlForTab,
  useChatTabsStore,
  visibleTabs,
} from "./chatTabs";
import { useWelcomeEngineStore } from "./welcomeEngine";
import { resetDraftPickForDisplayedContext } from "../../workspace/state/draftEngineSync";
import { markValidationRedirect } from "../../workspace/routeFocus";

/**
 * One-shot navigation intent for a draft reached because a missing Code/agent
 * conversation had no surviving tab. Scoped to this navigation entry and
 * consumed during draft initialization; never persisted as a user preference.
 */
const DRAFT_FALLBACK_INTENT_KEY = "tbaiDraftFallback" as const;
const DRAFT_FALLBACK_CONSUMED_KEY = "tbaiDraftFallbackConsumed" as const;

type DraftFallbackIntent = { engine: "opencode" };

function readDraftFallbackIntent(location: Location): DraftFallbackIntent | null {
  const state = location.state as Record<string, unknown> | null | undefined;
  const intent = state?.[DRAFT_FALLBACK_INTENT_KEY] as DraftFallbackIntent | undefined;
  return intent?.engine === "opencode" ? intent : null;
}

function hasConsumedDraftFallbackIntent(location: Location): boolean {
  const state = location.state as Record<string, unknown> | null | undefined;
  return state?.[DRAFT_FALLBACK_CONSUMED_KEY] === "opencode";
}

function consumeDraftFallbackIntentState(state: unknown): Record<string, unknown> | null {
  if (!state || typeof state !== "object") return null;
  const rest = { ...(state as Record<string, unknown>) };
  if (!(DRAFT_FALLBACK_INTENT_KEY in rest)) return rest;
  delete rest[DRAFT_FALLBACK_INTENT_KEY];
  rest[DRAFT_FALLBACK_CONSUMED_KEY] = "opencode";
  return rest;
}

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
  const consumedFallbackKeyRef = useRef<string | null>(null);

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
          const tabs = visibleTabs(useChatTabsStore.getState());
          const next = tabs.find((t) => t.ref !== ref);
          if (next) {
            const target = urlForTab(next);
            markValidationRedirect(ref, target);
            navigate(target, { replace: true });
          } else if (kind === "agent") {
            // Preserve Code/OpenCode intent for the fallback draft without
            // persisting it as the user's default engine preference.
            useWelcomeEngineStore.setState({
              engine: "opencode",
              agent: "",
              model: "",
              variant: "",
            });
            markValidationRedirect(ref, ROUTES.CHAT_NEW);
            navigate(ROUTES.CHAT_NEW, {
              replace: true,
              state: {
                [DRAFT_FALLBACK_INTENT_KEY]: { engine: "opencode" } satisfies DraftFallbackIntent,
              },
            });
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
    const fallback = readDraftFallbackIntent(location);
    if (fallback) {
      if (consumedFallbackKeyRef.current !== location.key) {
        consumedFallbackKeyRef.current = location.key;
        // One-shot fallback from a missing Code conversation: preserve OpenCode
        // intent for this draft entry only (no preference persistence).
        useWelcomeEngineStore.setState({
          engine: "opencode",
          agent: "",
          model: "",
          variant: "",
        });
        const consumedState = consumeDraftFallbackIntentState(location.state);
        if (consumedState) {
          navigate(location.pathname, { replace: true, state: consumedState });
        }
      }
      return;
    }
    if (hasConsumedDraftFallbackIntent(location)) {
      // Intent was already consumed for this draft history entry; preserve the
      // initialized OpenCode draft without re-triggering from a stale marker.
      consumedFallbackKeyRef.current = location.key;
      useWelcomeEngineStore.setState({
        engine: "opencode",
        agent: "",
        model: "",
        variant: "",
      });
      return;
    }
    consumedFallbackKeyRef.current = null;
    // Reset the picker for a fresh draft - except when this context's draft
    // already owns a pick (per-context draft identity): switching contexts must
    // not wipe the engine/model the draft was configured with.
    resetDraftPickForDisplayedContext();
  }, [kind, isDraft, location, location.key, location.pathname, location.state, navigate]);

  return { isDraft };
}
