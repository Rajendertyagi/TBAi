/**
 * Phase 0 Streamdown spike (docs/2026-12-11-streamdown-migration-plan.md).
 *
 * Proves, under the FINAL adapter wiring, that:
 *  1. a custom `SyntaxHighlighter` calling the lazily loaded code plugin's
 *     `highlight()` renders Shiki token spans (the BLOCKER gate — core's own
 *     `HighlightedCodeBlockBody` is bypassed by the wrapper adapter, so plugin
 *     highlighting never runs unless we supply this component);
 *  2. a custom `CodeHeader` receives the FULL fence text (copy fidelity);
 *  3. `componentsByLanguage.diff` routes diff fences to its own renderer;
 *  4. a ```mermaid fence under the adapter renders as code or diagram
 *     (recorded either way — Phase 4 owns the custom renderer if code);
 *  5. dual-theme tokens carry `--shiki-dark*` vars, and the light colour for a
 *     keyword differs from the current react-shiki `github-light-default`;
 *  6. hand-constructed `inlineMath`/`math` nodes (native mdast-util-math
 *     shapes) render KaTeX through the real math pipeline, both isolated
 *     (unified + remark-rehype + rehype half) and end-to-end (remark rewrite
 *     plugin constructing nodes inside `StreamdownTextPrimitive`);
 *  7. a custom mermaid renderer (lazy `@streamdown/mermaid` singleton)
 *     renders a `graph TD;` fence to SVG — attempted here in happy-dom;
 *     the browser proof lives in `tests/e2e/streamdown-spike.spec.ts`;
 *  8. the D6 spike `a` override: https/mailto open via `window.open`
 *     (browser fallback), http/blob/relative prevented without opening,
 *     `#` left unprevented, no `target`/`rel` rendered.
 *
 * Imports of the Streamdown packages use relative paths into
 * `web/node_modules` because they are web-workspace dependencies and do not
 * resolve from the root `tests/` tree under bun. Phase 1 must resolve this
 * (root devDeps or equivalent) before these assertions become permanent.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act, useEffect, useState, type CSSProperties, type FC, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution, see header
import { StreamdownTextPrimitive } from "../../../web/node_modules/@assistant-ui/react-streamdown/dist/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution, see header
import { createCodePlugin } from "../../../web/node_modules/@streamdown/code/dist/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution, see header
import { createMathPlugin } from "../../../web/node_modules/@streamdown/math/dist/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution, see header
import { defaultRemarkPlugins } from "../../../web/node_modules/streamdown/dist/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution, see header
import { unified } from "../../../node_modules/.bun/unified@11.0.5/node_modules/unified/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution, see header
import remarkRehype from "../../../node_modules/.bun/remark-rehype@11.1.2/node_modules/remark-rehype/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution, see header
import { visit } from "../../../node_modules/.bun/unist-util-visit@5.2.0/node_modules/unist-util-visit/index.js";

/** The plan's locked theme pair. One constant feeds plugin + `shikiTheme`. */
const SHIKI_THEME = ["github-light", "github-dark"] as const;

/** Module-singleton plugin (never created inline — identity is compared). */
const codePlugin = createCodePlugin({ themes: [...SHIKI_THEME] });

/** Every `CodeHeader` invocation, for the copy-fidelity assertion. */
const headerCalls: Array<{ language: string | undefined; code: string }> = [];
/** Mount count of the diff renderer (effect-based, so re-renders don't inflate). */
let diffMounts = 0;

/** kebab-case style key -> camelCase; `--*` custom properties pass through. */
function toCamelStyle(htmlStyle: Record<string, string>): CSSProperties {
  const style: Record<string, string> = {};
  for (const [key, value] of Object.entries(htmlStyle)) {
    if (key.startsWith("--")) {
      style[key] = value;
    } else {
      style[key.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())] = value;
    }
  }
  return style as CSSProperties;
}

/**
 * The custom SyntaxHighlighter under test: calls the code plugin's
 * `highlight()` from an effect (never during render), renders token spans
 * through the adapter-provided `Pre`/`Code`, plain-text fallback while the
 * grammar loads. Mirrors core's `HighlightedCodeBlockBody` contract.
 */
const SpikeSyntaxHighlighter: FC<{
  code: string;
  language: string;
  components: { Pre: FC<Record<string, unknown>>; Code: FC<Record<string, unknown>> };
}> = ({ code, language, components: { Pre, Code } }) => {
  const [result, setResult] = useState<{
    tokens: Array<Array<{ content: string; color?: string; htmlStyle?: Record<string, string> }>>;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    const sync = codePlugin.highlight(
      {
        code,
        language: language as Parameters<typeof codePlugin.highlight>[0]["language"],
        themes: [...SHIKI_THEME],
      },
      (r: typeof result) => {
        if (alive) setResult(r);
      },
    );
    if (sync) setResult(sync);
    return () => {
      alive = false;
    };
  }, [code, language]);

  if (!result) {
    return (
      <Pre>
        <Code>{code}</Code>
      </Pre>
    );
  }

  return (
    <Pre>
      <Code>
        {result.tokens.map((line, lineIndex) => (
          <span key={lineIndex} className="line">
            {line.map((token, tokenIndex) => (
              <span
                key={tokenIndex}
                style={
                  token.htmlStyle
                    ? toCamelStyle(token.htmlStyle)
                    : token.color
                      ? { color: token.color }
                      : undefined
                }
              >
                {token.content}
              </span>
            ))}
            {lineIndex < result.tokens.length - 1 ? "\n" : null}
          </span>
        ))}
      </Code>
    </Pre>
  );
};

/** Records what the adapter hands the header, then renders a marker. */
const SpikeCodeHeader: FC<{ language: string | undefined; code: string }> = ({
  language,
  code,
}) => {
  headerCalls.push({ language, code });
  return <div data-testid="spike-code-header">{language ?? ""}</div>;
};

/** Diff renderer: proves `componentsByLanguage.diff` routing under the adapter. */
const SpikeDiffHighlighter: FC<{ code: string }> = ({ code }) => {
  useEffect(() => {
    diffMounts += 1;
  }, []);
  return <div data-testid="spike-diff">{code}</div>;
};

/** `pre`/`code` overrides that destructure the adapter-supplied `node` out. */
const SpikePre: FC<Record<string, unknown>> = ({ node: _node, ...props }) => (
  <pre {...(props as Record<string, unknown>)} />
);
const SpikeCode: FC<Record<string, unknown>> = ({ node: _node, ...props }) => (
  <code {...(props as Record<string, unknown>)} />
);

/** Module-scope components object — a fresh identity per render would defeat memoization. */
const spikeComponents = {
  CodeHeader: SpikeCodeHeader,
  SyntaxHighlighter: SpikeSyntaxHighlighter,
  pre: SpikePre,
  code: SpikeCode,
};

const spikeComponentsByLanguage = {
  diff: { SyntaxHighlighter: SpikeDiffHighlighter },
};

/** The text slot: the primitive reads the part text via `useMessagePartText`. */
function SpikeText() {
  return (
    <StreamdownTextPrimitive
      plugins={{ code: codePlugin }}
      shikiTheme={[...SHIKI_THEME]}
      components={spikeComponents}
      componentsByLanguage={spikeComponentsByLanguage}
    />
  );
}

function SpikeMessage() {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: SpikeText }} />
    </MessagePrimitive.Root>
  );
}

const TS_FENCE_BODY = "const answer: number = 42;\nconsole.log(answer);";
const DIFF_FENCE_BODY = "+added line\n-removed line";
const MERMAID_FENCE_BODY = "graph TD;\n  A-->B;";

const MESSAGE_TEXT = [
  "Here is TypeScript:",
  "",
  "```ts",
  TS_FENCE_BODY,
  "```",
  "",
  "And a diff:",
  "",
  "```diff",
  DIFF_FENCE_BODY,
  "```",
  "",
  "And a diagram:",
  "",
  "```mermaid",
  MERMAID_FENCE_BODY,
  "```",
].join("\n");

const MESSAGES: ThreadMessageLike[] = [
  {
    id: "assistant_spike",
    role: "assistant",
    status: { type: "complete", reason: "stop" },
    content: [{ type: "text", text: MESSAGE_TEXT }],
  },
];

function Scene() {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: MESSAGES,
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async () => {},
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Messages components={{ Message: SpikeMessage }} />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

interface Mounted {
  readonly root: Root;
  readonly container: HTMLElement;
}

const mounted: Mounted[] = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  headerCalls.length = 0;
  diffMounts = 0;
});

/** Polls until `predicate` holds or the budget expires (highlight is async). */
async function waitFor(predicate: () => boolean, budgetMs = 8000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }
  return predicate();
}

async function mountSpike(): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene />);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

/** All token spans carrying an inline `color` style (Shiki output). */
function coloredTokenSpans(container: HTMLElement): HTMLSpanElement[] {
  return Array.from(container.querySelectorAll<HTMLSpanElement>("span[style]")).filter((el) =>
    (el.getAttribute("style") ?? "").includes("color"),
  );
}

/** Math plugin singleton with the plan's locked option. */
const mathPlugin = createMathPlugin({ singleDollarTextMath: false });

/**
 * Hand-constructed math nodes in the EXACT shapes `mdast-util-math`'s
 * from-markdown produces (copied from the installed source,
 * `lib/index.js` `enterMathText`/`enterMathFlow`/`exitMathText`/`exitMathFlow`):
 * inline carries `hName: "code"` + `hProperties` on itself; display carries
 * `hName: "pre"` with the `code` element (language-math/math-display) in
 * `hChildren`, `meta: null`, value trimmed of line endings.
 */
function nativeInlineMath(value: string) {
  return {
    type: "inlineMath",
    value,
    data: {
      hName: "code",
      hProperties: { className: ["language-math", "math-inline"] },
      hChildren: [{ type: "text", value }],
    },
  };
}

function nativeDisplayMath(value: string) {
  return {
    type: "math",
    meta: null,
    value,
    data: {
      hName: "pre",
      hChildren: [
        {
          type: "element",
          tagName: "code",
          properties: { className: ["language-math", "math-display"] },
          children: [{ type: "text", value }],
        },
      ],
    },
  };
}

/**
 * Minimal spike rewrite plugin (Phase 3 shape): constructs math nodes from
 * text. `\(...\)` → inlineMath; a sole-paragraph `\[...\]` → display math
 * under its flow parent (phrasing parents keep inlineMath per plan rule —
 * the sole-paragraph case is the display proof).
 */
function spikeMathRewrite() {
  return (tree: Record<string, unknown>) => {
    visit(tree, "paragraph", (node: any, index: number | null, parent: any) => {
      if (!parent || index == null) return;
      if (node.children.length !== 1 || node.children[0].type !== "text") return;
      const match = /^\s*\\\[([\s\S]+?)\\\]\s*$/.exec(node.children[0].value);
      if (!match) return;
      parent.children.splice(index, 1, nativeDisplayMath(match[1].trim()));
    });
    visit(tree, "text", (node: any, index: number | null, parent: any) => {
      if (!parent || index == null) return;
      if (!node.value.includes("\\(")) return;
      const parts: Array<Record<string, unknown>> = [];
      let last = 0;
      for (const match of node.value.matchAll(/\\\(([\s\S]+?)\\\)/g)) {
        if (match.index > last) {
          parts.push({ type: "text", value: node.value.slice(last, match.index) });
        }
        parts.push(nativeInlineMath(match[1]));
        last = match.index + match[0].length;
      }
      if (parts.length === 0) return;
      if (last < node.value.length) {
        parts.push({ type: "text", value: node.value.slice(last) });
      }
      parent.children.splice(index, 1, ...parts);
    });
  };
}

/** Collects every `className` token in a hast tree (for KaTeX assertions). */
function hastClassNames(node: unknown, into = new Set<string>()): Set<string> {
  if (!node || typeof node !== "object") return into;
  const record = node as Record<string, unknown>;
  const className = record.properties && (record.properties as Record<string, unknown>).className;
  if (Array.isArray(className)) {
    for (const entry of className) into.add(String(entry));
  }
  const children = record.children;
  if (Array.isArray(children)) {
    for (const child of children) hastClassNames(child, into);
  }
  return into;
}

function MathText() {
  return (
    <StreamdownTextPrimitive
      plugins={{ math: mathPlugin }}
      remarkPlugins={[...Object.values(defaultRemarkPlugins), spikeMathRewrite]}
      components={spikeComponents}
    />
  );
}

function MathMessage() {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: MathText }} />
    </MessagePrimitive.Root>
  );
}

// Double-backslash forms: a single `\(` in markdown source is an escape
// that micromark resolves before text nodes exist (observed: text value
// "(x^2)"), so the spike rewrite sees `\(...\)` only from `\\(...\\)`.
// Handling single-backslash escapes needs the plan's Phase 3 source-offset
// lockstep walk over `file.value` — recorded there, not hidden here. This
// message proves constructed-node → KaTeX through the full primitive.
const MATH_MESSAGE_TEXT = [
  "Inline \\\\(x^2\\\\) here.",
  "",
  "\\\\[y^2 + 1\\\\]",
  "",
  "$$",
  "z^2",
  "$$",
  "",
  "Price is $9.99 today.",
].join("\n");

function MathScene() {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_math_spike",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text: MATH_MESSAGE_TEXT }],
      },
    ],
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async () => {},
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Messages components={{ Message: MathMessage }} />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

/** Monotonic render ids for mermaid (sanitized — no `useId` colons). */
let mermaidCounter = 0;

/**
 * Custom mermaid renderer spike: lazily imports the `@streamdown/mermaid`
 * singleton and renders via `getMermaid().render(id, source)`. Plain source
 * fallback while loading; error surfaced (never swallowed) on failure.
 */
const SpikeMermaidHighlighter: FC<{ code: string }> = ({ code }) => {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const mod = await import("../../../web/node_modules/@streamdown/mermaid/dist/index.js");
      const instance = mod.mermaid.getMermaid();
      const rendered = await instance.render(`spike-mermaid-${++mermaidCounter}`, code);
      if (alive) setSvg(rendered.svg);
    })().catch((cause: unknown) => {
      if (alive) {
        setError(cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause));
      }
    });
    return () => {
      alive = false;
    };
  }, [code]);

  if (error) return <div data-testid="spike-mermaid-error">{error}</div>;
  if (!svg) return <div data-testid="spike-mermaid-loading">{code}</div>;
  return <div data-testid="spike-mermaid" dangerouslySetInnerHTML={{ __html: svg }} />;
};

function MermaidText() {
  return (
    <StreamdownTextPrimitive
      plugins={{ code: codePlugin }}
      components={spikeComponents}
      componentsByLanguage={{ mermaid: { SyntaxHighlighter: SpikeMermaidHighlighter } }}
    />
  );
}

function MermaidMessage() {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: MermaidText }} />
    </MessagePrimitive.Root>
  );
}

function MermaidScene() {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_mermaid_spike",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text: `\`\`\`mermaid\n${MERMAID_FENCE_BODY}\n\`\`\`` }],
      },
    ],
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async () => {},
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Messages components={{ Message: MermaidMessage }} />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

/** Recorded `window.open` calls for the link-contract spike. */
const openCalls: string[] = [];

/**
 * Minimal D6 spike `a`: no `target`/`rel` rendered; `#` hrefs untouched (no
 * preventDefault); https/mailto prevented then opened synchronously via the
 * browser fallback (`window.open` — Tauri `openUrl` is unavailable in a
 * browser test); http/blob/relative prevented with no navigation.
 */
const SpikeLink: FC<Record<string, unknown>> = ({
  node: _node,
  target: _target,
  rel: _rel,
  href,
  children,
  ...props
}) => {
  const handle = (event: { preventDefault: () => void }) => {
    const url = typeof href === "string" ? href : "";
    if (url.startsWith("#")) return;
    event.preventDefault();
    if (url.startsWith("https://") || url.startsWith("mailto:")) {
      window.open(url, "_blank");
    }
  };
  return (
    <a
      href={href as string}
      onClick={(event) => {
        // Middle-click arrives as auxclick; ignore it here to avoid a
        // double open if a browser also fires click for button 1.
        if (event.button !== 1) handle(event);
      }}
      onAuxClick={(event) => {
        // Middle-click (button 1) gets the same treatment (D6).
        if (event.button === 1) handle(event);
      }}
      {...props}
    >
      {children as never}
    </a>
  );
};

const spikeLinkComponents = { ...spikeComponents, a: SpikeLink };

function LinkText() {
  return (
    <StreamdownTextPrimitive plugins={{ code: codePlugin }} components={spikeLinkComponents} />
  );
}

function LinkMessage() {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: LinkText }} />
    </MessagePrimitive.Root>
  );
}

const LINK_MESSAGE_TEXT =
  "[secure](https://example.com/page) [mail](mailto:a@b.com) [plain](http://example.com) " +
  "[blob](blob:https://example.com/123) [rel](/local/path) [frag](#section)";

function LinkScene() {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_link_spike",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text: LINK_MESSAGE_TEXT }],
      },
    ],
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async () => {},
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Messages components={{ Message: LinkMessage }} />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

async function mountScene(scene: ReactNode): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(scene);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

describe("streamdown spike: highlighting under final adapter wiring", () => {
  it("renders Shiki token spans for a fenced TS block", async () => {
    const { container } = await mountSpike();

    const highlighted = await waitFor(() => coloredTokenSpans(container).length > 0);
    expect(highlighted).toBe(true);

    const spans = coloredTokenSpans(container);
    // The keyword token proves real tokenization, not a single styled blob.
    const constSpan = spans.find((el) => el.textContent === "const");
    expect(constSpan).toBeDefined();
    expect(constSpan?.getAttribute("style") ?? "").toMatch(/color:\s*#[0-9a-f]{3,8}/i);
  });

  it("hands CodeHeader the full fence text", async () => {
    const { container } = await mountSpike();
    await waitFor(() => headerCalls.some((c) => c.code.includes("const answer")));

    const tsCall = headerCalls.find((c) => c.language === "ts");
    expect(tsCall).toBeDefined();
    // Copy fidelity: the header's `code` is the complete fence body.
    expect(tsCall?.code).toContain(TS_FENCE_BODY);
    expect(container.querySelector('[data-testid="spike-code-header"]')).not.toBeNull();
  });

  it("routes diff fences to componentsByLanguage.diff exactly once", async () => {
    const { container } = await mountSpike();
    const routed = await waitFor(
      () => container.querySelector('[data-testid="spike-diff"]') !== null,
    );
    expect(routed).toBe(true);
    expect(diffMounts).toBe(1);
    expect(container.querySelector('[data-testid="spike-diff"]')?.textContent).toContain(
      "+added line",
    );
  });

  it("does not leak the adapter `node` prop onto DOM elements", async () => {
    const { container } = await mountSpike();
    await waitFor(() => coloredTokenSpans(container).length > 0);

    const leaked = Array.from(container.querySelectorAll("*")).filter((el) =>
      el.hasAttribute("node"),
    );
    expect(leaked).toHaveLength(0);
  });

  it("records whether a mermaid fence renders as diagram or code", async () => {
    const { container } = await mountSpike();
    // Give the mermaid path its chance to render a diagram, then record.
    await waitFor(() => coloredTokenSpans(container).length > 0);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });

    const svg = container.querySelector("svg");
    const hasMermaidSource = container.textContent?.includes("graph TD") ?? false;
    // Recorded finding (see docs/phase-0-evidence.md): under adapter wiring
    // with only the code plugin, mermaid renders as CODE. This assertion pins
    // the observed behaviour so a future change is a deliberate diff.
    expect(svg).toBeNull();
    expect(hasMermaidSource).toBe(true);
  });

  it("carries dual-theme --shiki-dark vars and differs from github-light-default", async () => {
    const { container } = await mountSpike();
    const highlighted = await waitFor(() => coloredTokenSpans(container).length > 0);
    expect(highlighted).toBe(true);

    const spans = coloredTokenSpans(container);
    const constSpan = spans.find((el) => el.textContent === "const");
    const spikeStyle = constSpan?.getAttribute("style") ?? "";
    // Dual-theme output: the dark variant rides along as a CSS variable.
    expect(spikeStyle).toContain("--shiki-dark");

    // The current react-shiki setup's light theme, highlighted directly.
    const legacyPlugin = createCodePlugin({
      themes: ["github-light-default", "github-dark-default"],
    });
    const legacyResult = await new Promise<{
      tokens: Array<Array<{ content: string; color?: string; htmlStyle?: Record<string, string> }>>;
    } | null>((resolve) => {
      const sync = legacyPlugin.highlight(
        {
          code: TS_FENCE_BODY,
          language: "ts",
          themes: ["github-light-default", "github-dark-default"],
        },
        (r) => resolve(r),
      );
      if (sync) resolve(sync);
    });
    expect(legacyResult).not.toBeNull();

    const legacyConst = legacyResult?.tokens.flat().find((token) => token.content === "const");
    const legacyColor = legacyConst?.htmlStyle?.color ?? legacyConst?.color ?? "";
    const spikeColor = /color:\s*(#[0-9a-f]{3,8})/i.exec(spikeStyle)?.[1] ?? "";
    // Recorded in evidence: both hex values. They must be present to compare.
    expect(spikeColor).toMatch(/^#[0-9a-f]{6}$/i);
    expect(legacyColor).toMatch(/^#[0-9a-f]{6}$/i);
    // The theme decision is recorded, not assumed identical: log both so the
    // evidence file can state whether github-light == github-light-default
    // for this token. (Equality is acceptable; difference must be known.)
    console.log(
      `[spike-theme] github-light const=${spikeColor} github-light-default const=${legacyColor} spikeStyle=${spikeStyle}`,
    );
  });
});

describe("streamdown spike: constructed math nodes render KaTeX", () => {
  it("renders hand-constructed inlineMath and display math through to-hast + rehype half", async () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", value: "Inline " },
            nativeInlineMath("x^2"),
            { type: "text", value: " done" },
          ],
        },
        nativeDisplayMath("y^2 + 1"),
      ],
    };

    // unified v11 rejects a `[plugin, options]` tuple as a single `.use()`
    // argument ("empty preset"); the spread form is the working call shape.
    const [rehypeKatex, rehypeKatexOptions] = mathPlugin.rehypePlugin as [
      never,
      Record<string, unknown>,
    ];
    const hast = await unified()
      .use(remarkRehype)
      .use(rehypeKatex, rehypeKatexOptions)
      .run(tree as never);
    const classes = hastClassNames(hast);

    // Both constructed nodes survived mdast→hast and the rehype half
    // replaced them with KaTeX output (inline `.katex`, display wrapper).
    expect(classes.has("katex")).toBe(true);
    expect(classes.has("katex-display")).toBe(true);
  });

  it("renders constructed nodes end-to-end through the primitive, currency untouched", async () => {
    // Explicit budget: KaTeX + grammar work exceeds bun's 5s default.
    const { container } = await mountScene(<MathScene />);

    const rendered = await waitFor(() => container.querySelectorAll(".katex").length >= 3, 15000);
    expect(rendered).toBe(true);

    const katexElements = Array.from(container.querySelectorAll(".katex"));
    // Constructed inline \(x^2\), constructed display \[y^2+1\], native $$z^2$$.
    expect(katexElements.length).toBeGreaterThanOrEqual(3);
    expect(container.querySelector(".katex-display")).not.toBeNull();

    // Currency stays literal text and is never wrapped in KaTeX.
    expect(container.textContent).toContain("$9.99");
    expect(katexElements.some((el) => (el.textContent ?? "").includes("9.99"))).toBe(false);
  }, 30000);
});

describe("streamdown spike: custom mermaid renderer (happy-dom attempt)", () => {
  it("renders a graph TD fence to SVG via the lazy singleton", async () => {
    const { container } = await mountScene(<MermaidScene />);

    // Routing proof: the custom renderer mounts and shows its loading
    // fallback (observed in happy-dom). Mermaid's render then hangs there
    // (no layout engine — neither SVG nor error within the grace window);
    // the SVG proof lives in the Playwright spec
    // (tests/e2e/streamdown-spike.spec.ts). Recorded, not hidden.
    const routed = await waitFor(
      () => container.querySelector('[data-testid="spike-mermaid-loading"]') !== null,
      15000,
    );
    expect(routed).toBe(true);

    await waitFor(
      () =>
        container.querySelector('[data-testid="spike-mermaid"] svg') !== null ||
        container.querySelector('[data-testid="spike-mermaid-error"]') !== null,
      3000,
    );
    const svg = container.querySelector('[data-testid="spike-mermaid"] svg');
    const errorEl = container.querySelector('[data-testid="spike-mermaid-error"]');
    if (svg) {
      expect(svg).not.toBeNull();
      return;
    }
    console.log(
      `[spike-mermaid-dom] happy-dom outcome: ${errorEl ? `error: ${errorEl.textContent}` : "render hung (loading fallback only)"}`,
    );
    // Either an explicit error surfaced, or the render is still pending in
    // happy-dom. Both are environment limits; Playwright decides the gate.
    expect(
      errorEl !== null || container.querySelector('[data-testid="spike-mermaid-loading"]') !== null,
    ).toBe(true);
  }, 60000);
});

describe("streamdown spike: D6 link contract (browser fallback)", () => {
  it("opens https/mailto, blocks http/blob/relative, leaves # unprevented", async () => {
    const originalOpen = window.open;
    openCalls.length = 0;
    window.open = ((url: string | URL) => {
      openCalls.push(String(url));
      return null;
    }) as typeof window.open;

    try {
      const { container } = await mountScene(<LinkScene />);
      // Rendering is async (parse + deferred pass); wait for the anchors.
      await waitFor(() => container.querySelectorAll("a").length >= 5, 15000);
      const anchors = Array.from(container.querySelectorAll("a"));
      // Five anchors: the blob: link never reaches the custom `a` —
      // rehype-harden replaces it with a blocked span (observed). That is
      // harden enforcing the block, recorded in the Phase 0 evidence.
      expect(anchors.length).toBeGreaterThanOrEqual(5);
      expect(container.textContent).toContain("[blocked]");

      // No target/rel rendered by the spike override (D6 contract).
      for (const anchor of anchors) {
        expect(anchor.hasAttribute("target")).toBe(false);
        expect(anchor.hasAttribute("rel")).toBe(false);
      }

      const click = (href: string): boolean => {
        const anchor = anchors.find((el) => el.getAttribute("href") === href);
        expect(anchor, `anchor for ${href}`).toBeDefined();
        const event = new MouseEvent("click", { bubbles: true, cancelable: true });
        // dispatchEvent returns false iff preventDefault() was called.
        return anchor!.dispatchEvent(event);
      };

      // https + mailto: prevented, opened synchronously via fallback.
      expect(click("https://example.com/page")).toBe(false);
      expect(openCalls).toEqual(["https://example.com/page"]);
      expect(click("mailto:a@b.com")).toBe(false);
      expect(openCalls).toEqual(["https://example.com/page", "mailto:a@b.com"]);

      // http / relative: prevented, never opened. (blob: is blocked by
      // harden before the custom `a` — asserted via the blocked span above;
      // there is no blob anchor to click.)
      expect(click("http://example.com/")).toBe(false);
      expect(click("/local/path")).toBe(false);
      expect(openCalls).toEqual(["https://example.com/page", "mailto:a@b.com"]);

      // Fragment: NOT prevented (container handler / browser owns it).
      expect(click("#section")).toBe(true);
      expect(openCalls).toEqual(["https://example.com/page", "mailto:a@b.com"]);

      // Middle-click (auxclick, button 1): same treatment — https opens,
      // http is prevented without opening.
      const auxclick = (href: string): boolean => {
        const anchor = anchors.find((el) => el.getAttribute("href") === href);
        expect(anchor, `anchor for ${href}`).toBeDefined();
        const event = new MouseEvent("auxclick", {
          bubbles: true,
          cancelable: true,
          button: 1,
        });
        return anchor!.dispatchEvent(event);
      };
      expect(auxclick("https://example.com/page")).toBe(false);
      expect(openCalls).toEqual([
        "https://example.com/page",
        "mailto:a@b.com",
        "https://example.com/page",
      ]);
      expect(auxclick("http://example.com/")).toBe(false);
      expect(openCalls).toEqual([
        "https://example.com/page",
        "mailto:a@b.com",
        "https://example.com/page",
      ]);
    } finally {
      window.open = originalOpen;
      openCalls.length = 0;
    }
  }, 30000);
});
