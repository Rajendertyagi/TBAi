/**
 * Phase 0 browser spike page (fix round): standalone wiring bundled so
 * Playwright can prove in real Chromium what happy-dom cannot. Kept as a
 * documented exception (see docs/phase-0-evidence.md disposition): it is
 * the only real-browser proof of dark computed token colors and animated
 * computed styles, and no @web-only import path exists for the plugin
 * packages from the tests tree.
 *  - a custom mermaid renderer (lazy `@streamdown/mermaid` singleton) turns
 *    a `graph TD;` fence into an `<svg>`;
 *  - the D6 spike `a` contract (https/mailto open via `window.open`
 *    fallback; http/relative prevented; `#` unprevented; blob harden-blocked).
 *
 * Bundled by the spec's `beforeAll` (`bun build --target=browser`) into
 * `tests/.artifacts/streamdown-spike/` and served via route interception.
 * Not part of the app bundle; `web/src` is untouched.
 */
import { useEffect, useState, type CSSProperties, type FC } from "react";
// Streamdown animated keyframes + [data-sd-animate] rule (bundled by bun
// build into a CSS asset served alongside entry.js).
import "../../../web/node_modules/streamdown/styles.css";
import { createRoot } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution (web workspace deps)
import { StreamdownTextPrimitive } from "../../../web/node_modules/@assistant-ui/react-streamdown/dist/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution (web workspace deps)
import { createCodePlugin } from "../../../web/node_modules/@streamdown/code/dist/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution (web workspace deps)
import { createMathPlugin } from "../../../web/node_modules/@streamdown/math/dist/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution (web workspace deps)
import { defaultRemarkPlugins } from "../../../web/node_modules/streamdown/dist/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution (web workspace deps)
import { visit } from "../../../node_modules/.bun/unist-util-visit@5.2.0/node_modules/unist-util-visit/index.js";

const mathPlugin = createMathPlugin({ singleDollarTextMath: false });
const codePlugin = createCodePlugin({ themes: ["github-light", "github-dark"] });

/**
 * Minimal `.dark` rules equivalent to the plan's Tailwind utilities
 * (`dark:text-[var(--shiki-dark)]!`, `dark:bg-[var(--shiki-dark-bg)]!`).
 * The spike page has no Tailwind build; utility generation itself was
 * proven in Phase 0 §3 (`@source`). Here we prove the computed-style
 * mechanism: inline light `color` overridden under `.dark` by the
 * `--shiki-dark` custom property carried on each token span.
 */
const darkStyle = document.createElement("style");
darkStyle.textContent =
  ".dark .dark\\:text-\\[var\\(--shiki-dark\\)\\]\\!{color:var(--shiki-dark)!important}" +
  ".dark .dark\\:bg-\\[var\\(--shiki-dark-bg\\)\\]\\!{background-color:var(--shiki-dark-bg)!important}";
document.head.append(darkStyle);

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
 * Custom SyntaxHighlighter (same contract as the DOM spike): calls the code
 * plugin's `highlight()` from an effect, renders token spans through the
 * adapter `Pre`/`Code`. Token spans carry the plan's dark utilities so the
 * `--shiki-dark*` vars resolve under `.dark`.
 */
const SpikeHighlighter: FC<{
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
        themes: ["github-light", "github-dark"],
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
                className="dark:text-[var(--shiki-dark)]! dark:bg-[var(--shiki-dark-bg)]!"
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

/** Same minimal rewrite as the DOM spike (double-backslash forms; see there). */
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

let mermaidCounter = 0;

/** Custom mermaid renderer: lazy singleton import, `getMermaid().render`. */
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

/** D6 spike `a` (identical contract to the DOM spike). */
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

function SpikeText() {
  return (
    <StreamdownTextPrimitive
      animated
      plugins={{ code: codePlugin, math: mathPlugin }}
      shikiTheme={["github-light", "github-dark"]}
      remarkPlugins={[...Object.values(defaultRemarkPlugins), spikeMathRewrite]}
      components={{ a: SpikeLink, SyntaxHighlighter: SpikeHighlighter }}
      componentsByLanguage={{ mermaid: { SyntaxHighlighter: SpikeMermaidHighlighter } }}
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

const MESSAGE_TEXT = [
  "```ts",
  "const answer: number = 42;",
  "console.log(answer);",
  "```",
  "",
  "```mermaid",
  "graph TD;",
  "  A-->B;",
  "```",
  "",
  "Inline \\\\(x^2\\\\) here.",
  "",
  "\\\\[y^2 + 1\\\\]",
  "",
  "[secure](https://example.com/page) [mail](mailto:a@b.com) [plain](http://example.com) [blob](blob:https://example.com/123) [rel](/local/path) [frag](#section)",
].join("\n");

function Scene() {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_browser_spike",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text: MESSAGE_TEXT }],
      },
      {
        id: "assistant_streaming_spike",
        role: "assistant",
        status: { type: "running" },
        content: [
          {
            type: "text",
            text: "Streaming words arrive here now.",
            status: { type: "running" },
          },
        ],
      },
    ],
    isRunning: true,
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

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("spike page: #root missing");
createRoot(rootEl).render(<Scene />);
