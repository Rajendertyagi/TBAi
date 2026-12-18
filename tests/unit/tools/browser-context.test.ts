/**
 * Direct browser tool context: the conversation id rides the AI SDK
 * `toolsContext` map, validated by each tool's own `contextSchema`.
 *
 * The model never chooses a session, profile or path - the only value here is
 * the conversation identity the backend resolves to a workspace scope.
 */
import { describe, expect, it } from "bun:test";
import { browserContext, buildToolsContext, nativeTools } from "@/tools/index.ts";

const WORKSPACE = "D:\\tbai-test-workspace";

describe("browser tool contextSchema", () => {
  it("is declared on both browser tools", () => {
    // The exact schema object, not just "something": a second ad-hoc schema
    // would drift from the one buildToolsContext's values are validated with.
    expect(nativeTools.browser.contextSchema).toBe(browserContext);
    expect(nativeTools.browser_action.contextSchema).toBe(browserContext);
  });

  it("carries the conversation id into the per-request toolsContext", () => {
    const context = buildToolsContext({ workspaceDir: WORKSPACE, threadId: "conversation-1" });
    expect(context.browser).toEqual({ conversationId: "conversation-1" });
    expect(context.browser_action).toEqual({ conversationId: "conversation-1" });
  });

  it("the assembled context validates against the tool's own schema", () => {
    const context = buildToolsContext({ workspaceDir: WORKSPACE, threadId: "conversation-1" });
    expect(browserContext.safeParse(context.browser).success).toBe(true);
    expect(browserContext.safeParse(context.browser_action).success).toBe(true);
  });

  it("without a thread there is no conversation id to carry", () => {
    const context = buildToolsContext({ workspaceDir: WORKSPACE });
    expect(context.browser).toEqual({});
    expect(context.browser_action).toEqual({});
    expect(browserContext.safeParse(context.browser).success).toBe(true);
  });

  it("rejects a malformed conversation id", () => {
    expect(browserContext.safeParse({ conversationId: "" }).success).toBe(false);
    expect(browserContext.safeParse({ conversationId: 42 }).success).toBe(false);
  });

  it("fails closed at execution when no conversation id is present", async () => {
    // No fallback to a global daemon: without a conversation the tool refuses
    // before any session or CLI work happens.
    const browserExecute = nativeTools.browser.execute;
    const actionExecute = nativeTools.browser_action.execute;
    expect(browserExecute).toBeDefined();
    expect(actionExecute).toBeDefined();
    const options = { toolCallId: "call-1", messages: [], context: {} };
    await expect(browserExecute?.({ action: "snapshot" }, options)).rejects.toThrow(
      /conversation context/,
    );
    await expect(actionExecute?.({ action: "click", ref: "e1" }, options)).rejects.toThrow(
      /conversation context/,
    );
  });
});
