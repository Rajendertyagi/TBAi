/**
 * Window-local workspace context store: v1 → v2 migration, sticky placement
 * and per-context draft identity.
 *
 * The migration/corrupt cases drive the exported PURE parser, not module-init
 * state: an earlier version mutated the global `sessionStorage` before a
 * dynamic import, which passed alone but depended on which module another file
 * in the batch had already initialized. Nothing here depends on import order.
 *
 * The placement assertion is the regression guard for a real defect found in
 * the multi-context shell: `rememberChat` used to rewrite `chatContextById`,
 * so a transient activation in one context moved a chat to the other and the
 * two contexts ping-ponged forever (100% CPU, unresponsive page). Placement is
 * now probe-owned and activation can only remember the last chat.
 */
import { describe, expect, it, beforeEach, afterEach } from "bun:test";
import {
  parseContextTabsRecord,
  resetContextTabsForTests,
  useContextTabsStore,
} from "@web/features/workspace/state/contextTabsStore";

const V1_RECORD = JSON.stringify({
  activeContextId: "folder-a",
  lastChatByContext: { "": "s1", "folder-a": "p1" },
  dismissedContextIds: ["folder-b"],
});

describe("context record migration (pure parser)", () => {
  it("rewrites legacy v1 folder ids into context keys", () => {
    const parsed = parseContextTabsRecord(null, V1_RECORD);
    expect(parsed.activeContextId).toBe("project:folder-a");
    expect(parsed.lastChatByContext).toEqual({ chats: "s1", "project:folder-a": "p1" });
    expect(parsed.dismissedContextIds).toEqual(["project:folder-b"]);
  });

  it("prefers a v2 record and normalizes both its context keys and values", () => {
    const parsed = parseContextTabsRecord(
      JSON.stringify({
        activeContextId: "folder-a",
        openContextIds: ["folder-a", "chats", "folder-a"],
        lastChatByContext: { "": "s1", "folder-a": "p1" },
        chatContextById: { c1: "folder-a", c2: "chats", c3: null },
        dismissedContextIds: ["folder-b"],
        draftsByContext: {
          "folder-a": {
            draftId: "d1",
            clientRequestId: "r1",
            engine: "direct",
            materializedKey: null,
          },
          broken: { draftId: "" },
        },
      }),
      V1_RECORD,
    );
    expect(parsed.activeContextId).toBe("project:folder-a");
    expect(parsed.openContextIds).toEqual(["project:folder-a", "chats"]);
    expect(parsed.lastChatByContext).toEqual({ chats: "s1", "project:folder-a": "p1" });
    expect(parsed.chatContextById).toEqual({ c1: "project:folder-a", c2: "chats" });
    expect(parsed.draftsByContext["project:folder-a"]?.clientRequestId).toBe("r1");
    expect(parsed.draftsByContext.broken).toBeUndefined();
  });

  it("drops a materialized draft on read: its conversation restores canonically", () => {
    const parsed = parseContextTabsRecord(
      JSON.stringify({
        draftsByContext: {
          "project:a": {
            draftId: "d1",
            clientRequestId: "r1",
            engine: "direct",
            materializedKey: "conv-1",
          },
          chats: { draftId: "d2", clientRequestId: "r2", engine: null, materializedKey: null },
        },
      }),
      null,
    );
    expect(parsed.draftsByContext["project:a"]).toBeUndefined();
    expect(parsed.draftsByContext.chats?.draftId).toBe("d2");
  });

  it("falls back to defaults for a corrupt record instead of throwing", () => {
    expect(parseContextTabsRecord("{not json", V1_RECORD)).toEqual({
      activeContextId: null,
      openContextIds: [],
      lastChatByContext: {},
      chatContextById: {},
      dismissedContextIds: [],
      draftsByContext: {},
    });
    expect(parseContextTabsRecord(null, null).activeContextId).toBeNull();
  });
});

describe("context store ownership", () => {
  const holder = globalThis as unknown as { sessionStorage?: unknown };
  let previousStorage: unknown;
  let data: Map<string, string>;

  beforeEach(() => {
    resetContextTabsForTests();
    // Installed AFTER the store module was imported: module init never reads
    // this fake, so no test depends on import order.
    data = new Map();
    previousStorage = holder.sessionStorage;
    holder.sessionStorage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
    };
  });

  afterEach(() => {
    holder.sessionStorage = previousStorage;
    resetContextTabsForTests();
  });

  it("placement is sticky: remembering an activated chat never moves it", () => {
    const store = useContextTabsStore.getState();
    store.placeChat("c1", "project:a");
    // The activation of c1 while another context is displayed must not
    // relocate it - this is exactly the ping-pong loop.
    useContextTabsStore.getState().rememberChat("chats", "c1");
    expect(useContextTabsStore.getState().chatContextById).toEqual({ c1: "project:a" });
    expect(useContextTabsStore.getState().lastChatByContext).toEqual({ chats: "c1" });
    useContextTabsStore.getState().rememberChat("project:a", "c1");
    expect(useContextTabsStore.getState().chatContextById).toEqual({ c1: "project:a" });
  });

  it("keeps one independent draft identity per context", () => {
    const first = useContextTabsStore.getState().ensureDraft("project:a");
    const second = useContextTabsStore.getState().ensureDraft("chats");
    expect(first.clientRequestId).not.toBe(second.clientRequestId);
    expect(first.draftId).not.toBe(second.draftId);
    // Same context, same identity while the draft is unsent.
    expect(useContextTabsStore.getState().ensureDraft("project:a").clientRequestId).toBe(
      first.clientRequestId,
    );
    // A materialized draft keeps its key (lost-response reconciliation) ...
    useContextTabsStore.getState().bindDraftIfCurrent({
      contextId: "project:a",
      draftId: first.draftId,
      clientRequestId: first.clientRequestId,
      conversationId: "conv-1",
      engine: "direct",
    });
    expect(useContextTabsStore.getState().draftsByContext["project:a"]?.clientRequestId).toBe(
      first.clientRequestId,
    );
    // ... and the NEXT draft gets a fresh identity, not the old key.
    const next = useContextTabsStore.getState().ensureDraft("project:a");
    expect(next.clientRequestId).not.toBe(first.clientRequestId);
    expect(next.materializedKey).toBeNull();
  });

  it("dismissal is window-local presentation: it hides, never deletes, and reopens", () => {
    const store = useContextTabsStore.getState();
    store.openContext("project:a");
    store.setActiveContext("project:a");
    store.ensureDraft("project:a");
    useContextTabsStore.getState().dismissContext("project:a");
    const dismissed = useContextTabsStore.getState();
    expect(dismissed.dismissedContextIds).toEqual(["project:a"]);
    expect(dismissed.openContextIds).toEqual([]);
    expect(dismissed.activeContextId).toBeNull();
    // Its draft identity survives the dismissal (text stays in the parked host).
    expect(dismissed.draftsByContext["project:a"]).toBeDefined();

    useContextTabsStore.getState().reopenContext("project:a");
    expect(useContextTabsStore.getState().dismissedContextIds).toEqual([]);
    expect(useContextTabsStore.getState().openContextIds).toEqual(["project:a"]);
  });

  it("persists the window-local record and restores it verbatim", () => {
    useContextTabsStore.getState().setActiveContext("chats");
    useContextTabsStore.getState().placeChat("c9", "chats");
    const raw = data.get("tbai:context-tabs:v2");
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as Record<string, unknown>;
    expect(parsed.activeContextId).toBe("chats");
    expect((parsed.chatContextById as Record<string, string>).c9).toBe("chats");
    // And the parser reads it back.
    expect(parseContextTabsRecord(raw!, null).chatContextById.c9).toBe("chats");
  });
});
