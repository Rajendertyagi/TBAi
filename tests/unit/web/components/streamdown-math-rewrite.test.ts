import { describe, expect, it } from "bun:test";
import { rewriteMathTree } from "@web/components/assistant-ui/elements/streamdownMathRewrite.ts";

/**
 * Node-level proof for the Phase 3 math rewrite: hand-built mdast trees
 * with synthetic source positions run through the transformer directly.
 * Render-level proof lives in `tests/dom/components/streamdown-math.test.tsx`.
 */

interface TestNode {
  type: string;
  value?: string;
  meta?: string | null;
  data?: Record<string, unknown>;
  children?: TestNode[];
  position?: { start: { offset: number }; end: { offset: number } };
}

function textNode(source: string, value: string, offset = 0): TestNode {
  return {
    type: "text",
    value,
    position: { start: { offset }, end: { offset: offset + source.length } },
  };
}

function paragraph(children: TestNode[]): TestNode {
  return { type: "paragraph", children };
}

function root(children: TestNode[]): TestNode {
  return { type: "root", children };
}

function typesOf(node: TestNode): string[] {
  return (node.children ?? []).map((child) => child.type);
}

describe("math rewrite: tight dollars", () => {
  it("constructs inlineMath with the exact mdast-util-math shape", () => {
    const tree = root([paragraph([textNode("$x^2$", "$x^2$")])]);
    rewriteMathTree(tree as never, "$x^2$");

    const para = tree.children![0];
    expect(typesOf(para)).toEqual(["inlineMath"]);
    const math = para.children![0];
    expect(math.value).toBe("x^2");
    expect(math.data).toEqual({
      hName: "code",
      hProperties: { className: ["language-math", "math-inline"] },
      hChildren: [{ type: "text", value: "x^2" }],
    });
  });

  it("renders line-start $x$ inline", () => {
    const tree = root([paragraph([textNode("$x$", "$x$")])]);
    rewriteMathTree(tree as never, "$x$");
    expect(typesOf(tree.children![0])).toEqual(["inlineMath"]);
    expect(tree.children![0].children![0].value).toBe("x");
  });

  it("leaves currency and loose dollars literal", () => {
    const literals: Array<[string, string]> = [
      ["$9.99", "$9.99"],
      ["$HOME", "$HOME"],
      ["$1", "$1"],
      ["$5 and $7", "$5 and $7"],
      ["$ x $", "$ x $"],
      ["\\$", "$"],
      ["\\$x$", "$x$"],
      ["$$x$", "$$x$"],
    ];
    for (const [source, value] of literals) {
      const tree = root([paragraph([textNode(source, value)])]);
      rewriteMathTree(tree as never, source);
      expect(typesOf(tree.children![0]), `source: ${source}`).toEqual(["text"]);
      expect(tree.children![0].children![0].value).toBe(value);
    }
  });

  it("does not treat an entity-encoded dollar as a delimiter (recorded limitation)", () => {
    const source = "&#36;x^2$";
    const tree = root([paragraph([textNode(source, "$x^2$")])]);
    rewriteMathTree(tree as never, source);
    expect(typesOf(tree.children![0])).toEqual(["text"]);
  });

  it("skips the whole node when a named entity cannot decode to one char", () => {
    const source = "a &NotEqualTilde; $x^2$";
    const value = "a \u2242\u0338 $x^2$";
    const tree = root([paragraph([textNode(source, value)])]);
    rewriteMathTree(tree as never, source);
    expect(typesOf(tree.children![0])).toEqual(["text"]);
  });
});

describe("math rewrite: bracket delimiters", () => {
  it("constructs inlineMath from single-backslash \\(...\\) source", () => {
    // Source `\(` is an escape micromark resolves to `(` in the value;
    // detection must happen in source space (Phase 0 finding).
    const source = "\\(x^2\\)";
    const tree = root([paragraph([textNode(source, "(x^2)")])]);
    rewriteMathTree(tree as never, source);

    const para = tree.children![0];
    expect(typesOf(para)).toEqual(["inlineMath"]);
    expect(para.children![0].value).toBe("x^2");
  });

  it("constructs display math from a sole-paragraph \\[...\\]", () => {
    const source = "\\[y^2 + 1\\]";
    const tree = root([paragraph([textNode(source, "[y^2 + 1]")])]);
    rewriteMathTree(tree as never, source);

    expect(typesOf(tree)).toEqual(["math"]);
    const math = tree.children![0];
    expect(math.value).toBe("y^2 + 1");
    expect(math.meta).toBeNull();
    expect(math.data).toEqual({
      hName: "pre",
      hChildren: [
        {
          type: "element",
          tagName: "code",
          properties: { className: ["language-math", "math-display"] },
          children: [{ type: "text", value: "y^2 + 1" }],
        },
      ],
    });
  });

  it("emits inlineMath for \\[...\\] in phrasing context", () => {
    const source = "see \\[y^2\\] now";
    const tree = root([paragraph([textNode(source, "see [y^2] now")])]);
    rewriteMathTree(tree as never, source);

    const para = tree.children![0];
    expect(typesOf(para)).toEqual(["text", "inlineMath", "text"]);
    expect(para.children![1].value).toBe("y^2");
  });
});

describe("math rewrite: masking and idempotence", () => {
  it("leaves text under code/inlineCode/html parents untouched", () => {
    for (const parentType of ["code", "inlineCode", "html"]) {
      const tree = root([{ type: parentType, children: [textNode("$x^2$", "$x^2$")] } as TestNode]);
      rewriteMathTree(tree as never, "$x^2$");
      expect(typesOf(tree.children![0]), `parent: ${parentType}`).toEqual(["text"]);
    }
  });

  it("is idempotent: a second run on the same tree is a no-op", () => {
    const source = "a $x^2$ and \\(y^2\\) b";
    const value = "a $x^2$ and (y^2) b";
    const tree = root([paragraph([textNode(source, value)])]);
    rewriteMathTree(tree as never, source);
    const afterFirst = JSON.stringify(tree);
    rewriteMathTree(tree as never, source);
    expect(JSON.stringify(tree)).toBe(afterFirst);
    expect(typesOf(tree.children![0])).toEqual([
      "text",
      "inlineMath",
      "text",
      "inlineMath",
      "text",
    ]);
  });
});
