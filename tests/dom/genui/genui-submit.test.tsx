/**
 * Phase 4B: the form-to-chat bridge (`submitResponse`) through the real
 * GenUI surface. Proves exactly one ordinary user message, the refusal paths
 * (empty form, active run, offline), idempotency, and that no tool path is
 * involved.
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
import { useAvailabilityStore } from "@web/features/availability/availabilityStore.ts";
import { __resetGenUIStateForTests } from "@web/features/genui/GenUIFence.tsx";
import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";

interface Appended {
  readonly text: string;
  readonly partTypes: readonly string[];
}

let appended: Appended[] = [];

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

function Scene({
  text,
  running = false,
  failSend = false,
}: {
  text: string;
  running?: boolean;
  failSend?: boolean;
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_submit",
        role: "assistant",
        status: running ? { type: "running" } : { type: "complete", reason: "stop" },
        content: [{ type: "text", text }],
      },
    ],
    isRunning: running,
    convertMessage: (message) => message,
    onNew: async (message) => {
      if (failSend) throw new Error("transport down");
      const parts = (message.content ?? []) as Array<{ type: string; text?: string }>;
      appended.push({
        text: parts
          .filter((part) => part.type === "text")
          .map((part) => part.text ?? "")
          .join(""),
        partTypes: parts.map((part) => part.type),
      });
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
  appended = [];
  useAvailabilityStore.setState({ status: "online" });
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

async function mountText(text: string, running = false, failSend = false): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene text={text} running={running} failSend={failSend} />);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

async function rerender(entry: Mounted, text: string, running = false): Promise<void> {
  await act(async () => {
    entry.root.render(<Scene text={text} running={running} />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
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

const SUBMIT_SPEC = fence({
  main: element("Stack", {}, ["name", "send"]),
  name: element("Input", { value: { $bindState: "/name" }, label: "Name", name: "submit-name" }),
  send: {
    ...element("Button", { label: "Send", variant: "outline" }),
    on: {
      press: {
        action: "submitResponse",
        params: {
          title: "My answer",
          fields: { Name: { $state: "/name" }, Agree: true },
        },
      },
    },
  },
});

/** Only a dynamic field: empty until the user types. */
const EMPTY_SUBMIT_SPEC = fence({
  main: element("Stack", {}, ["name", "send"]),
  name: element("Input", { value: { $bindState: "/name" }, label: "Name", name: "submit-name" }),
  send: {
    ...element("Button", { label: "Send", variant: "outline" }),
    on: {
      press: {
        action: "submitResponse",
        params: { fields: { Name: { $state: "/name" } } },
      },
    },
  },
});

function sendButton(container: HTMLElement): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>("button")].find(
    (button) => button.textContent === "Send",
  );
}

async function typeName(container: HTMLElement, value: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>("input[name='submit-name']")!;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("GenUI submitResponse (Phase 4B)", () => {
  it("sends exactly one ordinary user message from a filled form", async () => {
    const entry = await mountText(SUBMIT_SPEC);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    await typeName(entry.container, "Grace");
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 1)).toBe(true);
    expect(appended[0]?.text).toContain("My answer");
    expect(appended[0]?.text).toContain("Name: Grace");
    expect(appended[0]?.text).toContain("Agree: Yes");
    // A plain user text message - no tool parts, no second protocol.
    expect(appended[0]?.partTypes).toEqual(["text"]);
    // Marked as submitted in the surface.
    expect(
      await waitFor(
        () => entry.container.querySelector('[data-genui-submit-status="sent"]') !== null,
      ),
    ).toBe(true);
  }, 180000);

  it("refuses an empty response and keeps the form", async () => {
    const entry = await mountText(EMPTY_SUBMIT_SPEC);
    expect(await waitFor(() => sendButton(entry.container) !== undefined)).toBe(true);
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(
      await waitFor(
        () => entry.container.querySelector('[data-genui-submit-status="error"]') !== null,
      ),
    ).toBe(true);
    expect(appended).toEqual([]);
    // The control is still there to fill in.
    expect(entry.container.querySelector("input[name='submit-name']")).not.toBeNull();
  }, 180000);

  it("does not double-send on a double click", async () => {
    const entry = await mountText(SUBMIT_SPEC);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    await typeName(entry.container, "Grace");
    await act(async () => {
      sendButton(entry.container)?.click();
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 1)).toBe(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(appended.length).toBe(1);
  }, 180000);

  it("blocks while a run is active, then sends once it settles", async () => {
    const entry = await mountText(SUBMIT_SPEC, true);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    await typeName(entry.container, "Grace");
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(
      await waitFor(
        () => entry.container.querySelector('[data-genui-submit-status="blocked"]') !== null,
      ),
    ).toBe(true);
    expect(entry.container.textContent).toContain("Wait for the current response");
    expect(appended).toEqual([]);

    // The run settles: the same form can now be sent.
    await rerender(entry, SUBMIT_SPEC, false);
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 1)).toBe(true);
  }, 180000);

  it("blocks while offline", async () => {
    useAvailabilityStore.setState({ status: "offline" });
    const entry = await mountText(SUBMIT_SPEC);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    await typeName(entry.container, "Grace");
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(
      await waitFor(
        () => entry.container.querySelector('[data-genui-submit-status="blocked"]') !== null,
      ),
    ).toBe(true);
    expect(entry.container.textContent).toContain("offline");
    expect(appended).toEqual([]);
  }, 180000);

  it("does not resend after a fence remount (block-scoped idempotency)", async () => {
    const entry = await mountText(SUBMIT_SPEC);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    await typeName(entry.container, "Grace");
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 1)).toBe(true);

    // Streamdown can remount the fence; the LRU entry (keyed by message +
    // fence identity) remembers the submission.
    act(() => entry.root.unmount());
    mounted.splice(mounted.indexOf(entry), 1);
    entry.container.remove();

    const remounted = await mountText(SUBMIT_SPEC);
    expect(
      await waitFor(
        () => remounted.container.querySelector('[data-genui-submit-status="sent"]') !== null,
      ),
    ).toBe(true);
    await act(async () => {
      sendButton(remounted.container)?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(appended.length).toBe(1);
  }, 180000);

  it("keeps entered values when the transport rejects", async () => {
    const entry = await mountText(SUBMIT_SPEC, false, true);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    await typeName(entry.container, "Grace");
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    // `append` is void, so the adapter's rejection is the runtime's error path,
    // not an inline error here (documented in submitResponse.ts). What the
    // action owns still holds: no message was recorded and the value stayed.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(appended).toEqual([]);
    expect(
      entry.container.querySelector<HTMLInputElement>("input[name='submit-name']")?.value,
    ).toBe("Grace");
  }, 180000);

  it("blocks submission while the form is invalid", async () => {
    const text = fence({
      main: element("Stack", {}, ["email", "send"]),
      email: element("Input", {
        value: { $bindState: "/email" },
        label: "Email",
        name: "invalid-email",
        checks: [{ type: "required", message: "Email is required" }],
      }),
      send: {
        ...element("Button", { label: "Send", variant: "outline" }),
        on: {
          press: {
            action: "submitResponse",
            params: { fields: { Email: { $state: "/email" } } },
          },
        },
      },
    });
    const entry = await mountText(text);
    expect(await waitFor(() => sendButton(entry.container) !== undefined)).toBe(true);

    await act(async () => {
      sendButton(entry.container)?.click();
    });
    // No user message was appended; the inline error names the field.
    expect(
      await waitFor(
        () => entry.container.querySelector('[data-genui-submit-status="error"]') !== null,
      ),
    ).toBe(true);
    expect(entry.container.textContent).toContain("Email is required");
    expect(appended).toEqual([]);

    // A valid value lets exactly one through.
    const input = entry.container.querySelector<HTMLInputElement>("input[name='invalid-email']")!;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, "a@b.c");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 1)).toBe(true);
  }, 180000);

  it("clears the submit outcome on Reset State and allows a new submit", async () => {
    const entry = await mountText(SUBMIT_SPEC);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    await typeName(entry.container, "Grace");
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 1)).toBe(true);
    expect(
      await waitFor(
        () => entry.container.querySelector('[data-genui-submit-status="sent"]') !== null,
      ),
    ).toBe(true);

    const reset = [...entry.container.querySelectorAll("button")].find(
      (button) => button.textContent === "Reset State",
    );
    await act(async () => {
      reset?.click();
    });
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-submit-status]") === null),
    ).toBe(true);

    await typeName(entry.container, "Ada");
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 2)).toBe(true);
    expect(appended[1]?.text).toContain("Name: Ada");
  }, 180000);
});
