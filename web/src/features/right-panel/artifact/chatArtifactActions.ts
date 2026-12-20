/**
 * Artifact actions offered by chat code fences: Pop out and Update current
 * artifact.
 *
 * Ownership: the right-panel feature, because both actions open or mutate
 * right-panel tabs. The fence renderers (`StreamdownCode`,
 * `streamdownMermaid`) only supply identity, language and streaming state.
 *
 * Rules this module implements (never heuristics):
 *
 * - Pop out opens - or focuses - the Artifact tab of THIS fence's
 *   `ArtifactRef`. The tab id is ref-derived, so a second pop-out of the same
 *   fence cannot create a duplicate.
 * - Update current appends the fence's ref to the artifact tab that is
 *   ACTIVE in the scope the workbench currently displays. No active Artifact
 *   tab means no write, and the reader is told why.
 * - A streaming fence offers both actions disabled: its source is incomplete,
 *   so the resolver would index a half-written fence.
 * - No fence identity (outside the chat markdown provider) means no action at
 *   all.
 */

import { toast } from "sonner";
import type { WorkspaceRef } from "@shared/workspaceRef";
import { logger } from "@/lib/logger";
import { NEW_DRAFT_TAB_ID, parseTabKey, useChatTabsStore } from "../../chat/state/chatTabs";
import { useOriginatingConversationId } from "../../chat/context/originatingConversation";
import { useDesktopLayout } from "../../desktop/state/desktopLayout";
import { rightPanelConfig } from "../config";
import type { ArtifactFenceIdentity } from "../state/artifactIdentity";
import { resolveConversationScope } from "../state/openChatLink";
import { useRightPanelStore, type ArtifactRef } from "../state/rightPanelStore";
import { workspaceRefKey } from "../state/scopeRef";
import { openWorkbenchContent } from "../state/workbenchContent";

const copy = rightPanelConfig.copy;

/**
 * Fence languages whose source can be popped out as an Artifact. The renderer
 * decides which fence reached this module (StreamdownCode for the code kinds,
 * the Mermaid renderer for mermaid), so this is the shared allowlist, not a
 * second dispatch.
 */
const ARTIFACT_FENCE_LANGUAGES: ReadonlySet<string> = new Set([
  "html",
  "htm",
  "svg",
  "json",
  "markdown",
  "md",
  "mermaid",
  // The JSX dialect routes to the React sandbox; plain ts/js stays code.
  "tsx",
  "jsx",
]);

/** Whether a fence language resolves to an Artifact kind. */
export function isArtifactFenceLanguage(language: string): boolean {
  return ARTIFACT_FENCE_LANGUAGES.has(language.toLowerCase());
}

/**
 * The source ref of one fence, or null when either half of the identity is
 * absent (a draft chat has no conversation id yet).
 */
export function fenceArtifactRef(
  conversationId: string | null,
  identity: ArtifactFenceIdentity | null,
): ArtifactRef | null {
  if (!conversationId || identity === null) return null;
  return { conversationId, messageId: identity.messageId, partId: identity.partId };
}

/**
 * Report a failed scope probe for one fence action.
 *
 * The click handlers are fire-and-forget (`void action(...)`), so the failure
 * is consumed HERE instead of escaping as an unhandled rejection. The log is
 * structured and content-free - action, scope id and a coarse error type only;
 * the error's own message is never logged or shown, because it can echo server
 * or model content. The toast is the non-destructive user-facing fallback.
 */
function reportScopeFailure(
  action: "open" | "update",
  conversationId: string,
  cause: unknown,
): void {
  logger.error("right-panel", "artifact_scope_resolve_failed", {
    action,
    conversationId,
    reason: "scope_probe_failed",
    errorType: cause instanceof Error ? cause.name : typeof cause,
  });
  toast.error(copy.artifactUnavailable);
}

/**
 * Open (or focus) the Artifact tab for `ref` in the originating chat's
 * resolved scope.
 *
 * An explicit user click may retarget the DISPLAY: a pin on another scope
 * would hide the tab that was just opened, so it is released - the same rule
 * chat link clicks follow. Background callers never come through here.
 *
 * A failed scope probe is reported (log + toast) and resolves to null.
 */
export async function openFenceArtifact(ref: ArtifactRef): Promise<string | null> {
  let scope: WorkspaceRef | null;
  try {
    scope = await resolveConversationScope(ref.conversationId);
  } catch (cause) {
    reportScopeFailure("open", ref.conversationId, cause);
    return null;
  }
  if (!scope) return null;
  const tabId = openWorkbenchContent(scope, { kind: "artifact", artifactRef: ref });
  if (tabId) {
    const pinned = useRightPanelStore.getState().pinnedScopeRef;
    if (pinned && workspaceRefKey(pinned) !== workspaceRefKey(scope)) {
      useRightPanelStore.getState().unpinScope();
    }
  }
  return tabId;
}

/**
 * The scope the workbench displays right now: the pin when set, else the
 * active chat's resolved scope. Reads state at call time - never a render-time
 * snapshot.
 */
export async function resolveDisplayedScope(): Promise<WorkspaceRef | null> {
  const pinned = useRightPanelStore.getState().pinnedScopeRef;
  if (pinned) return pinned;
  const activeKey = useChatTabsStore.getState().localActiveKey;
  const parsed = activeKey ? parseTabKey(activeKey) : null;
  if (!parsed || parsed.ref === NEW_DRAFT_TAB_ID) return null;
  return resolveConversationScope(parsed.ref);
}

/**
 * Append `ref` as a version of the active Artifact tab of the displayed scope.
 *
 * Feedback belongs to the action: no displayed scope or no active Artifact
 * tab shows the no-target notice, a failed scope probe is reported (log +
 * toast) - the caller is fire-and-forget and must never see a rejection.
 *
 * @returns Whether a version was written (or the ref was already selected).
 */
export async function updateActiveArtifact(ref: ArtifactRef): Promise<boolean> {
  let scope: WorkspaceRef | null;
  try {
    scope = await resolveDisplayedScope();
  } catch (cause) {
    reportScopeFailure("update", ref.conversationId, cause);
    return false;
  }
  if (!scope) {
    toast.info(copy.updateCurrentNoTarget);
    return false;
  }
  const updated = useRightPanelStore.getState().appendVersionToActiveArtifact(scope, ref);
  if (!updated) {
    toast.info(copy.updateCurrentNoTarget);
    return false;
  }
  useDesktopLayout.getState().setRightPanelVisible(true);
  return true;
}

export interface ArtifactFenceActionsState {
  /** Undefined when the fence is unsupported or has no identity. */
  popOut: (() => void) | undefined;
  updateCurrent: (() => void) | undefined;
  /** Non-null disables both actions: the fence is still streaming. */
  disabledReason: string | null;
}

/**
 * Wire one fence's actions to the right-panel stores.
 *
 * @param identity The fence's claimed identity, or null outside chat markdown.
 * @param language The fence info language.
 * @param streaming Whether the fence is still arriving (source incomplete).
 */
export function useArtifactFenceActions({
  identity,
  language,
  streaming,
}: {
  identity: ArtifactFenceIdentity | null;
  language: string;
  streaming: boolean;
}): ArtifactFenceActionsState {
  const conversationId = useOriginatingConversationId();
  const ref = fenceArtifactRef(conversationId, identity);
  if (ref === null || !isArtifactFenceLanguage(language)) {
    return { popOut: undefined, updateCurrent: undefined, disabledReason: null };
  }
  return {
    popOut: () => {
      void openFenceArtifact(ref);
    },
    updateCurrent: () => {
      // The action reports its own outcome (written, no target, or failed).
      void updateActiveArtifact(ref);
    },
    disabledReason: streaming ? copy.artifactSourceIncomplete : null,
  };
}
