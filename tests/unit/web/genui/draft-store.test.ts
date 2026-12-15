/**
 * Phase 3 draft persistence (slim): key contract, expiry, size cap, sensitive
 * exclusion, and degrade-never-throw storage behavior.
 */
import { describe, expect, it } from "bun:test";
import {
  clearAllDrafts,
  clearDraft,
  collectSensitiveBindings,
  draftStorageKey,
  filterSensitivePaths,
  loadDraft,
  parseDraft,
  saveDraft,
  serializeDraft,
  type DraftStorage,
} from "@web/features/genui/draftStore.ts";
import { GENUI_DRAFT_TTL_MS, GENUI_MAX_DRAFT_BYTES } from "@web/config/markdown.ts";

function memoryStorage(initial: Record<string, string> = {}): DraftStorage & {
  map: Map<string, string>;
} {
  const map = new Map(Object.entries(initial));
  return {
    map,
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

const throwingStorage: DraftStorage = {
  get length(): number {
    throw new Error("denied");
  },
  key: () => {
    throw new Error("denied");
  },
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("denied");
  },
  removeItem: () => {
    throw new Error("denied");
  },
};

describe("draftStorageKey", () => {
  it("namespaces by conversation, message and fence identity - never by host", () => {
    expect(draftStorageKey("conv-1", "msg-1", "fence:part:0:42")).toBe(
      "tbai.genui.draft.v1:conv-1:msg-1:fence:part:0:42",
    );
  });

  it("returns null when any identity part is missing", () => {
    expect(draftStorageKey(null, "msg-1", "fence:p:0")).toBeNull();
    expect(draftStorageKey("", "msg-1", "fence:p:0")).toBeNull();
    expect(draftStorageKey("conv-1", "", "fence:p:0")).toBeNull();
    expect(draftStorageKey("conv-1", "msg-1", null)).toBeNull();
  });
});

describe("serializeDraft / parseDraft", () => {
  it("round-trips values and the save time", () => {
    const raw = serializeDraft({ "/name": "Grace" }, 1000);
    expect(parseDraft(raw, 2000)).toEqual({ values: { "/name": "Grace" }, savedAt: 1000 });
  });

  it("rejects corrupt, wrong-version and shapeless payloads", () => {
    expect(parseDraft("not json", 0)).toBeNull();
    expect(parseDraft(JSON.stringify({ v: 2, savedAt: 0, values: {} }), 0)).toBeNull();
    expect(parseDraft(JSON.stringify({ v: 1, savedAt: "x", values: {} }), 0)).toBeNull();
    expect(parseDraft(JSON.stringify({ v: 1, savedAt: 0, values: [] }), 0)).toBeNull();
    expect(parseDraft(null, 0)).toBeNull();
  });

  it("expires drafts older than the TTL", () => {
    const raw = serializeDraft({ "/name": "Grace" }, 0);
    expect(parseDraft(raw, GENUI_DRAFT_TTL_MS)).not.toBeNull();
    expect(parseDraft(raw, GENUI_DRAFT_TTL_MS + 1)).toBeNull();
  });
});

describe("saveDraft / loadDraft / clearDraft", () => {
  it("saves and loads through the injected storage", () => {
    const storage = memoryStorage();
    expect(saveDraft("k", { "/name": "Grace" }, 5000, storage)).toEqual({
      ok: true,
      reason: null,
    });
    expect(loadDraft("k", 6000, storage)?.values).toEqual({ "/name": "Grace" });
    clearDraft("k", storage);
    expect(loadDraft("k", 6000, storage)).toBeNull();
  });

  it("drops an oversized draft and reports too-large", () => {
    const storage = memoryStorage();
    const huge = { "/notes": "x".repeat(GENUI_MAX_DRAFT_BYTES) };
    expect(saveDraft("k", huge, 0, storage)).toEqual({ ok: false, reason: "too-large" });
    expect(storage.map.has("k")).toBe(false);
  });

  it("removes an expired draft on load", () => {
    const storage = memoryStorage({ k: serializeDraft({ "/a": 1 }, 0) });
    expect(loadDraft("k", GENUI_DRAFT_TTL_MS + 1, storage)).toBeNull();
    expect(storage.map.has("k")).toBe(false);
  });

  it("clearAllDrafts removes only draft keys", () => {
    const storage = memoryStorage({
      "tbai.genui.draft.v1:c:m:fence:p:0": "{}",
      "tbai.genui.draft.v1:c2:m:fence:p:0": "{}",
      "unrelated.key": "keep",
    });
    clearAllDrafts(storage);
    expect([...storage.map.keys()]).toEqual(["unrelated.key"]);
    expect(() => clearAllDrafts(throwingStorage)).not.toThrow();
  });

  it("degrades without throwing when storage denies access", () => {
    expect(saveDraft("k", { "/a": 1 }, 0, throwingStorage)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(loadDraft("k", 0, throwingStorage)).toBeNull();
    expect(() => clearDraft("k", throwingStorage)).not.toThrow();
    expect(saveDraft("k", { "/a": 1 }, 0, null)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("sensitive paths", () => {
  it("collects password-bound paths from nested elements only", () => {
    const spec = {
      root: "main",
      elements: {
        main: { type: "Stack", props: {}, children: ["pw", "name", "bio"] },
        pw: {
          type: "Input",
          props: { type: "password", value: { $bindState: "/secret" } },
          children: [],
        },
        name: {
          type: "Input",
          props: { type: "text", value: { $bindState: "/name" } },
          children: [],
        },
        bio: {
          type: "Textarea",
          props: { value: { $bindState: "/bio" } },
          children: [],
        },
      },
    };
    expect(collectSensitiveBindings(spec).paths).toEqual(["/secret"]);
    expect(collectSensitiveBindings(null).paths).toEqual([]);
    expect(collectSensitiveBindings({ type: "Input", props: { type: "password" } }).paths).toEqual(
      [],
    );
  });

  it("filters exact paths and their descendants", () => {
    const values = { "/secret": "x", "/secret/nested": "y", "/name": "Grace" };
    expect(filterSensitivePaths(values, { paths: ["/secret"], itemFields: [] })).toEqual({
      "/name": "Grace",
    });
    expect(filterSensitivePaths(values, { paths: [], itemFields: [] })).toEqual(values);
  });

  it("drops ancestors of a sensitive path (arrays flatten to leaves)", () => {
    // `/items` is one edited leaf carrying the password inside it.
    const values = {
      "/items": [{ password: "hunter2", label: "a" }],
      "/name": "Grace",
    };
    expect(filterSensitivePaths(values, { paths: ["/items/0/password"], itemFields: [] })).toEqual({
      "/name": "Grace",
    });
  });

  it("normalizes non-slash binding paths before filtering", () => {
    const spec = {
      elements: {
        pw: {
          type: "Input",
          props: { type: "password", value: { $bindState: "secret" } },
          children: [],
        },
      },
    };
    expect(collectSensitiveBindings(spec).paths).toEqual(["/secret"]);
    expect(
      filterSensitivePaths({ "/secret": "x", "/name": "Grace" }, collectSensitiveBindings(spec)),
    ).toEqual({ "/name": "Grace" });
  });

  it("drops array values and matching leaves for $bindItem passwords", () => {
    const spec = {
      elements: {
        pw: {
          type: "Input",
          props: { type: "password", value: { $bindItem: "password" } },
          children: [],
        },
      },
    };
    const bindings = collectSensitiveBindings(spec);
    expect(bindings.itemFields).toEqual(["password"]);
    const values = {
      "/items": [{ password: "hunter2" }],
      "/items/0/password": "hunter2",
      "/name": "Grace",
    };
    expect(filterSensitivePaths(values, bindings)).toEqual({ "/name": "Grace" });
  });

  it("collects case-varied password types", () => {
    const spec = {
      elements: {
        pw: {
          type: "Input",
          props: { type: "Password", value: { $bindState: "/secret" } },
          children: [],
        },
      },
    };
    expect(collectSensitiveBindings(spec).paths).toEqual(["/secret"]);
  });

  it("a quota failure drops the stale draft and reports too-large", () => {
    const storage = memoryStorage({ k: serializeDraft({ "/a": "old" }, 0) });
    const quotaStorage: DraftStorage = {
      ...storage,
      setItem: () => {
        const error = new Error("full");
        error.name = "QuotaExceededError";
        throw error;
      },
    };
    expect(saveDraft("k", { "/a": "new" }, 1, quotaStorage)).toEqual({
      ok: false,
      reason: "too-large",
    });
    expect(storage.map.has("k")).toBe(false);

    // Firefox's quota error name has no camel-case "Quota".
    const firefoxStorage: DraftStorage = {
      ...storage,
      setItem: () => {
        const error = new Error("full");
        error.name = "NS_ERROR_DOM_QUOTA_REACHED";
        throw error;
      },
    };
    expect(saveDraft("k2", { "/a": "new" }, 1, firefoxStorage)).toEqual({
      ok: false,
      reason: "too-large",
    });
  });
});
