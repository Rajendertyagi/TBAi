/**
 * Per-scope address history: normalized, deduped, bounded, persisted, and
 * strictly scoped - forgetting or clearing one scope never touches another.
 * Corruption resets to empty instead of throwing, and a blocked storage write
 * keeps the in-memory list working.
 */
import { describe, expect, it } from "bun:test";
import {
  BrowserHistoryStore,
  filterHistory,
  parsePersistedHistory,
  type HistoryStorage,
} from "@web/features/right-panel/browser/history";

const PROJECT_A = "project:folder-a";
const CONVERSATION_B = "conversation:conv-b";

/** In-memory storage double (no DOM in this suite). */
function memoryStorage(initial: Record<string, string> = {}): HistoryStorage & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("record", () => {
  it("normalizes, dedupes to the front and stamps the visit", () => {
    const store = new BrowserHistoryStore(memoryStorage());
    store.record(PROJECT_A, "http://Example.com", 1);
    store.record(PROJECT_A, "https://b.example/x", 2);
    store.record(PROJECT_A, "http://example.com/", 3);

    expect(store.list(PROJECT_A).map((entry) => entry.url)).toEqual([
      "http://example.com/",
      "https://b.example/x",
    ]);
    expect(store.list(PROJECT_A)[0]?.visitedAt).toBe(3);
  });

  it("ignores a non-http(s) URL and an invalid scope", () => {
    const store = new BrowserHistoryStore(memoryStorage());
    store.record(PROJECT_A, "file:///etc/passwd");
    store.record("not-a-scope", "https://a.example/");
    expect(store.list(PROJECT_A)).toHaveLength(0);
  });

  it("caps the list at the store limit", () => {
    const store = new BrowserHistoryStore(memoryStorage(), 3);
    for (let index = 0; index < 5; index += 1) {
      store.record(PROJECT_A, `https://a.example/${index}`, index);
    }
    expect(store.list(PROJECT_A).map((entry) => entry.url)).toEqual([
      "https://a.example/4",
      "https://a.example/3",
      "https://a.example/2",
    ]);
  });
});

describe("persistence", () => {
  it("reloads entries in a second store over the same storage", () => {
    const storage = memoryStorage();
    const first = new BrowserHistoryStore(storage);
    first.record(PROJECT_A, "http://localhost:5173/", 10);
    first.record(CONVERSATION_B, "https://b.example/", 11);

    const second = new BrowserHistoryStore(storage);
    expect(second.list(PROJECT_A).map((entry) => entry.url)).toEqual(["http://localhost:5173/"]);
    expect(second.list(CONVERSATION_B).map((entry) => entry.url)).toEqual(["https://b.example/"]);
  });

  it("resets corrupt payloads to empty without touching unrelated scopes", () => {
    expect(parsePersistedHistory("not json")).toEqual({});
    expect(parsePersistedHistory(JSON.stringify({ version: 99, scopes: {} }))).toEqual({});
    const mixed = JSON.stringify({
      version: 1,
      scopes: {
        [PROJECT_A]: [
          { url: "https://a.example/", visitedAt: 1 },
          { url: "javascript:alert(1)", visitedAt: 2 },
          { url: "https://a.example/", visitedAt: 3 },
          { url: "https://b.example/", visitedAt: "soon" },
        ],
        "not-a-scope": [{ url: "https://c.example/", visitedAt: 4 }],
        [CONVERSATION_B]: "nope",
      },
    });
    expect(parsePersistedHistory(mixed)).toEqual({
      [PROJECT_A]: [{ url: "https://a.example/", visitedAt: 1 }],
    });
  });

  it("keeps the in-memory list when storage writes fail", () => {
    const store = new BrowserHistoryStore({
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    });
    store.record(PROJECT_A, "https://a.example/", 1);
    expect(store.list(PROJECT_A)).toHaveLength(1);
  });
});

describe("suggest and filterHistory", () => {
  it("filters case-insensitively over the whole URL and bounds the result", () => {
    const entries = [
      { url: "http://localhost:5173/", visitedAt: 3 },
      { url: "https://a.example/API/x", visitedAt: 2 },
      { url: "https://b.example/", visitedAt: 1 },
    ];
    expect(filterHistory(entries, "api").map((entry) => entry.url)).toEqual([
      "https://a.example/API/x",
    ]);
    expect(filterHistory(entries, "localhost").map((entry) => entry.url)).toEqual([
      "http://localhost:5173/",
    ]);
    expect(filterHistory(entries, "")).toHaveLength(3);
    expect(filterHistory(entries, "", 1)).toHaveLength(1);
  });

  it("reads one scope only", () => {
    const store = new BrowserHistoryStore(memoryStorage());
    store.record(PROJECT_A, "https://a.example/", 1);
    store.record(CONVERSATION_B, "https://b.example/", 2);
    expect(store.suggest(PROJECT_A, "").map((entry) => entry.url)).toEqual(["https://a.example/"]);
  });
});

describe("forget and clear", () => {
  it("forgets one URL without touching siblings or other scopes", () => {
    const store = new BrowserHistoryStore(memoryStorage());
    store.record(PROJECT_A, "https://a.example/", 1);
    store.record(PROJECT_A, "https://b.example/", 2);
    store.record(CONVERSATION_B, "https://a.example/", 3);

    store.forget(PROJECT_A, "https://a.example/");

    expect(store.list(PROJECT_A).map((entry) => entry.url)).toEqual(["https://b.example/"]);
    expect(store.list(CONVERSATION_B)).toHaveLength(1);
  });

  it("clears one scope only, and all scopes on request", () => {
    const store = new BrowserHistoryStore(memoryStorage());
    store.record(PROJECT_A, "https://a.example/", 1);
    store.record(CONVERSATION_B, "https://b.example/", 2);

    store.clearScope(PROJECT_A);
    expect(store.list(PROJECT_A)).toHaveLength(0);
    expect(store.list(CONVERSATION_B)).toHaveLength(1);

    store.clearAll();
    expect(store.list(CONVERSATION_B)).toHaveLength(0);
  });

  it("notifies subscribers on change and stops after unsubscribe", () => {
    const store = new BrowserHistoryStore(memoryStorage());
    let calls = 0;
    const unsubscribe = store.subscribe(() => {
      calls += 1;
    });
    store.record(PROJECT_A, "https://a.example/", 1);
    expect(calls).toBe(1);
    unsubscribe();
    store.record(PROJECT_A, "https://b.example/", 2);
    expect(calls).toBe(1);
  });
});
