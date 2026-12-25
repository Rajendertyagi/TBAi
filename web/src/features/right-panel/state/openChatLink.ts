import { toast } from "sonner";
import type { WorkspaceRef } from "@shared/workspaceRef";
import { logger } from "../../../lib/logger";
import { openExternalUrl } from "../../../lib/platform";
import { probeConversation } from "../../chat/state/conversationExistence";
import { workspaceRefFromConversation } from "./scopeRef";
import { openWorkbenchContent } from "./workbenchContent";

/**
 * Routing for links rendered inside chat markdown.
 *
 * - http(s) links and URL-shaped http(s) inline code open in the ORIGINATING
 *   chat's workbench scope (resolved from the conversationId supplied through
 *   `OriginatingConversationProvider`), not in whichever chat happens to be
 *   active.
 * - Ctrl/Cmd+Click, middle-click and every non-http(s) scheme (`mailto:`
 *   included) go to the OS browser.
 * - When the origin scope cannot be resolved (draft chat, confirmed-gone
 *   conversation, unreadable probe) the link falls back to the OS browser:
 *   a click is never a dead end, and no scope is ever guessed.
 * - The tab is opened in the ORIGINATING chat's scope bucket. Background
 *   callers go through `focusPanel()`, which only acts for the displayed scope.
 */

/** True for the schemes the workbench Browser may display. */
export function isWorkbenchLinkUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** Resolved scopes by conversation id. A conversation's workspace binding is immutable. */
const resolvedScopes = new Map<string, WorkspaceRef>();
const inFlightScopes = new Map<string, Promise<WorkspaceRef | null>>();

/**
 * Resolve a conversation's canonical workbench scope on the client.
 *
 * Uses the existing one-request conversation probe and mirrors the server's
 * `resolveWorkspaceScopeRef` rule (project chats -> their folder, every other
 * chat -> itself). Only a confirmed `exists` answer resolves; `gone` and
 * `unknown` resolve to null so no scope is invented.
 */
export function resolveConversationScope(conversationId: string): Promise<WorkspaceRef | null> {
  const cached = resolvedScopes.get(conversationId);
  if (cached) return Promise.resolve(cached);
  const running = inFlightScopes.get(conversationId);
  if (running) return running;

  const promise = probeConversation(conversationId)
    .then((probe) => {
      if (probe.status !== "exists") return null;
      const ref = workspaceRefFromConversation(conversationId, probe.data);
      resolvedScopes.set(conversationId, ref);
      return ref;
    })
    .finally(() => {
      inFlightScopes.delete(conversationId);
    });
  inFlightScopes.set(conversationId, promise);
  return promise;
}

/** Open a URL externally, surfacing a blocked popup instead of swallowing it. */
export function openExternalLink(url: string): void {
  openExternalUrl(url).catch((cause: unknown) => {
    logger.error("chat", "link_open_failed", {
      url,
      error: cause instanceof Error ? cause.message : String(cause),
    });
    toast.error("Could not open link.");
  });
}

export interface ChatLinkOptions {
  /** The conversation that rendered the link, from the markdown surface's context. */
  conversationId?: string | null;
  /** Ctrl/Cmd+Click or middle-click: always the OS browser. */
  external?: boolean;
}

/**
 * Route one chat link/code-span click. Synchronous for the external path (a
 * popup must open inside the click stack); the workbench path resolves its
 * scope asynchronously and needs no popup.
 */
export function openChatLink(url: string, options: ChatLinkOptions = {}): void {
  if (options.external || !isWorkbenchLinkUrl(url)) {
    openExternalLink(url);
    return;
  }
  const conversationId = options.conversationId ?? null;
  if (!conversationId) {
    // Draft chat: no conversation scope exists yet - never guess one.
    openExternalLink(url);
    return;
  }
  void resolveConversationScope(conversationId).then((scopeRef) => {
    if (scopeRef) {
      openWorkbenchContent(scopeRef, { kind: "browser", url });
      return;
    }
    logger.debug("right-panel", "chat_link_scope_unresolved", {
      conversationId,
      scheme: url.split(":", 1)[0] ?? "unknown",
    });
    openExternalLink(url);
  });
}
