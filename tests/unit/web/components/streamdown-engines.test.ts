import { describe, expect, it } from "bun:test";
import { detectEngineTriggers } from "@web/components/assistant-ui/elements/streamdownEngines";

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

  it("triggers mermaid (and code) on a mermaid fence", () => {
    const found = detectEngineTriggers("```mermaid\ngraph TD;\n```");
    expect(found).toContain("mermaid");
    expect(found).toContain("code");
  });

  it("triggers math on dollars, escapes, and math fences", () => {
    expect(detectEngineTriggers("costs $$x^2$$ total")).toContain("math");
    expect(detectEngineTriggers("inline \\(x^2\\) here")).toContain("math");
    expect(detectEngineTriggers("\\[y^2\\]")).toContain("math");
    expect(detectEngineTriggers("```math\nx^2\n```")).toContain("math");
    // Single `$` is a deliberate cheap trigger (plan): currency mentions
    // may load KaTeX unnecessarily, which is harmless vs missing math.
    expect(detectEngineTriggers("price is $9.99")).toContain("math");
  });

  it("triggers nothing on plain prose", () => {
    expect(detectEngineTriggers("just some words\n\nand a paragraph")).toEqual([]);
  });
});
