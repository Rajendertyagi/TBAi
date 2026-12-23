/**
 * Draft-aware Direct host for an unsent `chat:new` conversation.
 *
 * There is one draft host per workspace context, each in its own Dockview
 * layout. Unlike `DirectChatHost` (which deliberately uses
 * `noopThreadIdChange`), this host wires the runtime's thread-id-change
 * callback to the per-context draft ownership: when `adapter.initialize()`
 * produces an id, it is bound to the ORIGINATING context's draft record (never
 * to the currently selected tab, which may be another context by then).
 * Materialization itself stays owned by `adapter.initialize()` (one
 * idempotency key replayed per context draft).
 */
import { useCallback, useMemo } from "react";
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { createRemoteThreadListAdapter } from "../../../adapters/remoteThreadListAdapter";
import { useAppChatRuntime } from "../../../runtime";
import { ChatWindow } from "../../../components/ChatWindow";
import { ChatHeader } from "../../chat/components/ChatHeader";
import { NEW_DRAFT_TAB_ID, useChatTabsStore } from "../../chat/state/chatTabs";
import { getWelcomeEngineSnapshot } from "../../chat/state/welcomeEngine";
import { peekMaterializedEngine } from "../../chat/state/materializeDraft";
import { useWorkspaceContextKey } from "../state/workspaceContextProvider";
import { logger } from "../../../lib/logger";
import { createDirectAuiConfig, DirectDataUIs, DirectHostProvider } from "./directHost";

/** Mount exactly one of these per context's `chat:new` draft panel. */
export function DraftChatHost() {
  return (
    <DirectHostProvider>
      <DraftChatInner />
    </DirectHostProvider>
  );
}

function DraftChatInner() {
  const contextKey = useWorkspaceContextKey();
  // A context-bound adapter instance: `initialize()` needs the owning context
  // and it is not a hook, so it is captured here rather than read globally.
  const adapter = useMemo(
    () => createRemoteThreadListAdapter({ draftContext: () => contextKey }),
    [contextKey],
  );
  // The callback fires once when the new-thread runtime reports the id
  // returned by `initialize()`. Binding is scoped to the context that owns
  // this host; `resolveDraftId` only moves the window selection when that
  // context is the displayed one and the selection still points at its draft.
  const onThreadIdChange = useCallback(
    (id: string | undefined) => {
      if (!id) return;
      logger.info("app", "runtime.bind", { threadId: id, context: contextKey ?? "chats" });
      useChatTabsStore
        .getState()
        .resolveDraftId(
          id,
          peekMaterializedEngine(id) ?? getWelcomeEngineSnapshot().engine,
          contextKey ?? undefined,
        );
    },
    [contextKey],
  );

  // `undefined` makes this a new-thread runtime: the first send runs
  // `adapter.initialize()`, the single materialization owner, which reports the
  // new id through the callback above. No draft is materialized here directly.
  const runtime = useAppChatRuntime(adapter, undefined, onThreadIdChange);
  // Same contract as DirectChatHost: the shared config belongs to THIS provider.
  const config = useMemo(() => createDirectAuiConfig(), []);
  return (
    <AssistantRuntimeProvider runtime={runtime} config={config}>
      <DirectDataUIs />
      <div
        className="flex h-full min-h-0 flex-col"
        data-testid="draft-chat-host"
        data-thread-id={NEW_DRAFT_TAB_ID}
        data-context={contextKey ?? "chats"}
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
