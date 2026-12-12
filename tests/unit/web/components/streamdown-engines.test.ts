import { describe, expect, it } from "bun:test";
import { detectEngineTriggers } from "@web/components/assistant-ui/elements/streamdownPlugins";

/**
 * Trigger detection for the lazy Streamdown loader: cheap scans over the
 * revealed text deciding which heavy engines to import. Pure function —
 * the cursor/warmup behaviour is covered by the DOM suite.
 */
describe("streamdown engine trigger detection", () => {
  it("triggers code on fenced and indented blocks", () => {
    expect(detectEngineTriggers("before\n```ts\nconst x = 1;\n```")).toContain("code");
    expect(detectEngineTriggers("before\n~~~\ncode\n~~~")).toContain("code");
    expect(detectEngineTriggers("text\n    indented code")).toContain("code");
  });

  it("triggers code on a mermaid fence (the Mermaid renderer owns its own import)", () => {
    const found = detectEngineTriggers("```mermaid\ngraph TD;\n```");
    expect(found).toContain("code");
    expect(found).not.toContain("mermaid");
  });

  it("triggers math on dollars, escapes, and math fences", () => {
    expect(detectEngineTriggers("costs $$x^2$$ total")).toContain("math");
    expect(detectEngineTriggers("inline \\(x^2\\) here")).toContain("math");
    expect(detectEngineTriggers("\\[y^2\\]")).toContain("math");
    expect(detectEngineTriggers("```math\nx^2\n```")).toContain("math");
    expect(detectEngineTriggers("tight $x^2$ pair")).toContain("math");
    // A lone dollar is not math: currency must not load KaTeX.
    expect(detectEngineTriggers("price is $9.99")).not.toContain("math");
    expect(detectEngineTriggers("$HOME and $PATH")).not.toContain("math");
  });

  it("triggers nothing on plain prose", () => {
    expect(detectEngineTriggers("just some words\n\nand a paragraph")).toEqual([]);
  });
});
