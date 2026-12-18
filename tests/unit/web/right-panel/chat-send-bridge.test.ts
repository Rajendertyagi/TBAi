/**
 * Chat <-> workbench send bridge: the registry's resolution rules.
 *
 * The DOM test proves the real dispatch path; this one pins the pure rules it
 * depends on - scope isolation, active-chat preference, newest-publisher
 * fallback, order-guarded withdrawal and the disabled mirror.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import {
  resolveChatSendEntry,
  resetChatSendBridgeForTests,
  useChatSendBridgeStore,
} from "@web/features/right-panel/state/chatSendBridge";

const store = () => useChatSendBridgeStore.getState();

function publish(
  scopeKey: string,
  conversationId: string,
  overrides: Partial<{ active: boolean; disabled: boolean }> = {},
) {
  return store().publish(scopeKey, {
    conversationId,
    send: () => true,
    disabled: overrides.disabled ?? false,
    active: overrides.active ?? false,
  });
}

function resolve(scopeKey: string | null, activeConversationId: string | null = null) {
  return resolveChatSendEntry(store().byScope, scopeKey, activeConversationId);
}

beforeEach(() => {
  resetChatSendBridgeForTests();
});

describe("resolveChatSendEntry", () => {
  it("is null for an unknown scope or no scope", () => {
    publish("conversation:a", "a");
    expect(resolve("conversation:b")).toBeNull();
    expect(resolve(null)).toBeNull();
  });

  it("returns the only publisher of a scope", () => {
    publish("conversation:a", "a");
    expect(resolve("conversation:a")?.conversationId).toBe("a");
  });

  it("prefers the active chat when several share a project scope", () => {
    publish("project:p", "a", { active: false });
    publish("project:p", "b", { active: true });
    publish("project:p", "c", { active: false });
    expect(resolve("project:p")?.conversationId).toBe("b");
  });

  it("prefers the explicitly active conversation id over the flag", () => {
    publish("project:p", "a", { active: false });
    publish("project:p", "b", { active: true });
    expect(resolve("project:p", "a")?.conversationId).toBe("a");
  });

  it("falls back to the newest publisher when none is active", () => {
    publish("conversation:a", "a");
    publish("conversation:a", "b");
    expect(resolve("conversation:a")?.conversationId).toBe("b");
  });

  it("never resolves another scope's chat", () => {
    publish("conversation:a", "a");
    expect(resolve("conversation:b", "a")).toBeNull();
  });
});

describe("the registry", () => {
  it("withdraws only the exact publication it published", () => {
    const first = publish("conversation:a", "a");
    const second = publish("conversation:a", "a");
    store().withdraw("conversation:a", "a", first);
    // The stale cleanup must not remove the newer host's entry.
    expect(resolve("conversation:a")?.order).toBe(second);
    store().withdraw("conversation:a", "a", second);
    expect(resolve("conversation:a")).toBeNull();
    // An emptied scope is removed, not left as an empty bucket.
    expect(store().byScope["conversation:a"]).toBeUndefined();
  });

  it("mirrors disabled and active changes onto the live entry", () => {
    publish("conversation:a", "a");
    store().setDisabled("conversation:a", "a", true);
    expect(resolve("conversation:a")?.disabled).toBe(true);
    // A no-op update keeps the same entry object (no selector churn).
    const entry = resolve("conversation:a");
    store().setDisabled("conversation:a", "a", true);
    expect(resolve("conversation:a")).toBe(entry);

    store().setActive("conversation:a", "a", true);
    expect(resolve("conversation:a")?.active).toBe(true);
  });

  it("ignores updates for an entry that is gone", () => {
    store().setDisabled("conversation:a", "a", true);
    store().setActive("conversation:a", "a", true);
    expect(store().byScope).toEqual({});
  });
});
