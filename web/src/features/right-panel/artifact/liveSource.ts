/**
 * Publish the MOUNTED chat's live messages for the artifact source registry.
 *
 * Owner of the registry: the right-panel feature (`state/artifactSource.ts`)
 * - it is where an Artifact tab's source is resolved. Owner of the runtime:
 * the chat host. So this hook is the seam: the right-panel owns what is
 * published (message id + ordered parts, the same indexes the artifact
 * identity provider records), and each chat host calls it inside its own
 * `AssistantRuntimeProvider` (next to the existing send bridge), because only
 * the host knows which conversation its runtime is bound to.
 *
 * The getter reads the runtime at RESOLVE time instead of mirroring messages
 * into state: no re-render churn while streaming, and a stale tab can never
 * read a snapshot that was correct earlier. A runtime that is not (or no
 * longer) bound answers empty, which makes the resolver fall back to the
 * stored conversation - never an invented message.
 */

import { useEffect } from "react";
import { useAui, type AssistantClient } from "@assistant-ui/react";
import { publishLiveConversationSource, type ArtifactSourceMessage } from "../state/artifactSource";

/**
 * The runtime's messages in the resolver's normalized shape.
 *
 * `parts` is the runtime order - the exact list the markdown identity provider
 * indexes with `s.message.parts.indexOf(s.part)` - so a fence's part id keeps
 * meaning the same thing here as when it was created.
 */
function readRuntimeMessages(aui: AssistantClient): ArtifactSourceMessage[] {
  try {
    return aui.thread.getState().messages.map((message) => ({
      id: message.id,
      parts: message.parts.map((part) => ({
        type: part.type,
        ...(part.type === "text"
          ? {
              text: part.text,
              // Only the streaming signal is carried: a settled part omits the
              // key entirely, so the normalized shape stays minimal.
              ...(part.status?.type === "running" ? { status: "running" } : {}),
            }
          : {}),
      })),
    }));
  } catch {
    // No bound thread (disposed runtime): report nothing, never a guess.
    return [];
  }
}

/**
 * Publish this host's live source for `conversationId` while mounted.
 *
 * @param conversationId The conversation this runtime renders, or null for a
 *   draft (nothing is persisted yet, so no ref can point at it).
 */
export function usePublishLiveArtifactSource(conversationId: string | null): void {
  const aui = useAui();
  useEffect(() => {
    if (!conversationId) return;
    return publishLiveConversationSource(conversationId, {
      messages: () => readRuntimeMessages(aui),
    });
  }, [aui, conversationId]);
}

/**
 * Mount-point helper for a chat host: publishes and renders nothing.
 * Kept beside the hook so a host imports one module, not a hook it must
 * remember to call inside the right provider.
 */
export function ArtifactSourceBridge({ conversationId }: { conversationId: string | null }) {
  usePublishLiveArtifactSource(conversationId);
  return null;
}
