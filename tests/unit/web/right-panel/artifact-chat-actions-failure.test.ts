/**
 * Failed scope probes in the chat fence artifact actions (P4a audit fix).
 *
 * Both actions are fire-and-forget from click handlers, so a rejection from
 * `resolveConversationScope` must be consumed: a structured content-free log,
 * a non-destructive toast, and a resolved "nothing happened" return value -
 * never an unhandled rejection. The thrown error carries a marker string that
 * must not reach the log (the log names the scope and error type only).
 */
import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";

const resolveConversationScope = mock(
  async (
    _conversationId: string,
  ): Promise<{ kind: "conversation"; conversationId: string } | null> => null,
);
const toastError = mock((_message: string) => undefined);
const toastInfo = mock((_message: string) => undefined);

mock.module("@web/features/right-panel/state/openChatLink", () => ({
  resolveConversationScope,
}));
mock.module("sonner", () => ({ toast: { error: toastError, info: toastInfo } }));

const { openFenceArtifact, updateActiveArtifact } = await import(
  "@web/features/right-panel/artifact/chatArtifactActions"
);
const { rightPanelConfig } = await import("@web/features/right-panel/config");
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout");
const { logger } = await import("@web/lib/logger");

const COPY = rightPanelConfig.copy;
const REF = { conversationId: "conv-1", messageId: "msg-1", partId: "0:0" };
/** Error text that must never be logged or toasted. */
const MARKER = "server-secret-content";

/** One error log entry: [scope, event, fields]. */
const logCalls: unknown[][] = [];
spyOn(logger, "error").mockImplementation(
  (scope: string, event: string, fields?: Record<string, unknown>) => {
    logCalls.push([scope, event, fields]);
  },
);

function failingProbe(): void {
  resolveConversationScope.mockRejectedValueOnce(new Error(MARKER));
}

beforeEach(() => {
  resolveConversationScope.mockReset();
  resolveConversationScope.mockImplementation(async () => null);
  toastError.mockClear();
  toastInfo.mockClear();
  logCalls.length = 0;
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null });
  useChatTabsStore.setState({ localActiveKey: "chat:conv-1", hasLocalDraft: false });
  useDesktopLayout.setState({ rightPanelVisible: false });
});

afterAll(() => {
  mock.restore();
});

describe("openFenceArtifact", () => {
  it("resolves null and reports when the scope probe rejects", async () => {
    failingProbe();

    await expect(openFenceArtifact(REF)).resolves.toBeNull();

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError.mock.calls[0]?.[0]).toBe(COPY.artifactUnavailable);
    // No tab is invented for a scope that could not be resolved.
    expect(useRightPanelStore.getState().scopes).toEqual({});
    expect(logCalls).toHaveLength(1);
    const [scope, event, fields] = logCalls[0] as [string, string, Record<string, unknown>];
    expect(scope).toBe("right-panel");
    expect(event).toBe("artifact_scope_resolve_failed");
    expect(fields).toEqual({
      action: "open",
      conversationId: "conv-1",
      reason: "scope_probe_failed",
      errorType: "Error",
    });
    expect(JSON.stringify(fields)).not.toContain(MARKER);
  });
});

describe("updateActiveArtifact", () => {
  it("resolves false and reports when the displayed scope probe rejects", async () => {
    failingProbe();

    await expect(updateActiveArtifact(REF)).resolves.toBe(false);

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError.mock.calls[0]?.[0]).toBe(COPY.artifactUnavailable);
    // The failure is already reported; the no-target notice would mislead.
    expect(toastInfo).not.toHaveBeenCalled();
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(false);
    expect(logCalls).toHaveLength(1);
    const [, event, fields] = logCalls[0] as [string, string, Record<string, unknown>];
    expect(event).toBe("artifact_scope_resolve_failed");
    expect(fields).toEqual({
      action: "update",
      conversationId: "conv-1",
      reason: "scope_probe_failed",
      errorType: "Error",
    });
    expect(JSON.stringify(fields)).not.toContain(MARKER);
  });

  it("shows the no-target notice when no scope resolves", async () => {
    await expect(updateActiveArtifact(REF)).resolves.toBe(false);

    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(toastInfo.mock.calls[0]?.[0]).toBe(COPY.updateCurrentNoTarget);
    expect(toastError).not.toHaveBeenCalled();
    expect(logCalls).toHaveLength(0);
  });
});
