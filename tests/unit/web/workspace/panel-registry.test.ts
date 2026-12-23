/**
 * Duplicate-mount guard + canonical reconciliation helpers. These pin the
 * invariant that one conversation (canonical tab key) can own at most one live
 * host, and that reconciliation is an idempotent add/remove diff.
 */
import { describe, it, expect } from "bun:test";
import {
  createPanelRegistry,
  desiredPanelKeys,
  diffPanelKeys,
} from "@web/features/workspace/panelRegistry";

describe("createPanelRegistry", () => {
  it("claims a tab key once and refuses a second claim", () => {
    const registry = createPanelRegistry();
    expect(registry.claim("chat:a")).toBe(true);
    expect(registry.claim("chat:a")).toBe(false);
    expect(registry.has("chat:a")).toBe(true);
    expect(registry.claimed).toEqual(["chat:a"]);
  });

  it("releases a claim idempotently", () => {
    const registry = createPanelRegistry();
    registry.claim("agent:x");
    registry.release("agent:x");
    registry.release("agent:x");
    expect(registry.has("agent:x")).toBe(false);
    expect(registry.claim("agent:x")).toBe(true);
  });

  it("notifies subscribers on claim and release, and stops after unsubscribe", () => {
    const registry = createPanelRegistry();
    let events = 0;
    const unsubscribe = registry.subscribe(() => {
      events += 1;
    });
    registry.claim("chat:a");
    expect(events).toBe(1);
    // A refused claim changes nothing, so it notifies nothing.
    registry.claim("chat:a");
    expect(events).toBe(1);
    registry.release("chat:a");
    expect(events).toBe(2);
    // A release of an unowned key is a no-op.
    registry.release("chat:a");
    expect(events).toBe(2);

    unsubscribe();
    registry.claim("chat:b");
    expect(events).toBe(2);
  });

  it("supports several independent subscribers", () => {
    const registry = createPanelRegistry();
    const seen: string[] = [];
    const a = registry.subscribe(() => seen.push("a"));
    const b = registry.subscribe(() => seen.push("b"));
    registry.claim("chat:x");
    a();
    registry.release("chat:x");
    b();
    registry.claim("chat:y");
    expect(seen).toEqual(["a", "b", "b"]);
  });
});

describe("desiredPanelKeys", () => {
  it("keeps canonical keys, drops malformed/empty/duplicate keys", () => {
    expect(desiredPanelKeys(["chat:a", "agent:b", "chat:a", "garbage", "chat:", "agent:"])).toEqual(
      ["chat:a", "agent:b"],
    );
  });
});

describe("diffPanelKeys", () => {
  it("computes the add/remove diff", () => {
    expect(diffPanelKeys(["chat:a", "chat:gone"], ["chat:a", "chat:new"])).toEqual({
      toAdd: ["chat:new"],
      toRemove: ["chat:gone"],
    });
  });

  it("is idempotent when current equals desired", () => {
    expect(diffPanelKeys(["chat:a"], ["chat:a"])).toEqual({ toAdd: [], toRemove: [] });
  });
});
