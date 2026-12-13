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

  it("namespaces a fence identity by message", () => {
    // Fence identities repeat across messages while the LRU is process-wide.
    expect(blockStateKey("msg_a", "fence:0")).not.toBe(blockStateKey("msg_b", "fence:0"));
    expect(blockStateKey("msg_a", "fence:0")).toBe("msg_a:fence:0");
  });
});
