import { describe, it, expect, beforeAll } from "bun:test";
import { REPO_ROOT } from "../../../helpers/repo-root";
import path from "node:path";

/**
 * Source-level guard for the reply renderer's Streamdown contract.
 *
 * This is NOT a behavioural test. There is no DOM, so a render here would be a
 * `react-dom/server` static snapshot - and the contract below is about props
 * that must be PASSED to a third-party primitive, which no snapshot can
 * distinguish from defaults. The contract is therefore asserted against the
 * source, and behaviour is confirmed by the DOM/browser suites instead.
 *
 * Why it matters: the direct-substrate phase renders core `<Streamdown>`
 * (the assistant-ui wrapper is gone), D6 link routing lives in a module-scope
 * `a`, and engines load lazily through the loader. If someone reintroduces the
 * wrapper, flips `mode`, inlines a fresh component identity, or spreads the
 * shiki theme per render, this fails.
 */
const PRIMITIVE = /<Streamdown[\s\S]*?<\/Streamdown>/;

let source = "";

beforeAll(async () => {
  source = await Bun.file(
    path.join(REPO_ROOT, "web/src/components/assistant-ui/elements/markdown-text.tsx"),
  ).text();
});

describe("reply Markdown renderer (Streamdown)", () => {
  it("renders core Streamdown in the aui-md container with a status attribute", () => {
    const element = source.match(PRIMITIVE)?.[0] ?? "";
    expect(element).not.toBe("");
    expect(element).toContain('className="aui-md"');
    expect(element).toContain("data-status={status}");
    expect(source).not.toContain("StreamdownTextPrimitive");
    expect(source).not.toContain("containerProps");
  });

  it("never flips mode; liveness is isAnimating + parseIncompleteMarkdown", () => {
    const element = source.match(PRIMITIVE)?.[0] ?? "";
    expect(element).toContain('mode="streaming"');
    expect(element).toContain("isAnimating={running}");
    expect(element).toContain("parseIncompleteMarkdown={running}");
    expect(element).toMatch(/\banimated\b/);
    expect(element).toContain('caret="block"');
    expect(element).toContain('dir="auto"');
    expect(source).not.toContain("smooth");
  });

  it("binds the owned rehype chain and passes it to Streamdown", () => {
    // The chain itself (native steps kept, D6 harden narrowing) is built and
    // unit-tested in `config/markdown.ts`; here we pin that this module uses
    // that one builder and hands the result to the primitive.
    expect(source).toContain("buildRehypePlugins(");
    expect(source).toContain("MARKDOWN_IMAGE_HOSTS");
    expect(source).toContain('typeof window === "undefined" ? null : window.location.origin');
    const element = source.match(PRIMITIVE)?.[0] ?? "";
    expect(element).toContain("rehypePlugins={REHYPE_PLUGINS}");
  });

  it("keeps remend text-only and defers text itself", () => {
    expect(source).toContain('linkMode: "text-only"');
    expect(source).toContain("useDeferredValue(part.text)");
    expect(source).not.toContain("preprocess");
  });

  it("loads engines through the loader and passes the shiki theme as a constant", () => {
    const element = source.match(PRIMITIVE)?.[0] ?? "";
    expect(element).toContain("plugins={streamdownPlugins}");
    expect(element).toContain("shikiTheme={SHIKI_THEME_PAIR}");
    expect(source).toContain("useStreamdownPlugins(part.text)");
    expect(source).not.toContain("[...SHIKI_THEME]");
    // Phase 4 dropped the manual grammar warmup (measured ~170ms first-fence
    // regression accepted; see the strip-down plan §5).
    expect(source).not.toContain("useEngineWarmup");
  });

  it("keeps link routing module-scope and code behind the dispatcher", () => {
    expect(source).toContain("a: MarkdownLink");
    expect(source).toContain("const MarkdownLink");
    expect(source).toContain("code: StreamdownCode");
    // Inline code uses the documented virtual component, not a code probe.
    expect(source).toContain("inlineCode: InlineCode");
    expect(source).not.toContain("componentsByLanguage");
    expect(source).not.toContain("CodeHeader");
    expect(source).not.toContain("SyntaxHighlighter:");
  });

  it("handles in-page footnote fragments without changing the URL", () => {
    expect(source).toContain("user-content-");
    expect(source).toContain("followFragment");
    expect(source).toContain("scrollIntoView");
    expect(source).toContain("preventDefault");
  });

  it("registers diff as a stable native renderer and leaves ui-spec for later", async () => {
    const renderers = await Bun.file(
      path.join(REPO_ROOT, "web/src/components/assistant-ui/elements/streamdownRenderers.ts"),
    ).text();
    expect(renderers).toMatch(/\[\s*\{ language: "diff", component: DiffRenderer \}/);
    expect(renderers).toContain("ui-spec");
    expect(source).toContain("renderers: STREAMDOWN_RENDERERS");
  });
});
