/**
 * R2g: `reassignConversationWorkspace` PATCH contract.
 *
 * The mutation sends the validated effective-state body (project target with
 * folder id; simple target with explicit null), notifies metadata listeners
 * (probe-cache invalidation), and throws truthfully on a refused PATCH.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  reassignConversationWorkspace,
  subscribeConversationMutations,
} from "@web/features/chat/state/conversationMutations";

const realFetch = globalThis.fetch;
let calls: Array<{ url: string; body: unknown }> = [];
let nextStatus = 200;

beforeEach(() => {
  calls = [];
  nextStatus = 200;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({}), {
      status: nextStatus,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("reassignConversationWorkspace", () => {
  it("patches a project target with its folder id and notifies metadata listeners", async () => {
    const reasons: string[] = [];
    const unsubscribe = subscribeConversationMutations((reason) => reasons.push(reason));
    try {
      await reassignConversationWorkspace("conv-1", { kind: "project", folderId: "folder-b" });
    } finally {
      unsubscribe();
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain("/api/conversations/conv-1");
    expect(calls[0]!.body).toEqual({ workspaceMode: "project", workspaceFolderId: "folder-b" });
    expect(reasons).toEqual(["metadata"]);
  });

  it("patches a simple target with an explicit null folder", async () => {
    await reassignConversationWorkspace("conv-1", { kind: "simple" });
    expect(calls[0]!.body).toEqual({ workspaceMode: "simple", workspaceFolderId: null });
  });

  it("throws on a refused PATCH and does not notify", async () => {
    nextStatus = 400;
    const reasons: string[] = [];
    const unsubscribe = subscribeConversationMutations((reason) => reasons.push(reason));
    try {
      await expect(
        reassignConversationWorkspace("conv-1", { kind: "project", folderId: "gone" }),
      ).rejects.toThrow("Failed to move conversation (400)");
    } finally {
      unsubscribe();
    }
    expect(reasons).toEqual([]);
  });
});
