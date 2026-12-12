/**
 * Phase 1 DOM proof for the production `SyntaxHighlighter`
 * (`web/src/components/assistant-ui/elements/streamdownSyntaxHighlighter.tsx`)
 * through the real `MarkdownText` surface:
 *  - token spans render with inline styles + `--shiki-dark` vars and the
 *    plan's dark utility classes;
 *  - an oversized fence is bounded BEFORE highlighting (truncation marker,
 *    rendered code within budget) while the header copy path is untouched;
 *  - a plugin that never calls back falls back to plain text after
 *    `HIGHLIGHT_TIMEOUT_MS` (injected short timeout via the test seam).
 *
 * Imports are `@web/*` app code only — no `web/node_modules` paths (the
 * Phase 0 bare-import workaround is gone for permanent tests).
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act, type FC, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";
import { SyntaxHighlighterWithPlugin } from "@web/components/assistant-ui/elements/streamdownSyntaxHighlighter.tsx";
import { toolsConfig } from "@web/config/tools";

/** Fake-plugin types derived from the production seam — no casts. */
type FakePlugin = NonNullable<
  React.ComponentProps<typeof SyntaxHighlighterWithPlugin>["pluginOverride"]
>;
type HighlightCallback = NonNullable<Parameters<FakePlugin["highlight"]>[1]>;
type HighlightResultForTest = Parameters<HighlightCallback>[0];

function TextPart() {
  return <MarkdownText />;
}

function Message() {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: TextPart }} />
    </MessagePrimitive.Root>
  );
}

function Scene({ text }: { text: string }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_hl_spike",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text }],
      },
    ],
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async () => {},
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Messages components={{ Message }} />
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
});

async function waitFor(predicate: () => boolean, budgetMs = 15000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }
  return predicate();
}

async function mount(node: ReactNode): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

const TS_MESSAGE = "```ts\nconst answer: number = 42;\nconsole.log(answer);\n```";

describe("production SyntaxHighlighter through MarkdownText", () => {
  it("renders token spans with dark utilities and --shiki-dark vars", async () => {
    const { container } = await mount(<Scene text={TS_MESSAGE} />);

    const highlighted = await waitFor(
      () =>
        Array.from(container.querySelectorAll<HTMLElement>("span[style]")).some(
          (el) => el.textContent === "const",
        ),
      20000,
    );
    expect(highlighted).toBe(true);

    const constSpan = Array.from(container.querySelectorAll<HTMLElement>("span[style]")).find(
      (el) => el.textContent === "const",
    );
    expect(constSpan).toBeDefined();
    // Dual-theme output rides along as CSS variables (dark mode source).
    expect(constSpan?.getAttribute("style") ?? "").toContain("--shiki-dark");
    // The plan's dark utilities are on the token span (Tailwind generates
    // them from @source; generation proven by the build CSS grep).
    expect(constSpan?.className).toContain("dark:text-[var(--shiki-dark)]!");
    expect(constSpan?.className).toContain("dark:bg-[var(--shiki-dark-bg)]!");
    // Wrapper + state contract.
    expect(container.querySelector(".aui-code-block")).not.toBeNull();
    expect(container.querySelector('[data-highlight-state="ready"]')).not.toBeNull();
  }, 30000);

  it("bounds an oversized fence before highlighting (marker + budget)", async () => {
    const hugeLine = "x".repeat(toolsConfig.limits.codeBlockMaxChars + 4096);
    const { container } = await mount(<Scene text={`\`\`\`text\n${hugeLine}\n\`\`\``} />);

    const marked = await waitFor(
      () => container.querySelector(".aui-code-truncated") !== null,
      20000,
    );
    expect(marked).toBe(true);

    const codeEl = container.querySelector(".aui-code-block code");
    expect(codeEl).not.toBeNull();
    expect((codeEl?.textContent ?? "").length).toBeLessThanOrEqual(
      toolsConfig.limits.codeBlockMaxChars,
    );
  }, 30000);
});

describe("SyntaxHighlighter streaming prefix retention (M1)", () => {
  const PlainPre: FC<Record<string, unknown>> = (props) => <pre {...props} />;
  const PlainCode: FC<Record<string, unknown>> = (props) => <code {...props} />;

  it("keeps coloured token spans across deltas (never regresses to plain text)", async () => {
    const callbacks: HighlightCallback[] = [];
    const capturingPlugin = {
      name: "shiki" as const,
      type: "code-highlighter" as const,
      getSupportedLanguages: () => [],
      getThemes: (): ["github-light", "github-dark"] => ["github-light", "github-dark"],
      supportsLanguage: () => true,
      highlight: (_options: unknown, callback?: HighlightCallback) => {
        if (callback) callbacks.push(callback);
        return null;
      },
    };
    const resultFor = (word: string): HighlightResultForTest => ({
      tokens: [[{ content: word, color: "#111111", offset: 0 }]],
      fg: "#111111",
      bg: "#ffffff",
    });
    const render = (code: string) => (
      <SyntaxHighlighterWithPlugin
        code={code}
        language="ts"
        components={{ Pre: PlainPre, Code: PlainCode }}
        pluginOverride={capturingPlugin}
        highlightTimeoutMs={60000}
      />
    );

    const { root, container } = await mount(render("const a = 1;"));
    await act(async () => {
      callbacks[0](resultFor("const"));
    });
    expect(
      await waitFor(
        () => container.querySelector('[data-highlight-state="ready"]') !== null,
        10000,
      ),
    ).toBe(true);
    expect(container.querySelector("code span[style]")).not.toBeNull();

    // Delta: code grows by prefix extension; new highlight still pending.
    await act(async () => {
      root.render(render("const a = 1;\nconst b = 2;"));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    // Previous coloured result stays on screen — no plain-text frame.
    expect(container.querySelector("code span[style]")).not.toBeNull();
    expect(container.querySelector('[data-highlight-state="ready"]')).not.toBeNull();

    // New result lands and replaces it.
    await act(async () => {
      callbacks[callbacks.length - 1](resultFor("const"));
    });
    expect(
      await waitFor(
        () => container.querySelector('[data-highlight-state="ready"]') !== null,
        10000,
      ),
    ).toBe(true);
    expect(container.querySelector("code span[style]")?.textContent).toBe("const");
  }, 30000);

  it("timeout wins over prefix retention: current code shows plainly, not frozen ready", async () => {
    const callbacks: HighlightCallback[] = [];
    const capturingPlugin = {
      name: "shiki" as const,
      type: "code-highlighter" as const,
      getSupportedLanguages: () => [],
      getThemes: (): ["github-light", "github-dark"] => ["github-light", "github-dark"],
      supportsLanguage: () => true,
      highlight: (_options: unknown, callback?: HighlightCallback) => {
        if (callback) callbacks.push(callback);
        return null;
      },
    };
    const resultFor = (word: string): HighlightResultForTest => ({
      tokens: [[{ content: word, color: "#111111", offset: 0 }]],
      fg: "#111111",
      bg: "#ffffff",
    });
    const render = (code: string) => (
      <SyntaxHighlighterWithPlugin
        code={code}
        language="ts"
        components={{ Pre: PlainPre, Code: PlainCode }}
        pluginOverride={capturingPlugin}
        highlightTimeoutMs={60}
      />
    );

    const { root, container } = await mount(render("const a = 1;"));
    await act(async () => {
      callbacks[0](resultFor("const"));
    });
    expect(
      await waitFor(
        () => container.querySelector('[data-highlight-state="ready"]') !== null,
        10000,
      ),
    ).toBe(true);

    // Delta extends the fence; the new highlight never lands (plugin
    // swallows the failure) — timeout must win over prefix retention.
    await act(async () => {
      root.render(render("const a = 1;\nconst b = 2;"));
    });
    expect(
      await waitFor(
        () => container.querySelector('[data-highlight-state="timeout"]') !== null,
        10000,
      ),
    ).toBe(true);
    // Current code visible plainly (not frozen on the older shorter code).
    expect(container.querySelector("code")?.textContent).toContain("const b = 2;");
    expect(container.querySelector('[data-highlight-state="ready"]')).toBeNull();

    // Late callback still upgrades after timeout.
    await act(async () => {
      callbacks[callbacks.length - 1](resultFor("const"));
    });
    expect(
      await waitFor(
        () => container.querySelector('[data-highlight-state="ready"]') !== null,
        10000,
      ),
    ).toBe(true);
  }, 30000);
});

describe("SyntaxHighlighter timeout fallback", () => {
  const PlainPre: FC<Record<string, unknown>> = (props) => <pre {...props} />;
  const PlainCode: FC<Record<string, unknown>> = (props) => <code {...props} />;

  it("falls back to plain text when the plugin never calls back", async () => {
    const neverPlugin = {
      name: "shiki" as const,
      type: "code-highlighter" as const,
      getSupportedLanguages: () => [],
      getThemes: (): ["github-light", "github-dark"] => ["github-light", "github-dark"],
      supportsLanguage: () => false,
      highlight: () => null,
    };

    const { container } = await mount(
      <SyntaxHighlighterWithPlugin
        code="const x = 1;"
        language="ts"
        components={{ Pre: PlainPre, Code: PlainCode }}
        pluginOverride={neverPlugin}
        highlightTimeoutMs={60}
      />,
    );

    const timedOut = await waitFor(
      () => container.querySelector('[data-highlight-state="timeout"]') !== null,
      10000,
    );
    expect(timedOut).toBe(true);
    // Plain fallback still shows the code through Pre/Code.
    expect(container.querySelector("code")?.textContent).toContain("const x = 1;");
  }, 30000);

  it("accepts a late callback as an upgrade; ignores stale callbacks", async () => {
    const callbacks: HighlightCallback[] = [];
    const capturingPlugin = {
      name: "shiki" as const,
      type: "code-highlighter" as const,
      getSupportedLanguages: () => [],
      getThemes: (): ["github-light", "github-dark"] => ["github-light", "github-dark"],
      supportsLanguage: () => true,
      highlight: (_options: unknown, callback?: HighlightCallback) => {
        if (callback) callbacks.push(callback);
        return null;
      },
    };
    const resultFor = (word: string): HighlightResultForTest => ({
      tokens: [[{ content: word, color: "#111111", offset: 0 }]],
      fg: "#111111",
      bg: "#ffffff",
    });

    const { root, container } = await mount(
      <SyntaxHighlighterWithPlugin
        code="const a = 1;"
        language="ts"
        components={{ Pre: PlainPre, Code: PlainCode }}
        pluginOverride={capturingPlugin}
        highlightTimeoutMs={60}
      />,
    );

    // Timeout fires first (plain fallback), then the late callback lands
    // and is accepted as an upgrade.
    expect(
      await waitFor(
        () => container.querySelector('[data-highlight-state="timeout"]') !== null,
        10000,
      ),
    ).toBe(true);
    expect(callbacks.length).toBeGreaterThanOrEqual(1);
    await act(async () => {
      callbacks[0](resultFor("const"));
    });
    expect(
      await waitFor(
        () => container.querySelector('[data-highlight-state="ready"]') !== null,
        10000,
      ),
    ).toBe(true);

    // New code: a fresh highlight starts. The STALE callback (for the old
    // code) must be ignored — still pending/plain for the new code.
    await act(async () => {
      root.render(
        <SyntaxHighlighterWithPlugin
          code="const b = 2;"
          language="ts"
          components={{ Pre: PlainPre, Code: PlainCode }}
          pluginOverride={capturingPlugin}
          highlightTimeoutMs={60000}
        />,
      );
    });
    await waitFor(() => callbacks.length >= 2, 10000);
    await act(async () => {
      callbacks[0](resultFor("STALE"));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(container.querySelector('[data-highlight-state="ready"]')).toBeNull();
    expect(container.textContent).not.toContain("STALE");

    // The current callback lands normally.
    await act(async () => {
      callbacks[callbacks.length - 1](resultFor("const"));
    });
    expect(
      await waitFor(
        () => container.querySelector('[data-highlight-state="ready"]') !== null,
        10000,
      ),
    ).toBe(true);
    expect(container.textContent).toContain("const");
  }, 30000);
});
