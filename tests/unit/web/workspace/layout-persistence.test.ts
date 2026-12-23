/**
 * Versioned Dockview layout persistence: migration, validation, reconciliation
 * against canonical chatTabs, and safe fallback on corrupt/incompatible data.
 */
import { describe, it, expect } from "bun:test";
import {
  clearLayout,
  DOCKVIEW_LAYOUT_RETENTION_MS,
  DOCKVIEW_LAYOUT_STORAGE_KEY,
  DOCKVIEW_LAYOUT_VERSION,
  loadLayout,
  loadScopedLayout,
  migrateLayout,
  pruneScopedLayoutRecords,
  reconcileLayout,
  saveLayout,
  saveScopedLayout,
  scopedLayoutKey,
  type LayoutStorage,
} from "@web/features/workspace/state/layoutPersistence";

// Derive the Dockview type from the web source's own signature: a direct
// `dockview-react` import cannot resolve from the root test project (the package
// lives in web/node_modules), but the web source resolves it from its own tree.
type SerializedDockview = Parameters<typeof saveLayout>[0];

function fakeStorage(): LayoutStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
    keys: () => [...data.keys()],
  };
}

function makeLayout(): SerializedDockview {
  return {
    grid: {
      root: {
        type: "leaf",
        data: { id: "group-1", views: ["chat:a", "chat:b"], activeView: "chat:a" },
        size: 100,
      },
      height: 100,
      width: 100,
      orientation: "HORIZONTAL" as SerializedDockview["grid"]["orientation"],
    },
    panels: {
      "chat:a": {
        id: "chat:a",
        contentComponent: "tbai-direct",
        params: { tabKey: "chat:a", contentType: "direct" },
      },
      "chat:b": {
        id: "chat:b",
        contentComponent: "tbai-direct",
        params: { tabKey: "chat:b", contentType: "direct" },
      },
    },
    activeGroup: "group-1",
  };
}

describe("migrateLayout", () => {
  it("accepts the current version", () => {
    const record = { version: DOCKVIEW_LAYOUT_VERSION, savedAt: 123, layout: makeLayout() };
    expect(migrateLayout(record)).toEqual(record);
  });

  it("wraps a v0 bare layout", () => {
    const migrated = migrateLayout(makeLayout());
    expect(migrated?.version).toBe(DOCKVIEW_LAYOUT_VERSION);
    expect(migrated?.savedAt).toBe(0);
  });

  it("rejects unknown versions, corrupt shapes and secret-bearing params", () => {
    expect(migrateLayout({ version: 999, savedAt: 1, layout: makeLayout() })).toBeNull();
    expect(migrateLayout({ version: DOCKVIEW_LAYOUT_VERSION, savedAt: 1, layout: {} })).toBeNull();
    expect(migrateLayout("not an object")).toBeNull();
    const withSecret = makeLayout();
    withSecret.panels["chat:a"] = {
      ...withSecret.panels["chat:a"]!,
      params: { tabKey: "chat:a", contentType: "direct", apiKey: "super-secret" },
    };
    expect(migrateLayout(withSecret)).toBeNull();
  });
});

describe("reconcileLayout", () => {
  it("drops stale panel refs and prunes grid views/activeView", () => {
    const result = reconcileLayout(makeLayout(), ["chat:a"]);
    expect(result).not.toBeNull();
    expect(Object.keys(result!.panels)).toEqual(["chat:a"]);
    const root = result!.grid.root;
    expect(root.type).toBe("leaf");
    const data = root.data as { views: string[]; activeView?: string };
    expect(data.views).toEqual(["chat:a"]);
    expect(data.activeView).toBe("chat:a");
  });

  it("falls back to a safe default when no panel survives", () => {
    expect(reconcileLayout(makeLayout(), ["chat:deleted"])).toBeNull();
  });

  it("clears a stale active group", () => {
    const layout = makeLayout();
    layout.activeGroup = "group-gone";
    const result = reconcileLayout(layout, ["chat:a", "chat:b"]);
    expect(result?.activeGroup).toBeUndefined();
  });

  it("retains a branch with a stale leaf and clears a stale active group", () => {
    const layout = makeLayout();
    Object.assign(layout.grid, {
      root: {
        type: "branch",
        data: [
          {
            type: "leaf",
            data: { id: "group-a", views: ["chat:a"], activeView: "chat:a" },
            size: 50,
          },
          {
            type: "leaf",
            data: { id: "group-b", views: ["chat:b"], activeView: "chat:b" },
            size: 50,
          },
        ],
        size: 100,
      },
    });
    layout.activeGroup = "group-gone";
    const result = reconcileLayout(layout, ["chat:a"]);
    expect(result).not.toBeNull();
    expect(result!.grid.root.type).toBe("branch");
    // pruneNode retains a leaf even when all its views are stale (it only drops
    // empty branches), so both children survive; the stale one has empty views.
    const children = result!.grid.root.data as unknown[];
    expect(children.length).toBe(2);
    expect(children[0]).toMatchObject({ data: { views: ["chat:a"] } });
    expect(children[1]).toMatchObject({ data: { views: [] } });
    expect(result!.activeGroup).toBeUndefined();
  });

  it("intentionally drops floating/popout/edge groups in V1", () => {
    // These carry absolute screen coordinates and refs that cannot be safely
    // reconciled against canonical chatTabs. The grid (splits + group structure
    // + placement) and active selection survive; the rest is dropped by design.
    const layout = makeLayout();
    layout.floatingGroups = [
      {
        data: { id: "float-group", views: ["chat:a"], activeView: "chat:a" },
        position: { top: 10, left: 10, width: 200, height: 200 },
      },
    ];
    const result = reconcileLayout(layout, ["chat:a"]);
    expect(result).not.toBeNull();
    expect(result!.floatingGroups).toBeUndefined();
    expect(result!.popoutGroups).toBeUndefined();
    expect(result!.edgeGroups).toBeUndefined();
    // The grid half still survives the drop.
    expect(Object.keys(result!.panels)).toEqual(["chat:a"]);
  });
});

describe("saveLayout / loadLayout", () => {
  it("round-trips a versioned envelope", () => {
    const storage = fakeStorage();
    saveLayout(makeLayout(), undefined, storage);
    expect(storage.data.size).toBe(1);
    const loaded = loadLayout(undefined, ["chat:a", "chat:b"], storage);
    expect(Object.keys(loaded!.panels).sort()).toEqual(["chat:a", "chat:b"]);
  });

  it("returns null for missing/corrupt records", () => {
    const storage = fakeStorage();
    expect(loadLayout(undefined, ["chat:a"], storage)).toBeNull();
    storage.data.set("tbai:dockview-layout", "{not json");
    expect(loadLayout(undefined, ["chat:a"], storage)).toBeNull();
  });

  it("clearLayout removes the saved record", () => {
    const storage = fakeStorage();
    saveLayout(makeLayout(), undefined, storage);
    clearLayout(undefined, storage);
    expect(storage.data.size).toBe(0);
  });

  it("drops Dockview's undefined panel fields and still round-trips", () => {
    const layout = makeLayout();
    const undefinedFields = [
      "tabComponent",
      "minimumHeight",
      "maximumHeight",
      "minimumWidth",
      "maximumWidth",
      "pinned",
    ] as const;
    for (const panel of Object.values(layout.panels)) {
      Object.assign(panel, {
        tabComponent: undefined,
        minimumHeight: undefined,
        maximumHeight: undefined,
        minimumWidth: undefined,
        maximumWidth: undefined,
        pinned: undefined,
      });
    }
    const storage = fakeStorage();
    saveLayout(layout, undefined, storage);
    expect(storage.data.size).toBe(1);
    const raw = storage.data.get("tbai:dockview-layout")!;
    for (const key of undefinedFields) expect(raw.includes(key)).toBe(false);
    const loaded = loadLayout(undefined, ["chat:a", "chat:b"], storage);
    expect(Object.keys(loaded!.panels).sort()).toEqual(["chat:a", "chat:b"]);
  });

  const lossyParamFactories: ReadonlyArray<readonly [string, () => unknown]> = [
    ["function", () => () => {}],
    ["Date", () => new Date()],
    ["NaN", () => Number.NaN],
    [
      "circular",
      () => {
        const cycle: Record<string, unknown> = {};
        cycle.self = cycle;
        return cycle;
      },
    ],
  ];
  for (const [label, makeValue] of lossyParamFactories) {
    it(`refuses a ${label} inside panel params`, () => {
      const layout = makeLayout();
      Object.assign(layout.panels["chat:a"]!.params, { bad: makeValue() });
      const storage = fakeStorage();
      saveLayout(layout, undefined, storage);
      expect(storage.data.size).toBe(0);
    });
  }

  const lossyInjections: ReadonlyArray<readonly [string, (layout: SerializedDockview) => void]> = [
    ["NaN in grid.root.size", (l) => Object.assign(l.grid.root, { size: Number.NaN })],
    ["Infinity in grid.width", (l) => Object.assign(l.grid, { width: Number.POSITIVE_INFINITY })],
    ["function property on root", (l) => Object.assign(l.grid.root, { fn: () => {} })],
    ["symbol-valued property on root", (l) => Object.assign(l.grid.root, { sym: Symbol("x") })],
    ["Date in activeGroup", (l) => Object.assign(l, { activeGroup: new Date() })],
    [
      "Map in views",
      (l) =>
        Object.assign(l.grid.root, {
          data: { id: "group-1", views: [new Map()], activeView: "chat:a" },
        }),
    ],
    [
      "Set in views",
      (l) =>
        Object.assign(l.grid.root, {
          data: { id: "group-1", views: [new Set()], activeView: "chat:a" },
        }),
    ],
    ["custom toJSON() on root", (l) => Object.assign(l.grid.root, { toJSON: () => ({}) })],
    [
      "circular ref on layout",
      (l) => {
        Object.assign(l, { self: l });
      },
    ],
    [
      "symbol-keyed property on panel",
      (l) => Object.assign(l.panels["chat:a"]!, { [Symbol("s")]: "x" }),
    ],
    [
      "undefined array element in views",
      (l) =>
        Object.assign(l.grid.root, {
          data: { id: "group-1", views: ["chat:a", undefined], activeView: "chat:a" },
        }),
    ],
    ["bigint on root", (l) => Object.assign(l.grid.root, { big: 1n })],
  ];
  for (const [label, inject] of lossyInjections) {
    it(`refuses ${label}`, () => {
      const layout = makeLayout();
      inject(layout);
      const storage = fakeStorage();
      saveLayout(layout, undefined, storage);
      expect(storage.data.size).toBe(0);
    });
  }
});

describe("scoped (per-window, per-context) layout persistence", () => {
  const scopedKey = scopedLayoutKey("window-1", "project:alpha");

  it("namespaces one record per window and context", () => {
    expect(scopedKey).toBe("tbai:dockview-layout:v2:window-1:project:alpha");
    expect(scopedLayoutKey("window-2", "project:alpha")).not.toBe(scopedKey);
    expect(scopedLayoutKey("window-1", "chats")).not.toBe(scopedKey);
  });

  it("prefers the window-scoped record over the legacy global one", () => {
    const storage = fakeStorage();
    const legacy = makeLayout();
    legacy.panels["chat:a"]!.params = { tabKey: "chat:a", contentType: "direct" };
    const scoped = makeLayout();
    // Distinguish the two by the saved split size.
    (scoped.grid.root as { size?: number }).size = 42;
    saveLayout(legacy, undefined, storage);
    saveScopedLayout(scoped, scopedKey, storage);

    const loaded = loadScopedLayout(scopedKey, ["chat:a", "chat:b"], storage);
    if (!loaded) throw new Error("expected the scoped layout to load");
    expect((loaded.grid.root as { size?: number }).size).toBe(42);
  });

  it("migrates from the legacy layout when no scoped record parses, and keeps it", () => {
    const storage = fakeStorage();
    const legacy = makeLayout();
    saveLayout(legacy, undefined, storage);

    // No scoped record yet: the legacy layout is the migration source.
    expect(loadScopedLayout(scopedKey, ["chat:a", "chat:b"], storage)).not.toBeNull();
    // An unparseable scoped record is a miss, not a data loss: legacy still wins.
    storage.data.set(scopedKey, "{not json");
    expect(loadScopedLayout(scopedKey, ["chat:a", "chat:b"], storage)).not.toBeNull();
    // The legacy key is never removed by reads or scoped saves.
    saveScopedLayout(makeLayout(), scopedKey, storage);
    expect(storage.data.has(DOCKVIEW_LAYOUT_STORAGE_KEY)).toBe(true);
  });

  it("reconciles the legacy layout against each context's own allowed ids", () => {
    const storage = fakeStorage();
    saveLayout(makeLayout(), undefined, storage);
    const alpha = loadScopedLayout(scopedLayoutKey("w", "project:alpha"), ["chat:a"], storage);
    expect(Object.keys(alpha?.panels ?? {})).toEqual(["chat:a"]);
    const beta = loadScopedLayout(scopedLayoutKey("w", "project:beta"), ["chat:b"], storage);
    expect(Object.keys(beta?.panels ?? {})).toEqual(["chat:b"]);
    const chats = loadScopedLayout(scopedLayoutKey("w", "chats"), [], storage);
    expect(chats).toBeNull();
  });
});

describe("scoped layout record housekeeping", () => {
  const now = 1_000_000_000_000;
  function record(savedAt: number) {
    return JSON.stringify({ version: DOCKVIEW_LAYOUT_VERSION, savedAt, layout: makeLayout() });
  }

  it("keeps a closed window's recoverable layout: a restart of another window deletes nothing", () => {
    const storage = fakeStorage();
    // A closed window's layout from an hour ago - fully recoverable.
    storage.data.set("tbai:dockview-layout:v2:window-closed:chats", record(now - 3_600_000));
    storage.data.set("tbai:dockview-layout:v2:window-other:project:a", record(now - 60_000));
    storage.data.set(DOCKVIEW_LAYOUT_STORAGE_KEY, record(now - 600_000));

    const removed = pruneScopedLayoutRecords(storage, now);
    expect(removed).toEqual([]);
    expect(storage.data.has("tbai:dockview-layout:v2:window-closed:chats")).toBe(true);
    // The legacy migration source is never deleted (rollback stays possible).
    expect(storage.data.has(DOCKVIEW_LAYOUT_STORAGE_KEY)).toBe(true);
  });

  it("prunes only records older than the retention (or unreadable ones)", () => {
    const storage = fakeStorage();
    storage.data.set(
      "tbai:dockview-layout:v2:window-1:chats",
      record(now - DOCKVIEW_LAYOUT_RETENTION_MS - 1),
    );
    storage.data.set("tbai:dockview-layout:v2:window-2:chats", record(now - 1000));
    storage.data.set("tbai:dockview-layout:v2:window-3:chats", "{not json");

    const removed = pruneScopedLayoutRecords(storage, now);
    expect(removed.sort()).toEqual(
      ["tbai:dockview-layout:v2:window-1:chats", "tbai:dockview-layout:v2:window-3:chats"].sort(),
    );
    expect(storage.data.has("tbai:dockview-layout:v2:window-2:chats")).toBe(true);
  });

  it("caps a window's context records, keeping the newest", () => {
    const storage = fakeStorage();
    for (let index = 0; index < 5; index++) {
      storage.data.set(
        `tbai:dockview-layout:v2:window-1:project:${index}`,
        record(now - index * 1000),
      );
    }
    const removed = pruneScopedLayoutRecords(storage, now, { perWindowCap: 2 });
    expect(removed.length).toBe(3);
    expect(storage.data.has("tbai:dockview-layout:v2:window-1:project:0")).toBe(true);
    expect(storage.data.has("tbai:dockview-layout:v2:window-1:project:1")).toBe(true);
    expect(storage.data.has("tbai:dockview-layout:v2:window-1:project:4")).toBe(false);
  });

  it("does nothing without key enumeration (storage without keys())", () => {
    const data = new Map<string, string>([
      ["tbai:dockview-layout:v2:window-1:chats", record(now - DOCKVIEW_LAYOUT_RETENTION_MS - 1)],
    ]);
    expect(
      pruneScopedLayoutRecords(
        {
          getItem: (k) => data.get(k) ?? null,
          setItem: () => {},
          removeItem: (k) => data.delete(k),
        },
        now,
      ),
    ).toEqual([]);
  });
});
