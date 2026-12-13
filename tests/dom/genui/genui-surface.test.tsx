/**
 * The GenUI surface through the real MarkdownText: a `spec` fence renders
 * generated UI, `json` is never claimed, the Raw/Raw toggle works, and a spec
 * fence inside a reasoning panel renders plain code.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { Component, StrictMode, type ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { GenUIReasoningContext } from "@web/features/genui/context.ts";
import {
  __genUIStateKeysForTests,
  __resetGenUIStateForTests,
} from "@web/features/genui/GenUIFence.tsx";
import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";

function TextPart() {
  return <MarkdownText />;
}

function ReasoningTextPart() {
  return (
    <GenUIReasoningContext.Provider value={true}>
      <MarkdownText />
    </GenUIReasoningContext.Provider>
  );
}

function Message({ reasoning = false }: { reasoning?: boolean }) {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: reasoning ? ReasoningTextPart : TextPart }} />
    </MessagePrimitive.Root>
  );
}

function Scene({
  text,
  reasoning = false,
  running = false,
}: {
  text: string;
  reasoning?: boolean;
  running?: boolean;
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_genui",
        role: "assistant",
        status: running ? { type: "running" } : { type: "complete", reason: "stop" },
        content: [
          { type: "text", text, status: running ? { type: "running" } : { type: "complete" } },
        ],
      },
    ],
    isRunning: running,
    convertMessage: (message) => message,
    onNew: async () => {},
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Messages
          components={{ Message: () => <Message reasoning={reasoning} /> }}
        />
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
  // The per-block LRU is process-wide and the test message id repeats.
  __resetGenUIStateForTests();
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

async function waitFor(predicate: () => boolean, budgetMs = 60000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  return predicate();
}

async function mount(node: React.ReactNode): Promise<Mounted> {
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

const SPEC_LINES = [
  '{"op":"add","path":"/root","value":"main"}',
  '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"Generated"},"children":["text"]}}',
  '{"op":"add","path":"/elements/text","value":{"type":"Text","props":{"text":"Body from the spec"},"children":[]}}',
];

const SPEC_TEXT = ["```spec", ...SPEC_LINES, "```"].join("\n");

describe("GenUI fence through MarkdownText", () => {
  it("renders a spec fence as generated UI", async () => {
    const entry = await mount(<Scene text={SPEC_TEXT} />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-surface]") !== null),
    ).toBe(true);
    expect(
      await waitFor(() => (entry.container.textContent ?? "").includes("Body from the spec")),
    ).toBe(true);
    expect(entry.container.textContent).toContain("Generated");
  }, 180000);

  it("never claims an ordinary json fence", async () => {
    const entry = await mount(<Scene text={'```json\n{"a":1}\n```'} />);
    expect(
      await waitFor(() => entry.container.querySelector('[data-streamdown="code-block"]') !== null),
    ).toBe(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(entry.container.querySelector("[data-genui-surface]")).toBeNull();
  }, 180000);

  it("switches to the Raw view from the toolbar", async () => {
    const entry = await mount(<Scene text={SPEC_TEXT} />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-surface]") !== null),
    ).toBe(true);
    const rawButton = [...entry.container.querySelectorAll("button")].find(
      (button) => button.textContent === "Raw",
    );
    expect(rawButton).toBeDefined();
    await act(async () => {
      rawButton?.click();
    });
    expect(entry.container.querySelector("[data-genui-raw]")).not.toBeNull();
    expect(entry.container.textContent).toContain("/elements/main");
  }, 180000);

  it("renders known components and the fallback for unknown ones", async () => {
    const text = [
      "```spec",
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"Mixed"},"children":["metric"]}}',
      '{"op":"add","path":"/elements/metric","value":{"type":"Metric","props":{"label":"CPU"},"children":[]}}',
      "```",
    ].join("\n");
    const entry = await mount(<Scene text={text} />);
    // The known Card renders, the unknown Metric gets the readable fallback,
    // and the block is NOT dropped to Raw.
    expect(
      await waitFor(() => entry.container.querySelector('[data-genui-fallback="Metric"]') !== null),
    ).toBe(true);
    expect(entry.container.textContent).toContain("Mixed");
    expect(entry.container.textContent).toContain("CPU");
    expect(entry.container.querySelector("[data-genui-raw]")).toBeNull();
  }, 180000);

  it("renders a spec fence as plain code inside a reasoning panel", async () => {
    const entry = await mount(<Scene text={SPEC_TEXT} reasoning />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-reasoning-code]") !== null),
    ).toBe(true);
    expect(entry.container.querySelector("[data-genui-surface]")).toBeNull();
    // The reasoning check runs before the lazy import: no loading state.
    expect(entry.container.querySelector('[data-testid="genui-loading"]')).toBeNull();
  }, 180000);

  it("keeps the last good spec when a later patch is invalid", async () => {
    const text = [
      "```spec",
      ...SPEC_LINES,
      '{"op":"test","path":"/root","value":"not-main"}',
      "```",
    ].join("\n");
    const entry = await mount(<Scene text={text} />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-surface]") !== null),
    ).toBe(true);
    // The last good tree still renders; the failure did not blank or raw it.
    expect(await waitFor(() => (entry.container.textContent ?? "").includes("Generated"))).toBe(
      true,
    );
    expect(entry.container.querySelector("[data-genui-raw]")).toBeNull();
  }, 180000);

  it("degrades an oversized spec to the raw view", async () => {
    const huge = `{"op":"add","path":"/pad","value":"${"x".repeat(130_000)}"}`;
    const entry = await mount(<Scene text={`\`\`\`spec\n${huge}\n\`\`\``} />);
    expect(await waitFor(() => entry.container.querySelector("[data-genui-raw]") !== null)).toBe(
      true,
    );
    expect(entry.container.textContent).toContain("Copy Spec");
  }, 180000);

  it("falls back to raw code when the same fence appears twice", async () => {
    const entry = await mount(<Scene text={`${SPEC_TEXT}\n\n${SPEC_TEXT}`} />);
    expect(
      await waitFor(() => entry.container.querySelectorAll("[data-genui-raw]").length === 2),
    ).toBe(true);
    // Ambiguous identity never shares interactive state.
    expect(entry.container.querySelectorAll("[data-genui-surface]").length).toBe(0);
  }, 180000);

  it("surfaces settle warnings in the Raw view without blocking the UI", async () => {
    const lines = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"Gen"},"children":["ghost"]}}',
    ];
    const open = `\`\`\`spec\n${lines.join("\n")}`;
    const entry = await mount(<Scene text={open} running />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-surface]") !== null),
    ).toBe(true);
    // The fence closes and the message settles: the settle pass runs.
    await rerender(entry, <Scene text={`${open}\n\`\`\``} />);
    const rawButton = [...entry.container.querySelectorAll("button")].find(
      (button) => button.textContent === "Raw",
    );
    await act(async () => {
      rawButton?.click();
    });
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-settle-warnings]") !== null),
    ).toBe(true);
  }, 180000);

  it("clears settle warnings when a new source arrives", async () => {
    const body = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"Gen"},"children":["ghost"]}}',
    ].join("\n");
    const closed = `\`\`\`spec\n${body}\n\`\`\``;
    // The same fence grows again (reconnect/replay): incomplete, new source.
    const reopened = `\`\`\`spec\n${body}\n{"op":"add","path":"/elements/late","value":{"type":"Text"}`;
    const entry = await mount(<Scene text={closed} />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-surface]") !== null),
    ).toBe(true);
    const rawButton = [...entry.container.querySelectorAll("button")].find(
      (button) => button.textContent === "Raw",
    );
    await act(async () => {
      rawButton?.click();
    });
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-settle-warnings]") !== null),
    ).toBe(true);

    await rerender(entry, <Scene text={reopened} running />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-settle-warnings]") === null),
    ).toBe(true);
  }, 180000);

  it("keeps state-bound input interactivity", async () => {
    const text = [
      "```spec",
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Stack","props":{},"children":["field","echo"]}}',
      '{"op":"add","path":"/elements/field","value":{"type":"Input","props":{"label":"Name","name":"genui-name","value":{"$bindState":"/name"}},"children":[]}}',
      '{"op":"add","path":"/elements/echo","value":{"type":"Text","props":{"text":{"$state":"/name"}},"children":[]}}',
      "```",
    ].join("\n");
    const entry = await mount(<Scene text={text} />);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    const input = entry.container.querySelector<HTMLInputElement>("input")!;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, "Grace");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(await waitFor(() => (entry.container.textContent ?? "").includes("Grace"))).toBe(true);
  }, 180000);

  const STATEFUL_SPEC = [
    "```spec",
    '{"op":"add","path":"/root","value":"main"}',
    '{"op":"add","path":"/elements/main","value":{"type":"Stack","props":{},"children":["field"]}}',
    '{"op":"add","path":"/elements/field","value":{"type":"Input","props":{"label":"Name","name":"genui-name","value":{"$bindState":"/name"}},"children":[]}}',
    '{"op":"add","path":"/state","value":{"name":"Ada"}}',
    "```",
  ].join("\n");

  async function editName(container: HTMLElement, value: string): Promise<void> {
    const input = container.querySelector<HTMLInputElement>('input[name="genui-name"]')!;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("Reset State returns the spec's declared default", async () => {
    const entry = await mount(<Scene text={STATEFUL_SPEC} />);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    expect(
      await waitFor(
        () => entry.container.querySelector<HTMLInputElement>("input")?.value === "Ada",
      ),
    ).toBe(true);
    await editName(entry.container, "Grace");
    expect(entry.container.querySelector<HTMLInputElement>("input")?.value).toBe("Grace");

    const reset = [...entry.container.querySelectorAll("button")].find(
      (button) => button.textContent === "Reset State",
    );
    await act(async () => {
      reset?.click();
    });
    expect(
      await waitFor(
        () => entry.container.querySelector<HTMLInputElement>("input")?.value === "Ada",
      ),
    ).toBe(true);
  }, 180000);

  it("Copy Spec writes the raw source to the clipboard", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writes: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => void writes.push(value) },
    });
    try {
      const entry = await mount(<Scene text={SPEC_TEXT} />);
      expect(
        await waitFor(() => entry.container.querySelector("[data-genui-surface]") !== null),
      ).toBe(true);
      const copy = [...entry.container.querySelectorAll("button")].find(
        (button) => button.textContent === "Copy Spec",
      );
      await act(async () => {
        copy?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(writes).toHaveLength(1);
      expect(writes[0]).toContain("/elements/main");
    } finally {
      // Restore the stub so later cases see the real environment.
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  }, 180000);

  it("shows a visible failure when the clipboard is missing or rejects", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    try {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error("denied");
          },
        },
      });
      const rejected = await mount(<Scene text={SPEC_TEXT} />);
      expect(
        await waitFor(() => rejected.container.querySelector("[data-genui-surface]") !== null),
      ).toBe(true);
      const copy = [...rejected.container.querySelectorAll("button")].find(
        (button) => button.textContent === "Copy Spec",
      );
      await act(async () => {
        copy?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(rejected.container.textContent).toContain("Copy failed");

      // No clipboard at all: the optional chain short-circuits, so a .catch
      // alone would never run - the failure must still be visible.
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
      const missing = await mount(<Scene text={SPEC_TEXT} />);
      expect(
        await waitFor(() => missing.container.querySelector("[data-genui-surface]") !== null),
      ).toBe(true);
      const copyMissing = [...missing.container.querySelectorAll("button")].find(
        (button) => button.textContent === "Copy Spec",
      );
      await act(async () => {
        copyMissing?.click();
      });
      expect(missing.container.textContent).toContain("Copy failed");
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  }, 180000);

  it("surfaces parser diagnostics in the Raw view", async () => {
    const text = [
      "```spec",
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"Diag","titel":"typo"},"children":[]}}',
      '{"op":"add","path":"/elements/orphan","value":{"type":"Text","props":{"text":"orphan"},"children":[]}}',
      "not json at all",
      "```",
    ].join("\n");
    const entry = await mount(<Scene text={text} />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-surface]") !== null),
    ).toBe(true);
    const rawButton = [...entry.container.querySelectorAll("button")].find(
      (button) => button.textContent === "Raw",
    );
    await act(async () => {
      rawButton?.click();
    });
    expect(
      await waitFor(
        () => entry.container.querySelector("[data-genui-parser-diagnostics]") !== null,
      ),
    ).toBe(true);
    const diagnostics = entry.container.querySelector("[data-genui-parser-diagnostics]");
    expect(diagnostics?.textContent).toContain("titel");
    expect(diagnostics?.textContent).toContain("unused elements");
    expect(diagnostics?.textContent).toContain("orphan");
    expect(diagnostics?.textContent).toContain("dropped");
  }, 180000);

  it("shows no parser diagnostics for a clean spec", async () => {
    const entry = await mount(<Scene text={SPEC_TEXT} />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-surface]") !== null),
    ).toBe(true);
    const rawButton = [...entry.container.querySelectorAll("button")].find(
      (button) => button.textContent === "Raw",
    );
    await act(async () => {
      rawButton?.click();
    });
    expect(entry.container.querySelector("[data-genui-parser-diagnostics]")).toBeNull();
  }, 180000);

  it("caps repeated items with a visible note", async () => {
    const items = Array.from({ length: 500 }, (_, index) => ({
      id: `r${index}`,
      name: `row-${index}`,
    }));
    const lines = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Stack","props":{},"children":["rows"]}}',
      '{"op":"add","path":"/elements/rows","value":{"type":"Stack","props":{},"children":["row"],"repeat":{"statePath":"/items","key":"id"}}}',
      '{"op":"add","path":"/elements/row","value":{"type":"Text","props":{"text":{"$bindItem":"name"}},"children":[]}}',
      `{"op":"add","path":"/state","value":${JSON.stringify({ items })}}`,
    ];
    const started = Date.now();
    const entry = await mount(<Scene text={["```spec", ...lines, "```"].join("\n")} />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-repeat-note]") !== null),
    ).toBe(true);
    expect(entry.container.textContent).toContain("showing first 50 of 500");
    // The capped tail never mounts.
    expect(entry.container.textContent).not.toContain("row-499");
    // Bounded, not a hang: the whole mount stays in the seconds range.
    expect(Date.now() - started).toBeLessThan(60_000);
  }, 180000);

  it("keeps input state across a UI -> Raw -> UI round trip", async () => {
    const entry = await mount(<Scene text={STATEFUL_SPEC} />);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    await editName(entry.container, "Grace");

    const clickToolbar = async (label: string) => {
      const button = [...entry.container.querySelectorAll("button")].find(
        (candidate) => candidate.textContent === label,
      );
      await act(async () => {
        button?.click();
      });
    };
    await clickToolbar("Raw");
    expect(entry.container.querySelector("[data-genui-raw]")).not.toBeNull();
    await clickToolbar("UI");
    expect(entry.container.querySelector<HTMLInputElement>("input")?.value).toBe("Grace");
  }, 180000);
});

async function rerender(entry: Mounted, node: React.ReactNode): Promise<void> {
  await act(async () => {
    entry.root.render(node);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

describe("render purity", () => {
  it("mutates the LRU only after commit, once, under StrictMode", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <StrictMode>
          <Scene text={SPEC_TEXT} />
        </StrictMode>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    // StrictMode double-renders and double-mounts; the cache still holds
    // exactly one entry for the block (render itself never inserts).
    expect(__genUIStateKeysForTests()).toHaveLength(1);
    act(() => root.unmount());
    container.remove();
  }, 180000);

  it("leaves the LRU unchanged when a render is discarded", async () => {
    // Warm the lazy GenUI module first: the discarded render below must reach
    // the fence synchronously, or the test proves nothing about its render.
    const warm = await mount(<Scene text={SPEC_TEXT} />);
    expect(await waitFor(() => __genUIStateKeysForTests().length === 1)).toBe(true);
    act(() => warm.root.unmount());
    warm.container.remove();
    mounted.splice(mounted.indexOf(warm), 1);
    __resetGenUIStateForTests();
    expect(__genUIStateKeysForTests()).toHaveLength(0);

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    // The sibling throws after the fence rendered: React discards the whole
    // pass, so the cache must stay empty (a render-time insert would leave a
    // key behind that no committed block owns).
    await act(async () => {
      root.render(
        <RenderBoundary>
          <Scene text={SPEC_TEXT} />
          <Throwing shouldThrow={true} />
        </RenderBoundary>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(__genUIStateKeysForTests()).toHaveLength(0);

    // A committed render is what creates the entry.
    await act(async () => {
      root.render(<Scene text={SPEC_TEXT} />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(__genUIStateKeysForTests()).toHaveLength(1);
    act(() => root.unmount());
    container.remove();
  }, 180000);
});

/** Catches a thrown sibling, discarding the whole subtree's render. */
class RenderBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render(): ReactNode {
    return this.state.failed ? <div data-testid="boundary-fallback" /> : this.props.children;
  }
}

function Throwing({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error("sibling render failed");
  return null;
}
