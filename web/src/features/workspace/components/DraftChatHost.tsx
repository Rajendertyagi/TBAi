/**
 * Draft-aware Direct host for an unsent conversation (`draft:<draftId>`).
 *
 * Unlike `DirectChatHost` (which uses `noopThreadIdChange`), this host wires
 * `onThreadIdChange` to materialize its enclosing Dockview panel in place via
 * `DraftIdentity.materializePanel()` (`api.updateParameters()`), record context
 * placement, and resolve the draft in `chatTabs`. The immutable Dockview panel
 * stays mounted so the live Direct stream is never interrupted.
 */
import { useCallback, useMemo } from "react";
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { createRemoteThreadListAdapter } from "../../../adapters/remoteThreadListAdapter";
import { useAppChatRuntime } from "../../../runtime";
import { ChatWindow } from "../../../components/ChatWindow";
import { ChatHeader } from "../../chat/components/ChatHeader";
import { agentKey, chatKey, NEW_DRAFT_TAB_ID, useChatTabsStore } from "../../chat/state/chatTabs";
import { peekMaterializedEngine } from "../../chat/state/materializeDraft";
import { useContextTabsStore } from "../state/contextTabsStore";
import { CHATS_CONTEXT } from "../state/workspaceContext";
import { useDraftIdentity, useWorkspaceContextKey } from "../state/workspaceContextProvider";
import { logger } from "../../../lib/logger";
import { createDirectAuiConfig, DirectDataUIs, DirectHostProvider } from "./directHost";

/** Mount inside a draft panel (`draft:<draftId>`). */
export function DraftChatHost() {
  return (
    <DirectHostProvider>
      <DraftChatInner />
    </DirectHostProvider>
  );
}

function DraftChatInner() {
  const draftIdentity = useDraftIdentity();
  const workspaceContextKey = useWorkspaceContextKey();
  const contextKey = draftIdentity?.contextKey ?? workspaceContextKey;
  const draftId = draftIdentity?.draftId ?? null;

  const adapter = useMemo(
    () =>
      createRemoteThreadListAdapter({
        draftContext: () => contextKey,
        draftId: () => draftId,
      }),
    [contextKey, draftId],
  );

  const onThreadIdChange = useCallback(
    (id: string | undefined) => {
      if (!id) return;
      const owner = contextKey ?? CHATS_CONTEXT;
      const engine = peekMaterializedEngine(id) ?? "direct";
      logger.info("app", "runtime.bind", { threadId: id, context: owner, draftId });
      draftIdentity?.materializePanel(engine === "opencode" ? agentKey(id) : chatKey(id), engine);
      useContextTabsStore.getState().placeChat(id, owner);
      useChatTabsStore.getState().resolveDraftId(id, engine, owner, draftId ?? undefined);
    },
    [contextKey, draftId, draftIdentity],
  );

  const runtime = useAppChatRuntime(adapter, undefined, onThreadIdChange);
  const config = useMemo(() => createDirectAuiConfig(), []);

  return (
    <AssistantRuntimeProvider runtime={runtime} config={config}>
      <DirectDataUIs />
      <div
        className="flex h-full min-h-0 flex-col"
        data-testid="draft-chat-host"
        data-thread-id={NEW_DRAFT_TAB_ID}
        data-draft-id={draftId ?? undefined}
        data-context={contextKey ?? CHATS_CONTEXT}
        data-is-draft="true"
      >
        <div data-testid="direct-conversation-header" data-conversation-id={NEW_DRAFT_TAB_ID}>
          <ChatHeader threadId={NEW_DRAFT_TAB_ID} />
        </div>
        <div className="min-h-0 flex-1">
          <ChatWindow isDraft />
        </div>
      </div>
    </AssistantRuntimeProvider>
  );
}
