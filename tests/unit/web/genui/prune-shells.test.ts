/** Empty-shell pruning: order-independent and content-aware. */
import { describe, expect, it } from "bun:test";
import type { Spec } from "@json-render/core";
import { pruneEmptyShells } from "@web/features/genui/pruneShells.ts";

function spec(elements: Record<string, Record<string, unknown>>, root = "main"): Spec {
  return { root, elements } as never;
}

describe("pruneEmptyShells", () => {
  it("keeps a shell that has a real descendant", () => {
    const result = pruneEmptyShells(
      spec({
        main: { type: "Card", props: {}, children: ["inner"] },
        inner: { type: "Stack", props: {}, children: ["text"] },
        text: { type: "Text", props: { text: "hello" } },
      }),
    );
    expect(Object.keys(result.elements).sort()).toEqual(["inner", "main", "text"]);
  });

  it("removes nested empty shells regardless of order", () => {
    const ordered = pruneEmptyShells(
      spec({
        main: { type: "Card", props: {}, children: ["inner"] },
        inner: { type: "Grid", props: {}, children: [] },
      }),
    );
    const reversed = pruneEmptyShells(
      spec({
        inner: { type: "Grid", props: {}, children: [] },
        main: { type: "Card", props: {}, children: ["inner"] },
      }),
    );
    expect(Object.keys(ordered.elements)).toEqual(["main"]);
    expect(Object.keys(reversed.elements).sort()).toEqual(["main"]);
  });

  it("keeps a shell that carries a description or slot content", () => {
    const withDescription = pruneEmptyShells(
      spec({ main: { type: "Card", props: { description: "why" } } }),
    );
    expect(Object.keys(withDescription.elements)).toEqual(["main"]);

    const withSlots = pruneEmptyShells(
      spec({ main: { type: "Card", props: {}, slots: { body: ["x"] } } }),
    );
    expect(Object.keys(withSlots.elements)).toEqual(["main"]);
  });

  it("drops references to removed shells from their parents", () => {
    const result = pruneEmptyShells(
      spec({
        main: { type: "Card", props: {}, children: ["empty", "text"] },
        empty: { type: "Stack", props: {}, children: [] },
        text: { type: "Text", props: { text: "hello" } },
      }),
    );
    expect(result.elements.main?.children).toEqual(["text"]);
  });
});
