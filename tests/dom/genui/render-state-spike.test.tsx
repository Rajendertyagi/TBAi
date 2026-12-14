/**
 * GenUI render/state compatibility spike.
 *
 * Proves with the exact 0.24.0 packages: the verified provider contract
 * (`JSONUIProvider` requires `registry`; the spec goes to `Renderer`), a
 * per-block `createStateStore` with `seededPaths` merging a `/state` patch that
 * arrives AFTER root, user edits surviving later patches, state surviving an
 * unmount/remount (virtualization), and bounded LRU eviction.
 *
 * Spike only: the merge helper models `web/src/features/genui/stateStore.ts`.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createStateStore } from "@json-render/core";
// `flattenToPointers` is NOT on the package root in 0.24.0: it is exported from
// the documented `@json-render/core/store-utils` subpath (Phase 0 finding).
import { flattenToPointers } from "@json-render/core/store-utils";
import { JSONUIProvider, Renderer, defineRegistry } from "@json-render/react";
import { shadcnComponents } from "@json-render/shadcn";
import { genUiCatalog } from "@backend/shared/genui/catalog.ts";

const { registry } = defineRegistry(genUiCatalog, {
  components: {
    ...shadcnComponents,
    // TBAi-owned component: the production registry lives in features/genui.
    Metric: () => null,
  },
  actions: { submitResponse: async () => {} },
});

interface SpecLike {
  root: string;
  elements: Record<string, { type: string; props?: Record<string, unknown>; children?: string[] }>;
  state?: Record<string, unknown>;
}

function baseSpec(): SpecLike {
  return {
    root: "main",
    elements: {
      main: {
        type: "Card",
        props: {
          title: "Profile",
          description: null,
          maxWidth: null,
          centered: false,
          className: null,
        },
        children: ["name"],
      },
      name: {
        type: "Input",
        props: {
          value: { $bindState: "/name" },
          label: "Name",
          name: "name-field",
          type: "text",
        },
        children: [],
      },
    },
  };
}

interface Mounted {
  readonly root: Root;
  readonly container: HTMLElement;
  render(spec: SpecLike): Promise<void>;
}

const mounted: Mounted[] = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

async function mountWithStore(
  store: ReturnType<typeof createStateStore>,
  spec: SpecLike,
): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (next: SpecLike) =>
    act(async () => {
      root.render(
        <JSONUIProvider store={store} registry={registry}>
          <Renderer spec={next as never} registry={registry} />
        </JSONUIProvider>,
      );
    });
  await render(spec);
  const entry: Mounted = { root, container, render };
  mounted.push(entry);
  return entry;
}

function nameInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('input[name="name-field"]');
  if (!input) throw new Error("name input not rendered");
  return input;
}

/** A controlled React input edit, as a user would produce it. */
function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * The per-block seeding contract: only NEW state pointers are written, and a
 * path the user edited is never overwritten by a later spec default.
 */
function createSeeder(store: ReturnType<typeof createStateStore>) {
  const seededPaths = new Set<string>();
  const editedPaths = new Set<string>();
  return {
    merge(specState: Record<string, unknown> | undefined): void {
      const updates: Record<string, unknown> = {};
      for (const [pointer, value] of Object.entries(flattenToPointers(specState ?? {}))) {
        if (seededPaths.has(pointer) || editedPaths.has(pointer)) continue;
        updates[pointer] = value;
      }
      const pointers = Object.keys(updates);
      if (pointers.length === 0) return;
      // One batched write, one notification.
      store.update(updates);
      for (const pointer of pointers) seededPaths.add(pointer);
    },
    markEdited(pointer: string): void {
      editedPaths.add(pointer);
    },
    seededPaths,
  };
}

describe("renderer + per-block state", () => {
  it("renders a spec through the verified provider contract", async () => {
    const store = createStateStore({ name: "Ada" });
    const entry = await mountWithStore(store, baseSpec());
    expect(entry.container.textContent).toContain("Profile");
    expect(nameInput(entry.container).value).toBe("Ada");
  }, 30000);

  it("seeds a /state patch that arrives after root, and never re-seeds it", async () => {
    const store = createStateStore({});
    const seeder = createSeeder(store);
    const spec = baseSpec();
    const entry = await mountWithStore(store, spec);
    // Root rendered with no state: the input is empty.
    expect(nameInput(entry.container).value).toBe("");

    // A /state patch arrives later on the same block.
    spec.state = { name: "Ada" };
    await act(async () => {
      seeder.merge(spec.state);
    });
    expect(store.get("/name")).toBe("Ada");
    expect(nameInput(entry.container).value).toBe("Ada");
    expect(seeder.seededPaths.has("/name")).toBe(true);

    // A later patch to the same path does not overwrite the seeded value.
    await act(async () => {
      seeder.merge({ name: "Changed" });
    });
    expect(store.get("/name")).toBe("Ada");
  }, 30000);

  it("keeps a user edit across later patches and an unmount/remount", async () => {
    const store = createStateStore({ name: "Ada" });
    const seeder = createSeeder(store);
    const entry = await mountWithStore(store, baseSpec());
    expect(nameInput(entry.container).value).toBe("Ada");

    await act(async () => {
      typeInto(nameInput(entry.container), "Grace");
    });
    expect(store.get("/name")).toBe("Grace");
    seeder.markEdited("/name");

    // A later spec default must not win over the edit.
    await act(async () => {
      seeder.merge({ name: "Ada" });
    });
    expect(store.get("/name")).toBe("Grace");

    // Virtualized unmount -> remount with the SAME per-block store restores it.
    act(() => entry.root.unmount());
    mounted.splice(mounted.indexOf(entry), 1);
    entry.container.remove();
    const remounted = await mountWithStore(store, baseSpec());
    expect(nameInput(remounted.container).value).toBe("Grace");
  }, 30000);

  it("renders a missing child as a silent hole, not a crash", async () => {
    // The plan's durability finding: holes are SILENT (no affordance), which is
    // why TBAi owns a loading indicator. The sibling after the hole still renders.
    const spec = baseSpec();
    spec.elements.main.children = ["ghost", "name"];
    const entry = await mountWithStore(createStateStore({ name: "Ada" }), spec);
    expect(entry.container.textContent).toContain("Profile");
    expect(nameInput(entry.container).value).toBe("Ada");
  }, 30000);

  it("keeps the LRU bounded", () => {
    const capacity = 2;
    const lru = new Map<string, ReturnType<typeof createStateStore>>();
    const touch = (key: string) => {
      lru.delete(key);
      lru.set(key, createStateStore({}));
      if (lru.size > capacity) lru.delete(lru.keys().next().value as string);
    };
    touch("a");
    touch("b");
    touch("c");
    expect([...lru.keys()]).toEqual(["b", "c"]);
  });
});
