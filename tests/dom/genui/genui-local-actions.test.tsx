/**
 * Local side-effect actions (copyToClipboard is covered in genui-surface):
 * downloadFile blob delivery, showToast rendering, and openUrl's policy gate
 * plus its browser routing - each from a confined Button press.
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
        id: "assistant_actions",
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

function specWithButton(label: string, action: string, params: Record<string, unknown>): string {
  const button = {
    type: "Button",
    props: { label, variant: "outline" },
    on: { press: { action, params } },
    children: [],
  };
  return [
    "```spec",
    '{"op":"add","path":"/root","value":"main"}',
    `{"op":"add","path":"/elements/main","value":${JSON.stringify(button)}}`,
    "```",
  ].join("\n");
}

async function mountButton(
  label: string,
  action: string,
  params: Record<string, unknown>,
): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene text={specWithButton(label, action, params)} />);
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

describe("GenUI local actions", () => {
  it("downloadFile delivers a blob with the declared type", async () => {
    const blobs: Blob[] = [];
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    let anchorClicks = 0;
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      blobs.push(blob as Blob);
      return "blob:fake-download";
    };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = () => {
      anchorClicks += 1;
    };
    try {
      const entry = await mountButton("Download", "downloadFile", {
        filename: "report.txt",
        content: "hello",
        mimeType: "text/plain",
      });
      await clickButton(entry, "Download");
      expect(await waitFor(() => blobs.length === 1)).toBe(true);
      expect(blobs[0]?.size).toBe(5);
      // Bun's Blob appends a charset to text/plain; the declared type leads.
      expect(blobs[0]?.type.startsWith("text/plain")).toBe(true);
      expect(anchorClicks).toBe(1);
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      HTMLAnchorElement.prototype.click = originalClick;
    }
  });

  it("downloadFile falls back to download.txt for dot filenames", async () => {
    const downloads: string[] = [];
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = () => "blob:fake-download";
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    };
    try {
      const entry = await mountButton("Download", "downloadFile", {
        filename: "..",
        content: "hello",
        mimeType: "text/plain",
      });
      await clickButton(entry, "Download");
      expect(await waitFor(() => downloads.length === 1)).toBe(true);
      expect(downloads).toEqual(["download.txt"]);
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      HTMLAnchorElement.prototype.click = originalClick;
    }
  });

  it("showToast renders its message", async () => {
    const entry = await mountButton("Toast", "showToast", {
      message: "Saved successfully",
      variant: "success",
    });
    await clickButton(entry, "Toast");
    expect(
      await waitFor(() => document.body.textContent?.includes("Saved successfully") ?? false),
    ).toBe(true);
    expect(entry.container).toBeTruthy();
  });

  it("openUrl routes an allowed https URL through window.open", async () => {
    const opened: string[] = [];
    const originalOpen = window.open;
    window.open = ((url?: string | URL) => {
      opened.push(String(url));
      return {} as Window;
    }) as typeof window.open;
    try {
      const entry = await mountButton("Open", "openUrl", { url: "https://example.com/x" });
      await clickButton(entry, "Open");
      expect(await waitFor(() => opened.length === 1)).toBe(true);
      expect(opened).toEqual(["https://example.com/x"]);
    } finally {
      window.open = originalOpen;
    }
  });

  it("openUrl refuses a disallowed URL with an error toast", async () => {
    const entry = await mountButton("Open", "openUrl", { url: "javascript:alert(1)" });
    await clickButton(entry, "Open");
    expect(
      await waitFor(() => document.body.textContent?.includes("That link is not allowed") ?? false),
    ).toBe(true);
  });
});
