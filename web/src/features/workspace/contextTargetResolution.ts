/**
 * Pure target resolution for the top workspace-context strip.
 *
 * Given the open conversation refs and their metadata verdicts, decide which
 * chat (if any) selecting a project or the `Chats` entry should activate.
 * Kept free of React and router so the three-valued contract is unit-testable:
 *
 * - `pending`: some open chat's metadata is still loading or failed
 *   (`unknown`) - navigating now could open an unintended draft, so do nothing;
 * - `resolved` with a chat: navigate there;
 * - `resolved` without a chat: confirmed - no open chat belongs to the target.
 */
import type { ConversationProbe } from "../chat/state/conversationExistence";
import type { ProbeMap } from "./state/useOpenChatProbes";

export interface ResolvedChat {
  id: string;
  engine?: "direct" | "opencode";
}

export type TargetResolution = { status: "pending" } | { status: "resolved"; chat?: ResolvedChat };

function resolvedChat(probe: Extract<ConversationProbe, { status: "exists" }>): ResolvedChat {
  return { id: probe.data.id, engine: probe.data.engine };
}

/** The most recent OPEN chat of a project (open order = strip order). */
export function resolveProjectTarget(
  folderId: string,
  openRefs: readonly string[],
  probes: ProbeMap,
): TargetResolution {
  for (const ref of openRefs) {
    const probe = probes[ref];
    if (!probe || probe.status === "unknown") return { status: "pending" };
    if (probe.status === "gone") continue;
    if (probe.data.workspaceMode === "project" && probe.data.workspaceFolderId === folderId) {
      return { status: "resolved", chat: resolvedChat(probe) };
    }
  }
  return { status: "resolved" };
}

/** The current active standalone chat, else the most recent OPEN standalone. */
export function resolveChatsTarget(
  activeRef: string | null,
  openRefs: readonly string[],
  probes: ProbeMap,
): TargetResolution {
  if (activeRef) {
    const probe = probes[activeRef];
    if (!probe || probe.status === "unknown") return { status: "pending" };
    if (probe.status === "exists" && probe.data.workspaceMode !== "project") {
      return { status: "resolved", chat: resolvedChat(probe) };
    }
  }
  for (const ref of openRefs) {
    if (ref === activeRef) continue;
    const probe = probes[ref];
    if (!probe || probe.status === "unknown") return { status: "pending" };
    if (probe.status === "exists" && probe.data.workspaceMode !== "project") {
      return { status: "resolved", chat: resolvedChat(probe) };
    }
  }
  return { status: "resolved" };
}
