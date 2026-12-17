/**
 * The submit confinement is VISIBLE: a spec that binds submitResponse to a
 * watcher keeps it stripped AND says so in the normal UI view (not only Raw).
 * The plan's contract: "The fence refuses with an inline error rather than
 * silently ignoring it."
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { __resetGenUIStateForTests } from "@web/features/genui/GenUIFence.tsx";
import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";

let appended = 0;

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
        id: "assistant_confinement",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text }],
      },
    ],
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async () => {
      appended += 1;
    },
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
  __resetGenUIStateForTests();
  appended = 0;
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

async function waitFor(predicate: () => boolean, budgetMs = 30000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  return predicate();
}

function element(type: string, props: Record<string, unknown> = {}, children: string[] = []) {
  return { type, props, children };
}

function fence(elements: Record<string, unknown>): string {
  const lines = ['{"op":"add","path":"/root","value":"main"}'];
  for (const [key, value] of Object.entries(elements)) {
    lines.push(`{"op":"add","path":"/elements/${key}","value":${JSON.stringify(value)}}`);
  }
  return ["```spec", ...lines, "```"].join("\n");
}

/** The watcher fires on every /name change - if it survived confinement. */
const WATCH_SUBMIT_SPEC = fence({
  main: {
    ...element("Stack", {}, ["name"]),
    watch: {
      "/name": {
        action: "submitResponse",
        params: { fields: { Name: { $state: "/name" } } },
      },
    },
  },
  name: element("Input", { value: { $bindState: "/name" }, label: "Name", name: "notice-name" }),
});

async function mountText(text: string): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene text={text} />);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

async function typeName(container: HTMLElement, value: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>("input[name='notice-name']")!;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("GenUI submit confinement notice", () => {
  it("refuses a watcher-bound submit in the UI view, visibly, and appends nothing", async () => {
    const entry = await mountText(WATCH_SUBMIT_SPEC);
    expect(
      await waitFor(() => entry.container.querySelector("input[name='notice-name']") !== null),
    ).toBe(true);

    // The notice belongs to the NORMAL view: no Raw switch involved.
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-submit-notice]") !== null),
    ).toBe(true);
    expect(entry.container.querySelector("[data-genui-raw]")).toBeNull();
    const notice = entry.container.querySelector("[data-genui-submit-notice]");
    expect(notice?.textContent).toContain("submitResponse");
    expect(notice?.textContent).toContain("watch");

    // Typing changes the watched path: a surviving binding would submit now.
    await typeName(entry.container, "Grace");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(appended).toBe(0);
  }, 180000);
});
