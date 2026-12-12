import { describe, expect, it } from "bun:test";
import {
  createDollarScanState,
  detectEngineTriggers,
  scanDollarMath,
} from "@web/components/assistant-ui/elements/streamdownPlugins";

/**
 * Trigger detection for the lazy Streamdown loader. Two pure pieces:
 * `detectEngineTriggers` for self-delimiting openers (fences, `$$`, `\(`, `\[`)
 * and `scanDollarMath` for the inline `$...$` pairing that must survive
 * arbitrarily long spans. The hook wiring is covered by the DOM suite.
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

  it("triggers math on display dollars, escapes, and math fences", () => {
    expect(detectEngineTriggers("costs $$x^2$$ total")).toContain("math");
    expect(detectEngineTriggers("inline \\(x^2\\) here")).toContain("math");
    expect(detectEngineTriggers("\\[y^2\\]")).toContain("math");
    expect(detectEngineTriggers("```math\nx^2\n```")).toContain("math");
  });

  it("triggers nothing on plain prose or a lone dollar", () => {
    expect(detectEngineTriggers("just some words\n\nand a paragraph")).toEqual([]);
    expect(detectEngineTriggers("price is $9.99")).toEqual([]);
  });

  it("pairs inline dollars within one chunk, rejecting currency and home-dir dollars", () => {
    const scan = (text: string): boolean => scanDollarMath(text, createDollarScanState());
    expect(scan("tight $x^2$ pair")).toBe(true);
    expect(scan("price is $9.99")).toBe(false);
    expect(scan("$HOME and $PATH")).toBe(false);
    expect(scan("Range $5 and $7 total")).toBe(false);
    expect(scan("spaced $ x $ end")).toBe(false);
    // An escaped dollar is literal and never pairs.
    expect(scan("escaped \\$x$ end")).toBe(false);
  });

  it("pairs a formula whose opener left the overlap window long ago", () => {
    const state = createDollarScanState();
    expect(scanDollarMath("Value $", state)).toBe(false);
    // The middle is far beyond TRIGGER_OVERLAP_CHARS.
    expect(scanDollarMath("x".repeat(200), state)).toBe(false);
    // The closer is judged from the remembered opener.
    expect(scanDollarMath("$ done", state)).toBe(true);
  });

  it("reconsiders a failed closer as an opener (currency before a formula)", () => {
    const scan = (text: string): boolean => scanDollarMath(text, createDollarScanState());
    // The middle dollar fails as a closer (space on its left) but opens the
    // real `$x$` pair; consuming it would leave the formula literal.
    expect(scan("It costs $5 and $x$")).toBe(true);
    // With no later closer, the same shape stays literal.
    expect(scan("It costs $5 and $7")).toBe(false);
    expect(scan("$HOME and $PATH")).toBe(false);
  });

  it("honours escape parity across chunks", () => {
    const odd = createDollarScanState();
    scanDollarMath("math $x\\", odd); // one trailing backslash
    expect(scanDollarMath("$", odd)).toBe(false); // escaped: no closer

    const even = createDollarScanState();
    scanDollarMath("math $x\\\\", even); // two trailing backslashes
    expect(scanDollarMath("$", even)).toBe(true); // unescaped: closes
  });

  it("rebuilds pairing from a fresh state after a non-append edit", () => {
    const carried = createDollarScanState();
    scanDollarMath("$a", carried); // leaves an unmatched opener
    // Reusing the stale state would treat the edited text's dollar as a closer...
    expect(scanDollarMath("b$", carried)).toBe(true);
    // ...while the hook's contract - reset, then scan the whole new text -
    // finds no opener at all.
    expect(scanDollarMath("b$", createDollarScanState())).toBe(false);
  });

  it("does not pair when the closing dollar is preceded by a space", () => {
    const state = createDollarScanState();
    expect(scanDollarMath("price $9", state)).toBe(false);
    expect(scanDollarMath(".99 and $", state)).toBe(false);
  });
});
