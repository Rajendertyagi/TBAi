/**
 * "Fix with AI" / "Send to Chat" for the Browser toolbar.
 *
 * This is the exact pattern of the Mermaid error card (commit e84e5c9,
 * `web/src/components/assistant-ui/elements/streamdownMermaid.tsx`):
 *
 * - dispatch through the ACTIVE runtime (`useAui` / `aui.thread().append`), so
 *   it behaves identically in Direct Chat and OpenCode Chat - no engine branch;
 * - the `optional.thread` accessor is the only render-safe read; the
 *   non-optional accessors are confined to the click handler, which re-reads
 *   the running / send-disabled / offline gates LIVE instead of trusting the
 *   values its render captured;
 * - a synchronous ref guard stops a second dispatch in the same tick, before
 *   React could commit the disabled state (the disabled attribute alone is
 *   one render behind).
 *
 * The toolbar itself is hoisted outside every runtime provider, so a chat
 * host inside its runtime publishes its send action through the bridge in
 * `../state/chatSendBridge`; the toolbar dispatches through the entry for the
 * displayed scope. The gates above are unchanged on that path: the published
 * function is the same live-checking runtime send.
 *
 * The prompt builders are pure and receive ONLY the active scope's data: the
 * latest console error, the page URL and the tab title. Nothing from another
 * scope can be in the prompt because nothing else is passed in.
 */
import { useEffect, useRef, useState } from "react";
import { useAui, useAuiState, type RunConfig } from "@assistant-ui/react";
import { useAvailabilityStore } from "../../availability/availabilityStore";
import { NEW_DRAFT_TAB_ID, parseTabKey, useChatTabsStore } from "../../chat/state/chatTabs";
import { resolveChatSendEntry, useChatSendBridgeStore } from "../state/chatSendBridge";
import { workspaceRefFromConversation, workspaceRefKey } from "../state/scopeRef";
import { logger } from "../../../lib/logger";

/** The active page's context - the only inputs a prompt may carry. */
export interface BrowserPageContext {
  /** Page URL, as the relay reports it ("" when unknown). */
  url: string;
  /** Title of the active native tab ("" when unknown). */
  tabTitle: string;
}

/** Page context plus the console error a fix is about. */
export interface BrowserFixContext extends BrowserPageContext {
  /** The latest console error of the active page. */
  error: string;
}

/** Shared context block: exactly URL and tab, nothing else. */
function contextLines(context: BrowserPageContext): string[] {
  return [`URL: ${context.url || "(unknown)"}`, `Tab: ${context.tabTitle || "(untitled)"}`];
}

/**
 * The user prompt behind "Fix with AI": the active page's console error, URL
 * and tab, and one instruction. Pure and deterministic.
 */
export function buildBrowserFixPrompt(context: BrowserFixContext): string {
  return [
    "A browser page reported a console error.",
    "",
    ...contextLines(context),
    `Error: ${context.error}`,
    "",
    "Find the cause and fix it. If the page is served by this project's dev server, edit the project source; otherwise explain the error and the exact fix.",
  ].join("\n");
}

/**
 * The user prompt behind "Send to Chat": the same active-page context, with
 * the console error only when one exists. Pure.
 */
export function buildBrowserSendPrompt(context: BrowserFixContext): string {
  const lines = ["Browser page context:", "", ...contextLines(context)];
  if (context.error) lines.push(`Last console error: ${context.error}`);
  return lines.join("\n");
}

/**
 * The append payload for both actions: one ordinary user text message that
 * starts a run with the composer's current run config (the shape GenUI's form
 * submit and the Mermaid fix use). Pure, so the exact payload is testable.
 */
export function buildChatAppendInput(prompt: string, runConfig: RunConfig) {
  return {
    role: "user" as const,
    content: [{ type: "text" as const, text: prompt }],
    runConfig,
    startRun: true as const,
  };
}

/** What the active runtime exposes: the send action and its render-time gates. */
export interface ChatSendAction {
  /** Undefined outside a runtime provider and with no bridged chat. */
  send: ((prompt: string) => boolean) | undefined;
  /** Render-time disabled state (running, send-disabled or offline). */
  disabled: boolean;
}

/** The active conversation, or null for no chat / the new draft. */
function useActiveConversationId(): string | null {
  return useChatTabsStore((s) => {
    const parsed = s.localActiveKey ? parseTabKey(s.localActiveKey) : null;
    return parsed && parsed.kind !== "draft" && parsed.ref !== NEW_DRAFT_TAB_ID ? parsed.ref : null;
  });
}

/**
 * Wires a send action to the ACTIVE runtime, or - outside every runtime, as
 * the hoisted workbench is - to the chat host that published for `scopeKey`.
 * See the module header for the e84e5c9 contract this mirrors.
 */
export function useChatSendAction(scopeKey: string | null = null): ChatSendAction {
  const aui = useAui();
  const hasThread = useAuiState((s) => s.optional.thread !== undefined);
  const threadRunning = useAuiState((s) => s.optional.thread?.isRunning ?? false);
  const threadSendDisabled = useAuiState((s) => s.optional.thread?.isSendDisabled ?? false);
  const offline = useAvailabilityStore((state) => state.status === "offline");
  const activeConversationId = useActiveConversationId();
  // Inside a runtime the bridge is irrelevant; selecting null there keeps a
  // host from re-rendering every time another host publishes.
  const bridged = useChatSendBridgeStore((s) =>
    hasThread ? null : resolveChatSendEntry(s.byScope, scopeKey, activeConversationId),
  );

  if (!hasThread) {
    // The panel's own offline subscription stays authoritative even if the
    // publishing host has not re-rendered its mirror yet.
    return bridged
      ? { send: bridged.send, disabled: bridged.disabled || offline }
      : { send: undefined, disabled: false };
  }

  const send = (prompt: string): boolean => {
    try {
      const liveThread = aui.thread.getState();
      if (liveThread.isRunning || liveThread.isSendDisabled) return false;
      if (useAvailabilityStore.getState().status === "offline") return false;
      aui.thread().append(buildChatAppendInput(prompt, aui.composer.getState().runConfig));
      return true;
    } catch (cause) {
      // A disposed runtime must never crash the toolbar; prompt text is never logged.
      logger.warn("right-panel", "browser_fix_with_ai_failed", {
        errorType: cause instanceof Error ? cause.name : typeof cause,
        errorMessage: cause instanceof Error ? cause.message : String(cause),
      });
      return false;
    }
  };

  return { send, disabled: threadRunning || threadSendDisabled || offline };
}

/** Workspace fields a chat row carries (thread custom bag / conversation config). */
export interface ChatWorkspaceFields {
  workspaceMode?: string | null;
  workspaceFolderId?: string | null;
}

/**
 * Publish this chat host's send action for the hoisted workbench.
 *
 * Called INSIDE a runtime provider by every chat host (Direct and OpenCode).
 * The entry is keyed by the scope the conversation resolves to - the project
 * scope for project chats, the chat itself otherwise - so the workbench finds
 * it for the scope it displays. Gates stay live through the published
 * runtime send; `disabled` and active-tab status are mirrored for rendering.
 */
export function usePublishChatSend(
  conversationId: string | null,
  workspace: ChatWorkspaceFields | null,
): void {
  const { send, disabled } = useChatSendAction();
  // A host rendered without the full assistant-ui provider has no runtime to
  // publish: `send` is undefined and nothing is registered. Publishing a dead
  // entry would make the hoisted toolbar enable an action that always refuses.
  const canSend = send !== undefined;
  const sendRef = useRef(send);
  sendRef.current = send;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const active = useChatTabsStore((s) => {
    if (!conversationId || !s.localActiveKey) return false;
    const parsed = parseTabKey(s.localActiveKey);
    return (
      parsed !== null &&
      parsed.kind !== "draft" &&
      parsed.ref !== NEW_DRAFT_TAB_ID &&
      parsed.ref === conversationId
    );
  });
  const activeRef = useRef(active);
  activeRef.current = active;

  const scopeKey = conversationId
    ? workspaceRefKey(workspaceRefFromConversation(conversationId, workspace ?? {}))
    : null;

  const publish = useChatSendBridgeStore((s) => s.publish);
  const withdraw = useChatSendBridgeStore((s) => s.withdraw);
  const setDisabled = useChatSendBridgeStore((s) => s.setDisabled);
  const setActive = useChatSendBridgeStore((s) => s.setActive);

  useEffect(() => {
    if (!scopeKey || !conversationId || !canSend) return;
    const order = publish(scopeKey, {
      conversationId,
      send: (prompt) => sendRef.current?.(prompt) ?? false,
      disabled: disabledRef.current,
      active: activeRef.current,
    });
    return () => withdraw(scopeKey, conversationId, order);
  }, [scopeKey, conversationId, canSend, publish, withdraw]);

  useEffect(() => {
    if (!scopeKey || !conversationId || !canSend) return;
    setDisabled(scopeKey, conversationId, disabled);
  }, [scopeKey, conversationId, canSend, disabled, setDisabled]);

  useEffect(() => {
    if (!scopeKey || !conversationId || !canSend) return;
    setActive(scopeKey, conversationId, active);
  }, [scopeKey, conversationId, canSend, active, setActive]);
}

/** A send action that accepts at most one dispatch per key. */
export interface OneShotSend {
  /** Undefined outside a runtime provider and with no bridged chat. */
  send: ((prompt: string, key: string) => boolean) | undefined;
  /** Render-time gates, as {@link ChatSendAction} reports them. */
  disabled: boolean;
  /** Key of the dispatch that succeeded, for the "sent" affordance. */
  sentKey: string | null;
}

/**
 * One dispatch per key until it succeeds, guarded synchronously.
 *
 * The ref is the guard the disabled attribute cannot be: two clicks in the
 * same tick both see the pre-commit render. A refused send clears the marker
 * so the user can retry instead of hitting a dead end.
 */
export function useOneShotSend(scopeKey: string | null = null): OneShotSend {
  const { send, disabled } = useChatSendAction(scopeKey);
  const [sentKey, setSentKey] = useState<string | null>(null);
  const sentRef = useRef<string | null>(null);

  if (!send) return { send: undefined, disabled, sentKey: null };

  const guarded = (prompt: string, key: string): boolean => {
    if (sentRef.current === key) return false;
    sentRef.current = key;
    if (!send(prompt)) {
      sentRef.current = null;
      setSentKey(null);
      return false;
    }
    setSentKey(key);
    return true;
  };

  return { send: guarded, disabled, sentKey };
}
