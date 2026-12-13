/**
 * Empty-shell pruning: order-independent and content-aware.
 *
 * Every case uses a non-root subject: the root is exempt from pruning, so a
 * test whose subject IS the root passes even on the old single-pass code.
 */
import { describe, expect, it } from "bun:test";
import type { Spec } from "@json-render/core";
import { pruneEmptyShells } from "@web/features/genui/pruneShells.ts";

function spec(elements: Record<string, Record<string, unknown>>, root = "page"): Spec {
  return { root, elements } as never;
}

describe("pruneEmptyShells", () => {
  it("keeps a non-root shell that has a real descendant", () => {
    const result = pruneEmptyShells(
      spec({
        page: { type: "Card", props: {}, children: ["wrapper"] },
        wrapper: { type: "Stack", props: {}, children: ["text"] },
        text: { type: "Text", props: { text: "hello" } },
      }),
    );
    expect(Object.keys(result.elements).sort()).toEqual(["page", "text", "wrapper"]);
  });

  it("removes a chain of shells whose only children are shells (bottom-up)", () => {
    // The old single pass kept `outer` because it had a child at the time.
    const result = pruneEmptyShells(
      spec({
        page: { type: "Text", props: { text: "root" } },
        outer: { type: "Stack", props: {}, children: ["inner"] },
        inner: { type: "Grid", props: {}, children: [] },
      }),
    );
    expect(Object.keys(result.elements)).toEqual(["page"]);
  });

  it("is order-independent", () => {
    const forward = pruneEmptyShells(
      spec({
        page: { type: "Text", props: { text: "root" } },
        outer: { type: "Stack", props: {}, children: ["inner"] },
        inner: { type: "Grid", props: {}, children: [] },
      }),
    );
    const reversed = pruneEmptyShells(
      spec({
        inner: { type: "Grid", props: {}, children: [] },
        outer: { type: "Stack", props: {}, children: ["inner"] },
        page: { type: "Text", props: { text: "root" } },
      }),
    );
    expect(Object.keys(forward.elements)).toEqual(["page"]);
    expect(Object.keys(reversed.elements).sort()).toEqual(["page"]);
  });

  it("keeps a shell that carries a description or slot content", () => {
    const withDescription = pruneEmptyShells(
      spec({ page: { type: "Text" }, panel: { type: "Card", props: { description: "why" } } }),
    );
    expect(Object.keys(withDescription.elements).sort()).toEqual(["page", "panel"]);

    const withSlots = pruneEmptyShells(
      spec({ page: { type: "Text" }, panel: { type: "Card", props: {}, slots: { body: ["t"] } } }),
    );
    expect(Object.keys(withSlots.elements).sort()).toEqual(["page", "panel"]);
  });

  it("terminates on a cycle and removes the shells in it", () => {
    const result = pruneEmptyShells(
      spec({
        page: { type: "Text", props: { text: "root" } },
        a: { type: "Stack", props: {}, children: ["b"] },
        b: { type: "Grid", props: {}, children: ["a"] },
      }),
    );
    expect(Object.keys(result.elements)).toEqual(["page"]);
  });

  it("drops references to removed shells from children AND slots", () => {
    const result = pruneEmptyShells(
      spec({
        page: { type: "Card", props: {}, children: ["empty", "text"], slots: { body: ["empty"] } },
        empty: { type: "Stack", props: {}, children: [] },
        text: { type: "Text", props: { text: "hello" } },
      }),
    );
    expect(result.elements.page?.children).toEqual(["text"]);
    expect(result.elements.page?.slots).toEqual({ body: [] });
  });
});
