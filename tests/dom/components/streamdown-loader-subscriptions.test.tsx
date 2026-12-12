/**
 * Loader subscription isolation and settled-engine behavior.
 *
 * A message must re-render only for an engine IT asked for, and once an engine
 * is settled (ready, or out of retries) no further trigger scan may start a
 * load. Engine state is module-wide by design, so the cases run in order and
 * share it: the first case leaves `code` in its error state with one retry
 * left, the second spends it.
 *
 * `@streamdown/code` is mocked to always fail: the observable event is the
 * error bump, which is exactly the notification an unrelated message must not
 * receive.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

let codeCreateCalls = 0;

mock.module("@streamdown/code", () => ({
  createCodePlugin: () => {
    codeCreateCalls += 1;
    throw new Error("code boom");
  },
}));
mock.module("katex/dist/katex.min.css", () => ({}));

const { useStreamdownPlugins } = await import(
  "@web/components/assistant-ui/elements/streamdownPlugins.ts"
);

/** Render count per probe id. */
const renderCounts = new Map<string, number>();

function Probe({ id, text }: { id: string; text: string }) {
  useStreamdownPlugins(text);
  renderCounts.set(id, (renderCounts.get(id) ?? 0) + 1);
  return <div data-testid={id} />;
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

async function mountProbe(id: string, text: string): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Probe id={id} text={text} />);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

async function rerenderProbe(entry: Mounted, id: string, text: string): Promise<void> {
  await act(async () => {
    entry.root.render(<Probe id={id} text={text} />);
  });
}

describe("loader subscriptions", () => {
  it("notifies only the message that needed the engine (snapshot token)", async () => {
    const quiet = await mountProbe("quiet", "just some words");
    const quietRenders = renderCounts.get("quiet") ?? 0;

    await mountProbe("active", "```ts\nconst a = 1;\n```");
    // The error bump is delivered to the message that asked for code...
    expect(await waitFor(() => (renderCounts.get("active") ?? 0) >= 2)).toBe(true);
    // ...and is invisible to one that did not.
    expect(renderCounts.get("quiet")).toBe(quietRenders);
    void quiet;
  }, 30000);

  it("does not start another load after the engine is settled", async () => {
    const active = await mountProbe("settled", "```ts\nconst b = 2;\n```");
    // This mount spends the one retry: the engine is now permanently errored.
    expect(await waitFor(() => codeCreateCalls >= 2)).toBe(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const calls = codeCreateCalls;
    await rerenderProbe(active, "settled", "```ts\nconst c = 3;\n```\nnew fence text");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(codeCreateCalls).toBe(calls);
  }, 30000);
});
