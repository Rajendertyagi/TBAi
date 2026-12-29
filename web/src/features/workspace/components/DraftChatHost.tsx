/**
 * Draft-aware Direct host for an unsent conversation (`draft:<draftId>`).
 *
 * Unlike `DirectChatHost` (which uses `noopThreadIdChange`), this host wires
 * `onThreadIdChange` to materialize its enclosing Dockview panel in place via
 * `DraftIdentity.materializePanel()` (`api.updateParameters()`), record context
 * placement, and resolve the draft in `chatTabs`. The immutable Dockview panel
 * and its assistant-ui runtime stay mounted so the live Direct stream is never
 * interrupted.
 *
 * Once materialized, `conversationId` becomes the real conversation id and ONLY
 * the presentation props (header, window, bridges) switch to bound-conversation
 * identity — `useAppChatRuntime` keeps `threadId: undefined` and the same
 * adapter, so the runtime instance is never re-keyed or remounted.
 */
import { useCallback, useMemo, useRef } from "react";
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { createRemoteThreadListAdapter } from "../../../adapters/remoteThreadListAdapter";
import { useAppChatRuntime } from "../../../runtime";
import { ChatWindow } from "../../../components/ChatWindow";
import { ChatHeader } from "../../chat/components/ChatHeader";
import { OriginatingConversationProvider } from "../../chat/context/originatingConversation";
import { agentKey, chatKey, NEW_DRAFT_TAB_ID, useChatTabsStore } from "../../chat/state/chatTabs";
import { peekMaterializedEngine } from "../../chat/state/materializeDraft";
import { useContextTabsStore } from "../state/contextTabsStore";
import { CHATS_CONTEXT } from "../state/workspaceContext";
import { useDraftIdentity, useWorkspaceContextKey } from "../state/workspaceContextProvider";
import { logger } from "../../../lib/logger";
import { ArtifactSourceBridge } from "../../right-panel/artifact/liveSource";
import { createDirectAuiConfig, DirectDataUIs, DirectHostProvider } from "./directHost";
import { DirectSendBridge } from "./DirectChatHost";

/** Mount inside a draft panel (`draft:<draftId>`). */
export function DraftChatHost({ conversationId = null }: { conversationId?: string | null }) {
  return (
    <DirectHostProvider>
      <DraftChatInner conversationId={conversationId} />
    </DirectHostProvider>
  );
}

function DraftChatInner({ conversationId }: { conversationId: string | null }) {
  const draftIdentity = useDraftIdentity();
  const workspaceContextKey = useWorkspaceContextKey();
  const contextKey = draftIdentity?.contextKey ?? workspaceContextKey;
  const draftId = draftIdentity?.draftId ?? null;
  const materializedIdRef = useRef<string | null>(null);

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
      if (!id || materializedIdRef.current === id) return;
      materializedIdRef.current = id;
      const owner = contextKey ?? CHATS_CONTEXT;
      const engine = peekMaterializedEngine(id) ?? "direct";
      logger.info("app", "runtime.bind", { threadId: id, context: owner, draftId });
      draftIdentity?.materializePanel(engine === "opencode" ? agentKey(id) : chatKey(id), engine);
      useContextTabsStore.getState().placeChat(id, owner);
      useChatTabsStore.getState().resolveDraftId(id, engine, owner, draftId ?? undefined);
    },
    [contextKey, draftId, draftIdentity],
  );

  // Stable new-thread runtime: never re-keyed when presentation switches to the
  // materialized conversation id.
  const runtime = useAppChatRuntime(adapter, undefined, onThreadIdChange);
  const config = useMemo(() => createDirectAuiConfig(), []);
  const isDraft = conversationId === null;
  const headerThreadId = conversationId ?? NEW_DRAFT_TAB_ID;

  return (
    <AssistantRuntimeProvider runtime={runtime} config={config}>
      <DirectDataUIs />
      <DirectSendBridge threadId={conversationId ?? ""} isDraft={isDraft} />
      <ArtifactSourceBridge conversationId={conversationId} />
      <div
        className="flex h-full min-h-0 flex-col"
        data-testid="draft-chat-host"
        data-thread-id={headerThreadId}
        data-draft-id={draftId ?? undefined}
        data-context={contextKey ?? CHATS_CONTEXT}
        data-is-draft={isDraft ? "true" : "false"}
      >
        <div data-testid="direct-conversation-header" data-conversation-id={headerThreadId}>
          <ChatHeader threadId={headerThreadId} />
        </div>
        <div className="min-h-0 flex-1">
          <OriginatingConversationProvider conversationId={conversationId}>
            <ChatWindow isDraft={isDraft} />
          </OriginatingConversationProvider>
        </div>
      </div>
    </AssistantRuntimeProvider>
  );
}
