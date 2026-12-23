/**
 * Defensive in-flight cleanup in `conversationMeta`.
 *
 * The probe contract says `probeConversation` never rejects, but the cleanup
 * must not depend on that: an unexpected rejection has to clear ITS OWN
 * inflight entry (identity-guarded), never a newer one for the same id, and it
 * must not surface as an unhandled rejection from the cleanup itself.
 *
 * The probe is mocked at the module boundary so a rejection is actually
 * produced - a stub HTTP failure cannot do it, because the real
 * `probeConversation` classifies every failure into an `unknown` verdict.
 */
import { describe, it, expect, mock } from "bun:test";

let calls = 0;
let gates: Array<Promise<unknown>> = [];
mock.module("@web/features/chat/state/conversationExistence", () => ({
  probeConversation: () => {
    calls += 1;
    return gates.shift()!;
  },
}));

const { getConversationMeta, invalidateConversationMeta, peekConversationMeta } = await import(
  "@web/features/chat/state/conversationMeta"
);

function row(id: string) {
  return {
    id,
    title: id,
    status: "regular",
    engine: "direct" as const,
    workspaceMode: "simple" as const,
    workspaceFolderId: null,
    opencodeAgent: null,
    opencodeModel: null,
    opencodeVariant: null,
    opencodeAutoApprove: false,
    createdAt: "",
    updatedAt: "",
  };
}

describe("conversation metadata in-flight cleanup", () => {
  it("clears its own entry on rejection and never deletes a newer one", async () => {
    calls = 0;
    let rejectFirst!: (error: Error) => void;
    let resolveSecond!: (value: unknown) => void;
    gates = [
      new Promise((_, reject) => {
        rejectFirst = reject;
      }),
      new Promise((resolve) => {
        resolveSecond = resolve;
      }),
    ];

    const first = getConversationMeta("conv-x");
    await Promise.resolve();
    expect(calls).toBe(1);

    // A newer request for the same id replaces the map entry.
    invalidateConversationMeta();
    const second = getConversationMeta("conv-x");
    await Promise.resolve();
    expect(calls).toBe(2);

    rejectFirst(new Error("probe exploded"));
    await expect(first).rejects.toThrow("probe exploded");

    // The rejected entry's cleanup did not remove the newer entry: a third
    // read joins it instead of starting a third request.
    const third = getConversationMeta("conv-x");
    await Promise.resolve();
    expect(calls).toBe(2);

    resolveSecond({ status: "exists", data: row("conv-x") });
    await second;
    await third;
    expect(peekConversationMeta("conv-x")?.id).toBe("conv-x");
  });

  it("a rejected probe does not poison the next request", async () => {
    calls = 0;
    gates = [Promise.reject(new Error("boom"))];
    const failed = getConversationMeta("conv-y");
    await expect(failed).rejects.toThrow("boom");

    // Its entry is gone, so a retry really probes again.
    gates = [Promise.resolve({ status: "exists", data: row("conv-y") })];
    const retried = await getConversationMeta("conv-y");
    expect(calls).toBe(2);
    expect(retried).toEqual({ status: "exists", data: row("conv-y") });
  });
});
