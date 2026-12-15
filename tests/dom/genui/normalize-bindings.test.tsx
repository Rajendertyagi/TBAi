/**
 * A binding misplaced under `props.on` (or as a sibling-text binding) is
 * folded into `element.on` by the parser, so the rendered Button still
 * fires its action on press.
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
import { AppToaster } from "@web/components/AppToaster.tsx";
import { ThemeProvider } from "@web/components/theme-provider.tsx";
import { __resetGenUIStateForTests } from "@web/features/genui/GenUIFence.tsx";
import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";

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
        id: "assistant_normalize_bindings",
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
    <ThemeProvider>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root>
          <ThreadPrimitive.Messages components={{ Message }} />
        </ThreadPrimitive.Root>
        <AppToaster />
      </AssistantRuntimeProvider>
    </ThemeProvider>
  );
}

interface Mounted {
  readonly root: Root;
  readonly container: HTMLElement;
}

const mounted: Mounted[] = [];

afterEach(() => {
  __resetGenUIStateForTests();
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

function fenceWithButton(button: Record<string, unknown>): string {
  return [
    "```spec",
    '{"op":"add","path":"/root","value":"main"}',
    `{"op":"add","path":"/elements/main","value":${JSON.stringify(button)}}`,
    "```",
  ].join("\n");
}

async function mountFence(text: string, label: string): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene text={text} />);
  });
  const entry = { root, container };
  mounted.push(entry);
  const found = await waitFor(() =>
    [...container.querySelectorAll<HTMLElement>("button")].some(
      (button) => button.textContent === label,
    ),
  );
  expect(found).toBe(true);
  return entry;
}

async function clickButton(entry: Mounted, label: string): Promise<void> {
  await act(async () => {
    [...entry.container.querySelectorAll<HTMLElement>("button")]
      .find((button) => button.textContent === label)
      ?.click();
  });
}

describe("GenUI binding normalization through the fence", () => {
  it("fires a sibling-text binding folded from props.on", async () => {
    const entry = await mountFence(
      fenceWithButton({
        type: "Button",
        props: {
          label: "Folded",
          variant: "outline",
          on: { press: { action: "showToast", message: "Folded toast hi" } },
        },
        children: [],
      }),
      "Folded",
    );
    await clickButton(entry, "Folded");
    expect(
      await waitFor(() => document.body.textContent?.includes("Folded toast hi") ?? false),
    ).toBe(true);
  });

  it("fires a binding folded from props.onPress", async () => {
    const entry = await mountFence(
      fenceWithButton({
        type: "Button",
        props: {
          label: "OnPress",
          variant: "outline",
          onPress: { action: "showToast", params: { message: "OnPress toast hi" } },
        },
        children: [],
      }),
      "OnPress",
    );
    await clickButton(entry, "OnPress");
    expect(
      await waitFor(() => document.body.textContent?.includes("OnPress toast hi") ?? false),
    ).toBe(true);
  });
});
