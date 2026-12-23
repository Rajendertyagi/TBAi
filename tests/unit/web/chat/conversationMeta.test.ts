/**
 * Bounded conversation-metadata probes.
 *
 * One request per open chat is correct, but a window with many shared tabs must
 * not open them all at once. The limiter is proven by counting how many stub
 * requests are in flight simultaneously - not by trusting the constant.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  CONVERSATION_META_MAX_CONCURRENT,
  getConversationMeta,
  invalidateConversationMeta,
  peekConversationMeta,
} from "@web/features/chat/state/conversationMeta";

const realFetch = globalThis.fetch;
let pending: Array<{ resolve: (response: Response) => void }> = [];
let inFlight = 0;
let maxInFlight = 0;

function okResponse(id: string): Response {
  return new Response(
    JSON.stringify({
      id,
      title: id,
      status: "regular",
      engine: "direct",
      workspaceMode: "simple",
      workspaceFolderId: null,
      opencodeAgent: null,
      opencodeModel: null,
      opencodeVariant: null,
      opencodeAutoApprove: false,
      createdAt: "",
      updatedAt: "",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** Resolve every queued request, letting the limiter start the next batch. */
async function drain(rounds = 40): Promise<void> {
  for (let round = 0; round < rounds && pending.length > 0; round++) {
    for (const entry of pending.splice(0)) {
      entry.resolve(okResponse("drained"));
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

beforeEach(() => {
  pending = [];
  inFlight = 0;
  maxInFlight = 0;
  invalidateConversationMeta();
  globalThis.fetch = ((input: RequestInfo | URL) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return new Promise<Response>((resolve) => {
      const entry = {
        resolve: (response: Response) => {
          pending = pending.filter((candidate) => candidate !== entry);
          inFlight -= 1;
          resolve(response);
        },
      };
      pending.push(entry);
      void input;
    });
  }) as typeof fetch;
});

afterEach(async () => {
  await drain();
  globalThis.fetch = realFetch;
  invalidateConversationMeta();
});

describe("conversation metadata probe budget", () => {
  it("never exceeds the concurrency limit, and a freed slot starts exactly one queued probe", async () => {
    const ids = Array.from({ length: 20 }, (_, index) => `conv-${index}`);
    const promises = ids.map((id) => getConversationMeta(id));
    await Promise.resolve();

    expect(pending.length).toBe(CONVERSATION_META_MAX_CONCURRENT);
    expect(maxInFlight).toBe(CONVERSATION_META_MAX_CONCURRENT);

    // Free one slot: the queued probe starts, the peak stays at the limit.
    pending[0]!.resolve(okResponse("conv-0"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pending.length).toBe(CONVERSATION_META_MAX_CONCURRENT);
    expect(maxInFlight).toBe(CONVERSATION_META_MAX_CONCURRENT);

    await drain();
    await Promise.all(promises);
  });
});

describe("conversation metadata invalidation", () => {
  it("never reuses an in-flight request started before an invalidation, nor caches its result", async () => {
    const first = getConversationMeta("conv-race");
    await Promise.resolve();
    expect(pending.length).toBe(1);
    const staleRequest = pending[0]!;

    // Invalidate while the request is on the wire.
    invalidateConversationMeta();

    const second = getConversationMeta("conv-race");
    await Promise.resolve();
    // A fresh request was started instead of joining the stale one.
    expect(pending.length).toBe(2);
    const freshRequest = pending[1]!;
    expect(freshRequest).not.toBe(staleRequest);

    // The pre-invalidation answer arrives late: it must not be cached as
    // current (the caller that asked for it still gets its verdict).
    staleRequest.resolve(okResponse("conv-race"));
    await first;
    expect(peekConversationMeta("conv-race")).toBeUndefined();

    freshRequest.resolve(okResponse("conv-race"));
    await second;
    expect(peekConversationMeta("conv-race")?.id).toBe("conv-race");
  });
});
