/** Bounded static evaluation: the public limits actually stop the walk. */
import { describe, expect, it } from "bun:test";
import { evaluateStaticSpec } from "@json-render/core";

/** A chain of `depth` Card elements, each the child of the previous. */
function chain(depth: number) {
  const elements: Record<string, unknown> = {};
  for (let index = 0; index < depth; index += 1) {
    elements[`e${index}`] = {
      type: "Card",
      props: {},
      children: index + 1 < depth ? [`e${index + 1}`] : [],
    };
  }
  return { root: "e0", elements } as never;
}

describe("evaluateStaticSpec limits", () => {
  it("evaluates a small spec", () => {
    const result = evaluateStaticSpec(chain(3));
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.nodeCount).toBeGreaterThan(0);
  });

  it("truncates at maxDepth instead of walking forever", () => {
    const result = evaluateStaticSpec(chain(10), { maxDepth: 3 });
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.nodeCount).toBeLessThanOrEqual(4);
  });

  it("fails closed at maxNodes", () => {
    const result = evaluateStaticSpec(chain(10), { maxNodes: 2 });
    expect(result.status).toBe("fatal");
    if (result.status === "fatal") {
      expect(result.issue.code).toBe("limit");
      expect(result.issue.message).toContain("node");
    }
  });

  it("fails closed at maxValues", () => {
    const result = evaluateStaticSpec(chain(10), { maxValues: 1 });
    expect(result.status).toBe("fatal");
    if (result.status === "fatal") expect(result.issue.code).toBe("limit");
  });
});
