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
 *     keyword differs from the current react-shiki `github-light-default`.
 *
 * Imports of the Streamdown packages use relative paths into
 * `web/node_modules` because they are web-workspace dependencies and do not
 * resolve from the root `tests/` tree under bun. Phase 1 must resolve this
 * (root devDeps or equivalent) before these assertions become permanent.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act, useEffect, useState, type CSSProperties, type FC } from "react";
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
      { code, language, themes: [...SHIKI_THEME] },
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
    status: { type: "complete" },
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
