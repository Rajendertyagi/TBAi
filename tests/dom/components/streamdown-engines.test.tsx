/**
 * Phase 1 fix-round proof for the loader error/retry state machine:
 * a failing engine import lands in `error` (plain fallback retained,
 * plugins object without the engine), the next trigger gets exactly ONE
 * retry, further triggers do not re-attempt, and a successful retry
 * clears the fallback (engine joins the stable plugins object).
 *
 * `@streamdown/code` / `@streamdown/math` are mocked (both specifier and
 * resolved file URL, per repo precedent) BEFORE the loader is imported.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { REPO_ROOT } from "../../helpers/repo-root";

let codeCreateCalls = 0;
let mathCreateCalls = 0;

const fakeCodePlugin = {
  name: "shiki" as const,
  type: "code-highlighter" as const,
  getSupportedLanguages: () => [],
  getThemes: (): ["github-light", "github-dark"] => ["github-light", "github-dark"],
  supportsLanguage: () => true,
  highlight: () => null,
};

const fakeMathPlugin = {
  name: "katex" as const,
  type: "math" as const,
  remarkPlugin: [],
  rehypePlugin: [],
  getStyles: () => "",
};

const codeFactory = () => ({
  createCodePlugin: () => {
    codeCreateCalls += 1;
    if (codeCreateCalls <= 2) throw new Error("code boom");
    return fakeCodePlugin;
  },
});

const mathFactory = () => ({
  createMathPlugin: () => {
    mathCreateCalls += 1;
    if (mathCreateCalls === 1) throw new Error("math boom");
    return fakeMathPlugin;
  },
});

mock.module("@streamdown/code", codeFactory);
mock.module(
  pathToFileURL(path.join(REPO_ROOT, "web/node_modules/@streamdown/code/dist/index.js")).href,
  codeFactory,
);
mock.module("@streamdown/math", mathFactory);
mock.module(
  pathToFileURL(path.join(REPO_ROOT, "web/node_modules/@streamdown/math/dist/index.js")).href,
  mathFactory,
);
mock.module("katex/dist/katex.min.css", () => ({}));

// Imported AFTER the mocks are registered.
const { useStreamdownPlugins } = await import(
  "@web/components/assistant-ui/elements/streamdownPlugins.ts"
);

/** Every plugins object a render produced, for the identity case. */
const seenPlugins: object[] = [];

function Probe({ text }: { text: string }) {
  const plugins = useStreamdownPlugins(text);
  seenPlugins.push(plugins);
  return (
    <div
      data-code={plugins.code ? "ready" : "null"}
      data-plugins={Object.keys(plugins).sort().join(",")}
    />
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

async function waitFor(predicate: () => boolean, budgetMs = 10000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  return predicate();
}

async function mountProbe(text: string): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Probe text={text} />);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

async function rerender(entry: Mounted, text: string): Promise<void> {
  await act(async () => {
    entry.root.render(<Probe text={text} />);
  });
}

describe("loader error/retry state machine", () => {
  it("retries once after failure, then stays in error (fallback retained)", async () => {
    const entry = await mountProbe("```ts\nconst a = 1;\n```");

    // First attempt fails: error state, no code plugin, fallback retained.
    expect(await waitFor(() => codeCreateCalls >= 1)).toBe(true);
    await waitFor(() => entry.container.querySelector("[data-code]") !== null);
    expect(entry.container.querySelector("[data-code]")?.getAttribute("data-code")).toBe("null");
    expect(
      entry.container.querySelector("[data-plugins]")?.getAttribute("data-plugins"),
    ).not.toContain("code");

    // Prefix append: the overlap window rescans the tail, so the errored
    // engine gets its ONE retry on the next delta - which also fails.
    await rerender(entry, "```ts\nconst a = 1;\n```\nmore prose");
    expect(await waitFor(() => codeCreateCalls >= 2)).toBe(true);
    expect(entry.container.querySelector("[data-code]")?.getAttribute("data-code")).toBe("null");

    // Third trigger (new text): retry budget exhausted — no further attempt.
    await rerender(entry, "third ```ts\nconst c = 3;\n```");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    expect(codeCreateCalls).toBe(2);
    expect(entry.container.querySelector("[data-code]")?.getAttribute("data-code")).toBe("null");
  }, 30000);

  it("clears the fallback when the retry succeeds (math)", async () => {
    const entry = await mountProbe("value $$x^2$$ here");

    expect(await waitFor(() => mathCreateCalls >= 1)).toBe(true);
    expect(
      entry.container.querySelector("[data-plugins]")?.getAttribute("data-plugins"),
    ).not.toContain("math");

    await rerender(entry, "other $$y^2$$ text");
    const ready = await waitFor(() =>
      (
        entry.container.querySelector("[data-plugins]")?.getAttribute("data-plugins") ?? ""
      ).includes("math"),
    );
    expect(ready).toBe(true);
    expect(mathCreateCalls).toBe(2);
  }, 30000);

  it("hands a settled engine to a new message without a new load", async () => {
    // Math is ready from the previous case; a new message needing it renders
    // the plugin on its first render, with no trigger scan and no factory call.
    const entry = await mountProbe("$$z^2$$");
    expect(entry.container.querySelector("[data-plugins]")?.getAttribute("data-plugins")).toContain(
      "math",
    );
    expect(mathCreateCalls).toBe(2);
  }, 30000);

  it("keeps the plugins object identity across a re-render that changes no engine", async () => {
    const entry = await mountProbe("```ts\nconst a = 1;\n```");
    // Let both engines reach their final state for this file (code errored out
    // of retries, math ready) before sampling identity.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    const before = seenPlugins.at(-1);
    expect(before).toBeDefined();
    await rerender(entry, "```ts\nconst a = 1;\n```");
    expect(seenPlugins.at(-1)).toBe(before);
  }, 30000);
});
