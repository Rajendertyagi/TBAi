/**
 * Per-block GenUI state: LRU bounds, late `/state` seeding, user-edit
 * protection and remount retention (the store is plain JS, no DOM needed).
 */
import { describe, expect, it } from "bun:test";
import { blockStateKey, createGenUIStateCache } from "@web/features/genui/stateStore.ts";

describe("GenUI state cache", () => {
  it("keeps one entry per block and restores it after a remount", () => {
    const cache = createGenUIStateCache(4);
    const entry = cache.ensure("conv:msg:0");
    entry.store.set("/name", "Grace");
    // A remount asks for the same key and gets the same store.
    expect(cache.ensure("conv:msg:0").store.get("/name")).toBe("Grace");
  });

  it("seeds a /state patch arriving after root, once", () => {
    const cache = createGenUIStateCache(4);
    cache.seed("block", { name: "Ada" });
    expect(cache.get("block")?.store.get("/name")).toBe("Ada");
    expect(cache.get("block")?.seededPaths.has("/name")).toBe(true);
    // A later patch to the same path does not overwrite.
    cache.seed("block", { name: "Changed" });
    expect(cache.get("block")?.store.get("/name")).toBe("Ada");
  });

  it("never overwrites a user edit with a later spec default", () => {
    const cache = createGenUIStateCache(4);
    cache.seed("block", { name: "Ada" });
    const entry = cache.ensure("block");
    entry.store.set("/name", "Grace");
    expect(entry.editedPaths.has("/name")).toBe(true);
    cache.seed("block", { name: "Ada" });
    expect(entry.store.get("/name")).toBe("Grace");
  });

  it("merges nested defaults as JSON pointers", () => {
    const cache = createGenUIStateCache(4);
    cache.seed("block", { form: { email: "a@b.c" } });
    expect(cache.get("block")?.store.get("/form/email")).toBe("a@b.c");
  });

  it("evicts the least recently used entry beyond capacity", () => {
    const cache = createGenUIStateCache(2);
    cache.ensure("a");
    cache.ensure("b");
    cache.get("a"); // touch a
    cache.ensure("c"); // evicts b
    expect(cache.keys).toEqual(["a", "c"]);
    expect(cache.size).toBe(2);
  });

  it("clears one block or all of them", () => {
    const cache = createGenUIStateCache(4);
    cache.ensure("a");
    cache.ensure("b");
    cache.clear("a");
    expect(cache.get("a")).toBeUndefined();
    cache.clearAll();
    expect(cache.size).toBe(0);
  });

  it("namespaces a fence identity by host, conversation and message", () => {
    // Fence identities repeat across messages while the LRU is process-wide.
    expect(blockStateKey("host_1", "conv", "msg_a", "fence:0")).not.toBe(
      blockStateKey("host_1", "conv", "msg_b", "fence:0"),
    );
    expect(blockStateKey("host_1", "conv", "msg_a", "fence:0")).not.toBe(
      blockStateKey("host_2", "conv", "msg_a", "fence:0"),
    );
    expect(blockStateKey("host_1", "conv", "msg_a", "fence:0")).toBe("host_1:conv:msg_a:fence:0");
  });

  it("render-safe reads and inserts never evict; the sweep touches the mounted key", () => {
    const cache = createGenUIStateCache(2);
    cache.ensure("a");
    cache.ensure("b");
    // A render-time read must not reorder the LRU.
    cache.peek("a");
    expect(cache.keys).toEqual(["a", "b"]);
    // A render-time insert must not evict another block.
    cache.create("c");
    expect(cache.size).toBe(3);
    // The mounted block is touched from the sweep effect, so it is MRU...
    cache.get("a");
    cache.sweep();
    // ...and the untouched one is the one evicted.
    expect(cache.keys).toEqual(["c", "a"]);
  });

  it("never evicts a held block, and evicts it after release", () => {
    const cache = createGenUIStateCache(1);
    cache.ensure("mounted");
    cache.hold("mounted");
    cache.hold("mounted");
    for (let index = 0; index < 3; index += 1) {
      cache.ensure(`churn_${index}`);
      cache.sweep();
    }
    // Protection wins over the cap.
    expect(cache.get("mounted")).toBeDefined();
    cache.release("mounted");
    // One hold remains: still protected.
    cache.ensure("after_one");
    cache.sweep();
    expect(cache.get("mounted")).toBeDefined();
    cache.release("mounted");
    cache.ensure("after_two");
    cache.sweep();
    expect(cache.get("mounted")).toBeUndefined();
  });

  it("protects a user-created path that had no prior value", () => {
    const cache = createGenUIStateCache(4);
    const entry = cache.ensure("block");
    // A path the spec never declared: created by the user.
    entry.store.set("/nickname", "Grace");
    expect(entry.editedPaths.has("/nickname")).toBe(true);
    // A late spec default must not overwrite it.
    cache.seed("block", { nickname: "Ada" });
    expect(entry.store.get("/nickname")).toBe("Grace");
  });

  it("clears one host's blocks for a message and leaves other hosts", () => {
    const cache = createGenUIStateCache(8);
    // Real key shape: host:conversation:message:identity, identity with colon.
    cache.ensure("host_1:conv:msg_a:fence:0");
    cache.ensure("host_1:conv:msg_a:fence:12");
    cache.ensure("host_2:conv:msg_a:fence:0");
    cache.ensure("host_1:conv:msg_b:fence:0");
    cache.clearMessage("host_1", "msg_a");
    // The SAME message in host_2 is another pane's live state: kept.
    expect([...cache.keys].sort()).toEqual([
      "host_1:conv:msg_b:fence:0",
      "host_2:conv:msg_a:fence:0",
    ]);
  });
});

it("promotes on adopt and hold: a mounted key survives cache pressure", () => {
  const cache = createGenUIStateCache(2);
  // The REAL lifecycle: mount (adopt+hold), never a manual get().
  cache.ensure("A:mounted");
  cache.hold("A:mounted");
  cache.ensure("B:mounted");
  cache.hold("B:mounted");
  expect(cache.keys).toEqual(["A:mounted", "B:mounted"]);

  cache.release("A:mounted");
  cache.ensure("C:mounted");
  cache.hold("C:mounted");
  cache.sweep();
  // B was promoted by its hold at mount, so the released A is the victim.
  expect(cache.keys).toEqual(["B:mounted", "C:mounted"]);

  cache.release("B:mounted");
  cache.release("C:mounted");
  cache.ensure("D:mounted");
  cache.sweep();
  // No holds left: the oldest (B) goes, C stays.
  expect(cache.keys).toEqual(["C:mounted", "D:mounted"]);
});

it("protects a pending send outcome from eviction until it is attributed", () => {
  const cache = createGenUIStateCache(2);
  const pending = cache.ensure("pending");
  pending.pendingOutcome = { userMessageId: "u1", messageCountAtSend: 1, at: Date.now() };
  cache.ensure("b");
  cache.ensure("c"); // over capacity: unprotected b goes, pending stays
  expect(cache.keys).toContain("pending");
  expect(cache.keys).not.toContain("b");
  // Attributed (or reset) clears the record: evictable again.
  pending.pendingOutcome = null;
  cache.ensure("d");
  expect(cache.keys).not.toContain("pending");
});

it("protects by pending time, not by Map insertion order", () => {
  // Capacity 10 with 9 pendings: the protection cap is 8, so exactly one
  // pending entry is unprotected - the one with the OLDEST pending time, which
  // is the LAST in Map order. Insertion-order protection would instead keep
  // the last eight in Map order and drop the FIRST.
  const cache = createGenUIStateCache(10);
  const now = Date.now();
  const entries = Array.from({ length: 9 }, (_, index) => cache.ensure(`e${index}`));
  entries.forEach((entry, index) => {
    entry.pendingOutcome = { userMessageId: null, messageCountAtSend: 0, at: now - index * 1000 };
  });
  // e0 has the newest pending (oldest in Map order); e8 the oldest.
  cache.ensure("late1");
  cache.ensure("late2"); // size 11 > 10 -> one sweep
  expect(cache.keys).toContain("e0");
  expect(cache.keys).not.toContain("e8");
});

it("does not protect a pending outcome forever (ttl backstop)", () => {
  const cache = createGenUIStateCache(1);
  const stale = cache.ensure("stale");
  stale.pendingOutcome = {
    userMessageId: null,
    messageCountAtSend: 0,
    at: Date.now() - 11 * 60_000,
  };
  cache.ensure("fresh");
  expect(cache.keys).not.toContain("stale");
});
