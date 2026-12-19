/**
 * Direct browser tools wired to the agent-owned tab path.
 *
 * The tools are the only callers of the tab service's agent surface: a
 * `browser` open goes through `newTab(..., { owner: "agent" })`, and
 * `browser_action` runs through `runAgentAction` against the tab the agent
 * resolved earlier - so a tab the user switched away from drops the action
 * instead of being retargeted.
 *
 * The process-wide services are spied on: no browser, session or CLI runs.
 */
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { WorkspaceRef } from "@/shared/workspaceRef.ts";
import { browserSessionManager } from "@/services/browser/sessionManager.ts";
import { browserTabService } from "@/services/browser/tabs.ts";
import { BROWSER_REDACTED_VALUE } from "@/services/browser/redaction.ts";
import { nativeTools } from "@/tools/index.ts";

const ref: WorkspaceRef = { kind: "project", folderId: "folder-agent-tools" };
const context = { conversationId: "conversation-agent-tools" };
const options = { toolCallId: "call-1", messages: [], context };

const restores: Array<() => void> = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

/** Register a spy's restore so a failing assertion never leaks the patch. */
function track<T extends { mockRestore(): void }>(mock: T): T {
  restores.push(() => mock.mockRestore());
  return mock;
}

describe("agent-owned browser tools", () => {
  it("opens through the tab service with the agent as owner", async () => {
    track(spyOn(browserSessionManager, "resolveConversationScope")).mockResolvedValue(ref);
    const newTab = track(spyOn(browserTabService, "newTab")).mockResolvedValue([]);

    const result = await nativeTools.browser.execute?.(
      { action: "open", url: "localhost:3000" },
      options,
    );

    expect(newTab).toHaveBeenCalledTimes(1);
    expect(newTab.mock.calls[0]).toEqual([ref, { url: "localhost:3000", owner: "agent" }]);
    expect(result).toMatchObject({ action: "open", ok: true });
  });

  it("redacts query tokens from the open result while the tab gets the real URL", async () => {
    track(spyOn(browserSessionManager, "resolveConversationScope")).mockResolvedValue(ref);
    const newTab = track(spyOn(browserTabService, "newTab")).mockResolvedValue([]);
    const url = "https://example.com/callback?token=super-secret&page=2";

    const result = await nativeTools.browser.execute?.({ action: "open", url }, options);

    // The tab opens the real URL...
    expect(newTab.mock.calls[0]).toEqual([ref, { url, owner: "agent" }]);
    // ...while the model-visible echo is redacted and still readable.
    expect(result).toEqual({
      action: "open",
      ok: true,
      exitCode: 0,
      stdout: `https://example.com/callback?token=${BROWSER_REDACTED_VALUE}&page=2`,
      stderr: "",
    });
  });

  it("runs an action against the remembered target, not the active tab", async () => {
    track(spyOn(browserSessionManager, "resolveConversationScope")).mockResolvedValue(ref);
    track(spyOn(browserTabService, "resolveAgentTarget")).mockResolvedValue("AGENT-TAB");
    const runAgentAction = track(spyOn(browserTabService, "runAgentAction")).mockResolvedValue({
      status: "ran",
      targetId: "AGENT-TAB",
      result: { action: "click", ok: true, exitCode: 0, stdout: "clicked", stderr: "" },
    });

    const result = await nativeTools.browser_action.execute?.(
      { action: "click", ref: "@e1" },
      options,
    );

    expect(runAgentAction.mock.calls[0]?.[0]).toBe(ref);
    expect(runAgentAction.mock.calls[0]?.[1]).toBe("AGENT-TAB");
    expect(runAgentAction.mock.calls[0]?.[2]).toEqual(["click", "@e1"]);
    expect(result).toEqual({
      action: "click",
      ok: true,
      exitCode: 0,
      stdout: "clicked",
      stderr: "",
    });
  });

  it("reports a dropped action as a failed result the model can see", async () => {
    track(spyOn(browserSessionManager, "resolveConversationScope")).mockResolvedValue(ref);
    track(spyOn(browserTabService, "resolveAgentTarget")).mockResolvedValue("AGENT-TAB");
    track(spyOn(browserTabService, "runAgentAction")).mockResolvedValue({
      status: "dropped",
      targetId: "AGENT-TAB",
      reason: "tab_changed",
    });

    const result = await nativeTools.browser_action.execute?.(
      { action: "click", ref: "@e1" },
      options,
    );

    expect(result).toMatchObject({ ok: false, stderr: expect.stringContaining("dropped") });
  });

  it("threads the tool call's abort signal down to the CLI command", async () => {
    track(spyOn(browserSessionManager, "resolveConversationScope")).mockResolvedValue(ref);
    track(spyOn(browserTabService, "resolveAgentTarget")).mockResolvedValue("AGENT-TAB");
    const runAgentAction = track(spyOn(browserTabService, "runAgentAction")).mockResolvedValue({
      status: "ran",
      targetId: "AGENT-TAB",
      result: { action: "click", ok: true, exitCode: 0, stdout: "", stderr: "" },
    });
    const controller = new AbortController();

    await nativeTools.browser_action.execute?.(
      { action: "click", ref: "@e1" },
      { ...options, abortSignal: controller.signal },
    );

    expect(runAgentAction.mock.calls[0]?.[3]).toEqual({ abortSignal: controller.signal });
  });
});
