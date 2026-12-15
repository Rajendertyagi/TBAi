/**
 * Phase 4 (P1-5): silent no-ops surface instead of vanishing.
 *  - copyToClipboard with empty text -> error toast "Nothing to copy";
 *  - showToast with an empty message -> the default empty-notification toast;
 *  - downloadFile with an unsupported non-null mimeType warns, but only when
 *    the download actually proceeds (an oversized payload errors first and
 *    never warns), and never warns for a supported or absent mimeType;
 *  - ChoiceCard with zero options says "No options";
 *  - CodeSnippet with empty code says "Empty snippet" instead of an empty pre.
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
import { GENUI_MAX_DOWNLOAD_BYTES } from "@web/config/markdown.ts";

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
        id: "assistant_empty_states",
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

function fence(lines: string[]): string {
  return ["```spec", ...lines, "```"].join("\n");
}

function specWithButton(label: string, action: string, params: Record<string, unknown>): string {
  const button = {
    type: "Button",
    props: { label, variant: "outline" },
    on: { press: { action, params } },
    children: [],
  };
  return fence([
    '{"op":"add","path":"/root","value":"main"}',
    `{"op":"add","path":"/elements/main","value":${JSON.stringify(button)}}`,
  ]);
}

function specWithElement(type: string, props: Record<string, unknown>): string {
  const element = { type, props, children: [] };
  return fence([
    '{"op":"add","path":"/root","value":"main"}',
    `{"op":"add","path":"/elements/main","value":${JSON.stringify(element)}}`,
  ]);
}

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

async function mountButton(
  label: string,
  action: string,
  params: Record<string, unknown>,
): Promise<Mounted> {
  const entry = await mountText(specWithButton(label, action, params));
  const found = await waitFor(() =>
    [...entry.container.querySelectorAll<HTMLElement>("button")].some(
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

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

interface DownloadStub {
  readonly blobs: Blob[];
  clicks: number;
  restore: () => void;
}

function stubDownload(): DownloadStub {
  const blobs: Blob[] = [];
  const stub: DownloadStub = {
    blobs,
    clicks: 0,
    restore: () => {},
  };
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const originalClick = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (blob: Blob | MediaSource) => {
    blobs.push(blob as Blob);
    return "blob:fake-download";
  };
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = () => {
    stub.clicks += 1;
  };
  stub.restore = () => {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    HTMLAnchorElement.prototype.click = originalClick;
  };
  return stub;
}

const MIME_WARNING = "That file type is not supported; it was downloaded as plain text";

describe("GenUI empty states (Phase 4)", () => {
  it("copyToClipboard with empty text shows the error toast and writes nothing", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writes: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => void writes.push(value) },
    });
    try {
      const entry = await mountButton("Copy empty", "copyToClipboard", { text: "" });
      await clickButton(entry, "Copy empty");
      expect(
        await waitFor(() => document.body.textContent?.includes("Nothing to copy") ?? false),
      ).toBe(true);
      expect(writes).toEqual([]);
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  }, 180000);

  it("showToast with an empty message shows the default toast", async () => {
    const entry = await mountButton("Notify empty", "showToast", { message: "" });
    await clickButton(entry, "Notify empty");
    expect(
      await waitFor(() =>
        document.body.textContent?.includes("The generated UI asked for an empty notification"),
      ),
    ).toBe(true);
  }, 180000);

  it("downloadFile with an oversized payload errors and never warns about the MIME type", async () => {
    const download = stubDownload();
    try {
      // The payload cannot ride in the fence source (the 120k source cap is
      // below the 256KB download cap), so it arrives through bound state:
      // the textarea holds the text, the action reads it with $state.
      const area = {
        type: "Textarea",
        props: { value: { $bindState: "/big" }, label: "Content", name: "big-content" },
        children: [],
      };
      const button = {
        type: "Button",
        props: { label: "Download", variant: "outline" },
        on: {
          press: {
            action: "downloadFile",
            params: {
              filename: "big.txt",
              content: { $state: "/big" },
              mimeType: "application/pdf",
            },
          },
        },
        children: [],
      };
      const stack = { type: "Stack", props: {}, children: ["area", "btn"] };
      const entry = await mountText(
        fence([
          '{"op":"add","path":"/root","value":"main"}',
          `{"op":"add","path":"/elements/main","value":${JSON.stringify(stack)}}`,
          `{"op":"add","path":"/elements/area","value":${JSON.stringify(area)}}`,
          `{"op":"add","path":"/elements/btn","value":${JSON.stringify(button)}}`,
          '{"op":"add","path":"/state","value":{"big":""}}',
        ]),
      );
      expect(
        await waitFor(() => entry.container.querySelector("textarea[name='big-content']") !== null),
      ).toBe(true);
      const oversized = "x".repeat(GENUI_MAX_DOWNLOAD_BYTES + 1);
      await act(async () => {
        setInputValue(
          entry.container.querySelector<HTMLTextAreaElement>("textarea[name='big-content']")!,
          oversized,
        );
      });
      expect(
        await waitFor(
          () =>
            entry.container.querySelector<HTMLTextAreaElement>("textarea[name='big-content']")
              ?.value.length === oversized.length,
        ),
      ).toBe(true);
      await clickButton(entry, "Download");
      expect(
        await waitFor(() =>
          document.body.textContent?.includes("That file is too large to download"),
        ),
      ).toBe(true);
      expect(download.blobs).toEqual([]);
      expect(download.clicks).toBe(0);
      expect(document.body.textContent).not.toContain(MIME_WARNING);
    } finally {
      download.restore();
    }
  }, 180000);

  // The two no-warning cases run before the unsupported-MIME case below:
  // its warning toast lingers in document.body (sonner portals outside the
  // mounted container, past unmount), which would contaminate an absence
  // assertion. Same ordering constraint as the oversized case above.
  it("downloadFile with a supported MIME type downloads without warning", async () => {
    const download = stubDownload();
    try {
      const entry = await mountButton("Download", "downloadFile", {
        filename: "data.csv",
        content: "a,b\n1,2",
        mimeType: "text/csv",
      });
      await clickButton(entry, "Download");
      expect(await waitFor(() => download.blobs.length === 1)).toBe(true);
      expect(download.blobs[0]?.type.startsWith("text/csv")).toBe(true);
      expect(download.clicks).toBe(1);
      // Negative guard: the warning must stay absent, not merely lose the
      // race to the blob. Poll briefly after the download proceeded (the
      // warning, if any, fires before the blob is created).
      expect(
        await waitFor(() => document.body.textContent?.includes(MIME_WARNING) ?? false, 1000),
      ).toBe(false);
      expect(document.body.textContent).not.toContain(MIME_WARNING);
    } finally {
      download.restore();
    }
  }, 180000);

  it("downloadFile without a MIME type downloads as plain text without warning", async () => {
    const download = stubDownload();
    try {
      const entry = await mountButton("Download", "downloadFile", {
        filename: "notes.txt",
        content: "hello",
      });
      await clickButton(entry, "Download");
      expect(await waitFor(() => download.blobs.length === 1)).toBe(true);
      expect(download.blobs[0]?.type.startsWith("text/plain")).toBe(true);
      expect(download.clicks).toBe(1);
      expect(
        await waitFor(() => document.body.textContent?.includes(MIME_WARNING) ?? false, 1000),
      ).toBe(false);
      expect(document.body.textContent).not.toContain(MIME_WARNING);
    } finally {
      download.restore();
    }
  }, 180000);

  it("downloadFile with an unsupported MIME type warns only when the download proceeds", async () => {
    const download = stubDownload();
    try {
      const entry = await mountButton("Download", "downloadFile", {
        filename: "report.pdf",
        content: "hello",
        mimeType: "application/pdf",
      });
      await clickButton(entry, "Download");
      expect(await waitFor(() => download.blobs.length === 1)).toBe(true);
      // The text/plain fallback stays: the blob is delivered as plain text.
      expect(download.blobs[0]?.type.startsWith("text/plain")).toBe(true);
      expect(download.clicks).toBe(1);
      expect(await waitFor(() => document.body.textContent?.includes(MIME_WARNING) ?? false)).toBe(
        true,
      );
    } finally {
      download.restore();
    }
  }, 180000);

  it("ChoiceCard without options shows No options inside the card", async () => {
    const entry = await mountText(
      specWithElement("ChoiceCard", {
        title: "Pick one",
        options: [],
        multiple: false,
        allowNote: false,
        value: null,
        note: null,
      }),
    );
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-choice-card]") !== null),
    ).toBe(true);
    expect(entry.container.textContent).toContain("No options");
  }, 180000);

  it("CodeSnippet with empty code shows Empty snippet instead of an empty pre", async () => {
    const entry = await mountText(
      specWithElement("CodeSnippet", { code: "", language: "text", title: "Empty" }),
    );
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-code-snippet]") !== null),
    ).toBe(true);
    const snippet = entry.container.querySelector("[data-genui-code-snippet]");
    expect(snippet?.textContent).toContain("Empty snippet");
    expect(snippet?.querySelector("pre")).toBeNull();
  }, 180000);
});
