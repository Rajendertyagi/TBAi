import { describe, it, expect, beforeAll } from "bun:test";
import { REPO_ROOT } from "../../../helpers/repo-root";
import path from "node:path";

/**
 * Source-level guard for the reply renderer's Streamdown contract.
 *
 * This is NOT a behavioural test. There is no DOM, so a render here would be a
 * `react-dom/server` static snapshot — and the contract below is about props
 * that must be PASSED to a third-party primitive, which no snapshot can
 * distinguish from defaults. The contract is therefore asserted against the
 * source, and behaviour is confirmed by the DOM/browser suites instead.
 *
 * Why it matters: D5 replaces the `smooth` typewriter with native
 * `animated` + block caret; D6 puts link routing in a module-scope `a`;
 * engines load lazily through the loader. If someone drops an override,
 * reintroduces `smooth`/`preprocess`, or inlines a fresh `a`, this fails.
 */
const PRIMITIVE = /<StreamdownTextPrimitive[\s\S]*?\/>/;

let source = "";

beforeAll(async () => {
  source = await Bun.file(
    path.join(REPO_ROOT, "web/src/components/assistant-ui/elements/markdown-text.tsx"),
  ).text();
});

describe("reply Markdown renderer (Streamdown)", () => {
  it("renders the Streamdown primitive in the aui-md container", () => {
    const element = source.match(PRIMITIVE)?.[0] ?? "";
    expect(element).not.toBe("");
    expect(element).toContain('containerClassName="aui-md"');
  });

  it("defers parsing and uses native animated + block caret (D5)", () => {
    const element = source.match(PRIMITIVE)?.[0] ?? "";
    expect(element).toMatch(/\bdefer\b/);
    expect(element).toMatch(/\banimated\b/);
    expect(element).toContain('caret="block"');
    expect(element).not.toContain("smooth");
  });

  it("wires remend text-only, the D6 security spec, and auto direction", () => {
    const element = source.match(PRIMITIVE)?.[0] ?? "";
    expect(element).toContain('remend={{ linkMode: "text-only" }}');
    expect(element).toContain('allowedProtocols: ["https", "mailto"]');
    expect(element).toContain("allowDataImages: false");
    expect(element).toContain('dir="auto"');
  });

  it("loads engines through the loader with the locked shiki theme", () => {
    const element = source.match(PRIMITIVE)?.[0] ?? "";
    expect(element).toContain("plugins={plugins}");
    expect(element).toContain("shikiTheme={[...SHIKI_THEME]}");
    expect(source).toContain("useStreamdownPlugins(text)");
    // Phase 4 dropped the manual grammar warmup (measured ~170ms first-fence
    // regression accepted; see the strip-down plan §5).
    expect(source).not.toContain("useEngineWarmup");
  });

  it("has no text preprocess, memoize wrapper, or legacy imports", () => {
    expect(source).not.toContain("preprocess");
    expect(source).not.toContain("memoizeMarkdownComponents");
    expect(source).not.toContain("remarkGfm");
    expect(source).not.toContain("@assistant-ui/react-markdown/styles/dot.css");
    expect(source).not.toContain("MarkdownTextPrimitive");
    expect(source).not.toContain("BoundedSyntaxHighlighter");
    expect(source).not.toContain("MermaidSyntaxHighlighter");
  });

  it("keeps link routing module-scope and code behind the dispatcher", () => {
    expect(source).toContain("a: MarkdownLink");
    expect(source).toContain("const MarkdownLink");
    expect(source).toContain("code: StreamdownCode");
    // The dispatcher owns diff/mermaid routing now; the adapter triggers
    // (CodeHeader/SyntaxHighlighter/componentsByLanguage) must stay out.
    expect(source).not.toContain("componentsByLanguage");
    expect(source).not.toContain("CodeHeader");
    expect(source).not.toContain("SyntaxHighlighter");
  });
});
