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
import { GenUIHostProvider } from "@web/features/genui/hostIdentity.ts";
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
  failed = false,
}: {
  text: string;
  running?: boolean;
  failSend?: boolean;
  failed?: boolean;
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_submit",
        role: "assistant",
        status: running ? { type: "running" } : { type: "complete", reason: "stop" },
        content: [{ type: "text", text }],
      },
      ...(failed
        ? [
            {
              id: "assistant_failed",
              role: "assistant" as const,
              status: { type: "incomplete" as const, reason: "error" as const },
              content: [{ type: "text" as const, text: "provider error" }],
            },
          ]
        : []),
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

async function rerender(
  entry: Mounted,
  text: string,
  running = false,
  failed = false,
): Promise<void> {
  await act(async () => {
    entry.root.render(<Scene text={text} running={running} failed={failed} />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

function element(type: string, props: Record<string, unknown> = {}, children: string[] = []) {
  return { type, props, children };
}

function fence(elements: Record<string, unknown>, state?: Record<string, unknown>): string {
  const lines = ['{"op":"add","path":"/root","value":"main"}'];
  for (const [key, value] of Object.entries(elements)) {
    lines.push(`{"op":"add","path":"/elements/${key}","value":${JSON.stringify(value)}}`);
  }
  if (state !== undefined) {
    lines.push(`{"op":"add","path":"/state","value":${JSON.stringify(state)}}`);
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

  it("keeps the submitted status per host (a new host starts fresh)", async () => {
    const entry = await mountText(SUBMIT_SPEC);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    await typeName(entry.container, "Grace");
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 1)).toBe(true);

    // The LRU key includes the host id: a DIFFERENT host showing the same
    // message must not inherit this host's submitted flag (a hidden submit in
    // one pane must not flip another pane). Same-host idempotency is covered
    // by the double-click case.
    act(() => entry.root.unmount());
    mounted.splice(mounted.indexOf(entry), 1);
    entry.container.remove();

    const otherHost = await mountText(SUBMIT_SPEC);
    expect(
      await waitFor(
        () => otherHost.container.querySelector('[data-genui-submit-status="sent"]') === null,
      ),
    ).toBe(true);
  }, 180000);

  it("flips the form to error and allows exactly one retry", async () => {
    const entry = await mountText(SUBMIT_SPEC);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    await typeName(entry.container, "Grace");
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 1)).toBe(true);
    expect(entry.container.textContent).toContain("Added to conversation");

    // The first assistant message after the submitted user message is an
    // errored reply: that IS this turn's outcome.
    await rerender(entry, SUBMIT_SPEC, false, true);
    expect(
      await waitFor(
        () => entry.container.querySelector('[data-genui-submit-status="error"]') !== null,
      ),
    ).toBe(true);
    expect(entry.container.textContent).toContain("The send failed");
    expect(entry.container.querySelector('[data-genui-submit-status="sent"]')).toBeNull();

    // Retry appends exactly one more message (never a duplicate).
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 2)).toBe(true);
  }, 180000);

  it("does not attribute an unrelated error to the submitted turn", async () => {
    const entry = await mountText(SUBMIT_SPEC);
    expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
    // A PRE-EXISTING error sits in the thread BEFORE this submit, so it
    // precedes the submitted user message and is never this turn's outcome.
    await rerender(entry, SUBMIT_SPEC, false, true);
    await typeName(entry.container, "Grace");
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 1)).toBe(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(entry.container.querySelector('[data-genui-submit-status="error"]')).toBeNull();
    expect(entry.container.querySelector('[data-genui-submit-status="sent"]')).not.toBeNull();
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
        checks: [{ type: "minLength", args: { min: 5 }, message: "At least 5 characters" }],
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

    const input = entry.container.querySelector<HTMLInputElement>("input[name='invalid-email']")!;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    // NON-empty but invalid: the guard must not be the empty gate.
    await act(async () => {
      setter?.call(input, "abc");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    // No user message was appended; the inline error names the field.
    expect(
      await waitFor(
        () => entry.container.querySelector('[data-genui-submit-status="error"]') !== null,
      ),
    ).toBe(true);
    expect(entry.container.textContent).toContain("At least 5 characters");
    expect(appended).toEqual([]);

    // Offline + invalid reports the OFFLINE reason (runtime gates first).
    useAvailabilityStore.setState({ status: "offline" });
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(
      await waitFor(
        () => entry.container.querySelector('[data-genui-submit-status="blocked"]') !== null,
      ),
    ).toBe(true);
    expect(entry.container.textContent).toContain("offline");
    useAvailabilityStore.setState({ status: "online" });

    // A valid value lets exactly one through.
    await act(async () => {
      setter?.call(input, "a@b.c");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      sendButton(entry.container)?.click();
    });
    expect(await waitFor(() => appended.length === 1)).toBe(true);
  }, 180000);

  it("does not falsely block a repeated row's item-bound required field", async () => {
    // $bindItem is repeat-relative: resolving it against the global model
    // would read undefined and block a filled row. The checks are skipped
    // for item-relative bindings (recorded reason), never mis-resolved.
    const text = fence(
      {
        main: element("Stack", {}, ["rows", "send"]),
        rows: {
          ...element("Stack", {}, ["row"]),
          repeat: { statePath: "/rows", key: "id" },
        },
        row: element("Input", {
          value: { $bindItem: "name" },
          label: "Row",
          name: "repeat-row",
          checks: [{ type: "required", message: "Row name is required" }],
        }),
        send: {
          ...element("Button", { label: "Send", variant: "outline" }),
          on: {
            press: { action: "submitResponse", params: { fields: { Rows: { $state: "/rows" } } } },
          },
        },
      },
      { rows: [{ id: "r1", name: "first" }] },
    );
    const entry = await mountText(text);
    expect(
      await waitFor(() => entry.container.querySelector("input[name='repeat-row']") !== null),
    ).toBe(true);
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

it("reset disarms the send outcome", async () => {
  const entry = await mountText(SUBMIT_SPEC);
  expect(await waitFor(() => entry.container.querySelector("input") !== null)).toBe(true);
  await typeName(entry.container, "Grace");
  await act(async () => {
    sendButton(entry.container)?.click();
  });
  expect(await waitFor(() => appended.length === 1)).toBe(true);

  const reset = [...entry.container.querySelectorAll("button")].find(
    (button) => button.textContent === "Reset State",
  );
  await act(async () => {
    reset?.click();
  });

  // The older turn's error arrives AFTER the reset: it must not flip the form.
  await rerender(entry, SUBMIT_SPEC, false, true);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  expect(entry.container.querySelector('[data-genui-submit-status="error"]')).toBeNull();
}, 180000);

/**
 * One provider, a row that can unmount (virtualized scroll-away) and a
 * thread whose last assistant message can turn into an error afterwards.
 */
function ToggleScene({
  text,
  showRow,
  failed,
}: {
  text: string;
  showRow: boolean;
  failed: boolean;
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_submit",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text }],
      },
      ...(failed
        ? [
            {
              id: "assistant_failed",
              role: "assistant" as const,
              status: { type: "incomplete" as const, reason: "error" as const },
              content: [{ type: "text" as const, text: "provider error" }],
            },
          ]
        : []),
    ],
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async (message) => {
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
      <GenUIHostProvider>
        <ThreadPrimitive.Root>
          {showRow ? <ThreadPrimitive.Messages components={{ Message }} /> : null}
        </ThreadPrimitive.Root>
      </GenUIHostProvider>
    </AssistantRuntimeProvider>
  );
}

it("a remounted row still attributes a failed send and retries once", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const draw = async (showRow: boolean, failed: boolean) => {
    await act(async () => {
      root.render(<ToggleScene text={SUBMIT_SPEC} showRow={showRow} failed={failed} />);
    });
  };
  try {
    await draw(true, false);
    expect(await waitFor(() => container.querySelector("input") !== null)).toBe(true);
    await typeName(container, "Grace");
    await act(async () => {
      sendButton(container)?.click();
    });
    expect(await waitFor(() => appended.length === 1)).toBe(true);

    // The row scrolls away: the component (and its local ref) unmounts.
    await draw(false, false);
    // The turn then fails while it is unmounted.
    await draw(false, true);
    // Scroll back: the persisted record attributes the failure.
    await draw(true, true);
    expect(
      await waitFor(() => container.textContent?.includes("The send failed") ?? false),
    ).toBe(true);

    // Exactly one retry.
    await act(async () => {
      sendButton(container)?.click();
    });
    expect(await waitFor(() => appended.length === 2)).toBe(true);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
}, 180000);
