import { useMemo } from "react";
import { AssistantRuntimeProvider, useAuiState } from "@assistant-ui/react";
import { threadListAdapter } from "../../../app/adapter";
import { useAppChatRuntime } from "../../../runtime";
import { ChatWindow } from "../../../components/ChatWindow";
import { ChatHeader } from "../../chat/components/ChatHeader";
import { OriginatingConversationProvider } from "../../chat/context/originatingConversation";
import { usePublishChatSend } from "../../right-panel/browser/fixWithAi";
import { ArtifactSourceBridge } from "../../right-panel/artifact/liveSource";
import { createDirectAuiConfig, DirectDataUIs, DirectHostProvider } from "./directHost";

// Stable identity: a fresh closure each render can cause needless runtime
// reconfiguration. Panel hosts never rebind their thread from the runtime.
// Draft materialization is deliberately NOT done here — that belongs to the
// Phase 5a draft-aware host, which wires resolveDraftId into this callback.
const noopThreadIdChange = () => {};

/**
 * A single Direct Chat content host. Owns its own runtime for `threadId`, so
 * multiple hosts can be live simultaneously and independently. The runtime's
 * lifetime is this component's lifetime — unmounting disposes only this host.
 *
 * Composition parity with the routed `ChatView`: `ChatHeader` + `ChatWindow`
 * live inside the SAME per-host assistant-ui provider, and the shared Direct
 * config/data-UI contract supplies tools, suggestions, progress and compaction
 * (see `directHost.tsx`). `ChatHeader` receives the exact `threadId` this host
 * is bound to, so its rename/archive/delete/copy-id/open-in-code/new-chat
 * actions target the correct conversation. For a draft (`isDraft`) the header
 * shows draft-appropriate actions and the runtime never materializes it.
 */
export function DirectChatHost({
  threadId,
  isDraft = false,
}: {
  threadId: string;
  isDraft?: boolean;
}) {
  return (
    <DirectHostProvider>
      <DirectChatInner threadId={threadId} isDraft={isDraft} />
    </DirectHostProvider>
  );
}

function DirectChatInner({ threadId, isDraft }: { threadId: string; isDraft: boolean }) {
  const runtime = useAppChatRuntime(threadListAdapter, threadId, noopThreadIdChange);
  // The tools/suggestions config belongs to THIS provider — the one that
  // installs the client scope `part.toolUI` reads. Stable for the host's life.
  const config = useMemo(() => createDirectAuiConfig(), []);
  return (
    <AssistantRuntimeProvider runtime={runtime} config={config}>
      <DirectDataUIs />
      <DirectSendBridge threadId={threadId} isDraft={isDraft} />
      {/* Artifact source registry: this host's live messages, keyed by the
          conversation the runtime renders. A draft has no persisted id. */}
      <ArtifactSourceBridge conversationId={isDraft ? null : threadId} />
      <div
        className="flex h-full min-h-0 flex-col"
        data-testid="direct-chat-host"
        data-thread-id={threadId}
        data-is-draft={isDraft}
      >
        <div data-testid="direct-conversation-header" data-conversation-id={threadId}>
          <ChatHeader threadId={threadId} />
        </div>
        <div className="min-h-0 flex-1">
          {/* Message-originating identity: a link clicked in THIS host targets
              this chat's workbench scope, never whichever chat is active. A
              draft has no conversation id yet. */}
          <OriginatingConversationProvider conversationId={isDraft ? null : threadId}>
            <ChatWindow isDraft={isDraft} />
          </OriginatingConversationProvider>
        </div>
      </div>
    </AssistantRuntimeProvider>
  );
}

/**
 * Publishes this host's send action to the hoisted workbench (see
 * `right-panel/state/chatSendBridge`). A draft has no conversation scope yet.
 */
/** Publish this host's send action to the hoisted workbench. */
export function DirectSendBridge({ threadId, isDraft }: { threadId: string; isDraft: boolean }) {
  // `s.optional` is the documented non-throwing seam: outside a runtime
  // provider (a host mounted in a composition without the full assistant-ui
  // provider) the scope resolves to undefined instead of throwing.
  const custom = useAuiState((s) => s.optional.threadListItem?.custom) as
    | { workspaceMode?: string | null; workspaceFolderId?: string | null }
    | undefined;
  usePublishChatSend(isDraft ? null : threadId, custom ?? null);
  return null;
}
