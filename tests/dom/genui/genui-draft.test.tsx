/**
 * Phase 3: slim cross-mode draft persistence through the real GenUI surface.
 *
 * A draft is keyed by conversation + message + fence identity (never by host),
 * so it survives a reload (LRU reset + remount) and is shared across hosts -
 * the Direct -> OpenCode -> Direct analogue, since each mount here is a fresh
 * host provider. A failed submit keeps the draft; a confirmed successful one
 * clears it; password fields are never persisted; oversized drafts drop with
 * a visible note.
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
import { GenUIHostProvider } from "@web/features/genui/hostIdentity.ts";
import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";

const CONVERSATION_ID = "conv-draft-1";
const DRAFT_KEY_PREFIX = "tbai.genui.draft.v1:";

let appendedCount = 0;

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
  reply,
  conversationId = CONVERSATION_ID,
}: {
  text: string;
  /** Second assistant turn used to attribute the submit outcome. */
  reply?: "complete" | "error" | "cancelled";
  conversationId?: string;
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_submit",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text }],
      },
      ...(reply === undefined
        ? []
        : [
            {
              id: "assistant_reply",
              role: "assistant" as const,
              status:
                reply === "complete"
                  ? ({ type: "complete", reason: "stop" } as const)
                  : reply === "cancelled"
                    ? ({ type: "incomplete", reason: "cancelled" } as const)
                    : ({ type: "incomplete", reason: "error" } as const),
              content: [{ type: "text" as const, text: "reply" }],
            },
          ]),
    ],
    isRunning: false,
    convertMessage: (message) => message,
    adapters: {
      threadList: {
        threadId: "thread-draft",
        isLoading: false,
        threads: [
          {
            status: "regular",
            id: "thread-draft",
            remoteId: "thread-draft",
            custom: { conversationId },
          },
        ],
        onRename: async () => {},
      },
    },
    onNew: async () => {
      appendedCount += 1;
    },
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <GenUIHostProvider>
        <ThreadPrimitive.Root>
          <ThreadPrimitive.Messages components={{ Message }} />
        </ThreadPrimitive.Root>
      </GenUIHostProvider>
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
  appendedCount = 0;
  try {
    globalThis.sessionStorage?.clear();
  } catch {
    // Storage unavailable in this environment: nothing to clean.
  }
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

async function mount(
  text: string,
  reply?: "complete" | "error",
  conversationId?: string,
): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene text={text} reply={reply} conversationId={conversationId} />);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

async function rerender(
  entry: Mounted,
  text: string,
  reply: "complete" | "error" | "cancelled",
): Promise<void> {
  await act(async () => {
    entry.root.render(<Scene text={text} reply={reply} />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

function unmount(entry: Mounted): void {
  const index = mounted.indexOf(entry);
  if (index >= 0) mounted.splice(index, 1);
  act(() => entry.root.unmount());
  entry.container.remove();
}

/**
 * Simulates a page reload. Deliberately NOT `__resetGenUIStateForTests`:
 * that hook now also clears drafts (fresh-session isolation for other
 * suites). Here the reload is unmount + remount under a NEW host provider,
 * which misses the in-memory LRU by host id - exactly the path a real
 * reload takes - while `sessionStorage` keeps the draft.
 */
function simulateReload(): void {
  // No-op by design: see the comment above.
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

const FORM_SPEC = fence({
  main: element("Stack", {}, ["name", "send"]),
  name: element("Input", { value: { $bindState: "/name" }, label: "Name", name: "draft-name" }),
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

const PASSWORD_SPEC = fence({
  main: element("Stack", {}, ["name", "secret"]),
  name: element("Input", { value: { $bindState: "/name" }, label: "Name", name: "draft-name" }),
  secret: element("Input", {
    value: { $bindState: "/secret" },
    label: "Password",
    name: "draft-secret",
    type: "password",
  }),
});

const CHOICE_SPEC = fence({
  main: element("Stack", {}, ["choice", "send"]),
  choice: element("ChoiceCard", {
    title: "Pick one",
    options: ["A", "B"],
    value: { $bindState: "/choice" },
  }),
  send: {
    ...element("Button", { label: "Send", variant: "outline" }),
    on: {
      press: {
        action: "submitResponse",
        params: { fields: { Choice: { $state: "/choice" } } },
      },
    },
  },
});

const TWO_CHOICE_SPEC = fence({
  main: element("Stack", {}, ["first", "second", "send"]),
  first: element("ChoiceCard", {
    title: "First",
    options: ["A", "B"],
    value: { $bindState: "/first" },
  }),
  second: element("ChoiceCard", {
    title: "Second",
    options: ["C", "D"],
    value: { $bindState: "/second" },
  }),
  send: {
    ...element("Button", { label: "Send", variant: "outline" }),
    on: {
      press: {
        action: "submitResponse",
        params: {
          fields: { First: { $state: "/first" }, Second: { $state: "/second" } },
        },
      },
    },
  },
});

const TEXTAREA_SPEC = fence({
  main: element("Stack", {}, ["notes"]),
  notes: element("Textarea", {
    value: { $bindState: "/notes" },
    label: "Notes",
    name: "draft-notes",
  }),
});

function draftKeys(): string[] {
  const storage = globalThis.sessionStorage;
  if (!storage) return [];
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(DRAFT_KEY_PREFIX)) keys.push(key);
  }
  return keys;
}

async function setFieldValue(
  container: HTMLElement,
  selector: string,
  value: string,
): Promise<void> {
  const field = container.querySelector(selector);
  if (field === null) throw new Error(`field not found: ${selector}`);
  const prototype =
    field instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  await act(async () => {
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function fieldValue(container: HTMLElement, selector: string): string {
  const field = container.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement | null;
  return field?.value ?? "";
}

async function mountForm(): Promise<Mounted> {
  const entry = await mount(FORM_SPEC);
  expect(
    await waitFor(() => entry.container.querySelector("input[name='draft-name']") !== null),
  ).toBe(true);
  return entry;
}

describe("GenUI draft persistence (Phase 3)", () => {
  it("restores typed values after a reload under a new host", async () => {
    const first = await mountForm();
    await setFieldValue(first.container, "input[name='draft-name']", "Grace");
    expect(await waitFor(() => draftKeys().length === 1)).toBe(true);
    expect(draftKeys()[0]).toContain(CONVERSATION_ID);

    unmount(first);
    simulateReload();

    const second = await mountForm();
    expect(
      await waitFor(() => fieldValue(second.container, "input[name='draft-name']") === "Grace"),
    ).toBe(true);
  });

  it("keeps the draft after a failed submit", async () => {
    const entry = await mountForm();
    await setFieldValue(entry.container, "input[name='draft-name']", "Grace");
    expect(await waitFor(() => draftKeys().length === 1)).toBe(true);

    await act(async () => {
      [...entry.container.querySelectorAll<HTMLElement>("button")]
        .find((button) => button.textContent === "Send")
        ?.click();
    });
    expect(await waitFor(() => appendedCount === 1)).toBe(true);
    await rerender(entry, FORM_SPEC, "error");
    expect(
      await waitFor(() => entry.container.textContent?.includes("The send failed") ?? false),
    ).toBe(true);
    expect(draftKeys()).toHaveLength(1);

    unmount(entry);
    simulateReload();
    const second = await mountForm();
    expect(
      await waitFor(() => fieldValue(second.container, "input[name='draft-name']") === "Grace"),
    ).toBe(true);
  });

  it("clears the draft only after a confirmed successful submit", async () => {
    const entry = await mountForm();
    await setFieldValue(entry.container, "input[name='draft-name']", "Grace");
    expect(await waitFor(() => draftKeys().length === 1)).toBe(true);

    await act(async () => {
      [...entry.container.querySelectorAll<HTMLElement>("button")]
        .find((button) => button.textContent === "Send")
        ?.click();
    });
    expect(await waitFor(() => appendedCount === 1)).toBe(true);
    // Click time is not confirmation: the draft is still there.
    expect(draftKeys()).toHaveLength(1);

    await rerender(entry, FORM_SPEC, "complete");
    expect(await waitFor(() => draftKeys().length === 0)).toBe(true);

    unmount(entry);
    simulateReload();
    const second = await mountForm();
    expect(fieldValue(second.container, "input[name='draft-name']")).toBe("");
  });

  it("never persists password fields", async () => {
    const entry = await mount(PASSWORD_SPEC);
    expect(
      await waitFor(() => entry.container.querySelector("input[name='draft-secret']") !== null),
    ).toBe(true);
    await setFieldValue(entry.container, "input[name='draft-name']", "Grace");
    await setFieldValue(entry.container, "input[name='draft-secret']", "hunter2");
    expect(await waitFor(() => draftKeys().length === 1)).toBe(true);
    const stored = globalThis.sessionStorage?.getItem(draftKeys()[0] ?? "") ?? "";
    expect(stored).toContain("Grace");
    expect(stored).not.toContain("hunter2");

    unmount(entry);
    simulateReload();
    const second = await mount(PASSWORD_SPEC);
    expect(
      await waitFor(() => second.container.querySelector("input[name='draft-secret']") !== null),
    ).toBe(true);
    expect(
      await waitFor(() => fieldValue(second.container, "input[name='draft-name']") === "Grace"),
    ).toBe(true);
    expect(fieldValue(second.container, "input[name='draft-secret']")).toBe("");
  });

  it("drops an oversized draft with a visible note", async () => {
    const entry = await mount(TEXTAREA_SPEC);
    expect(await waitFor(() => entry.container.querySelector("textarea") !== null)).toBe(true);
    await setFieldValue(entry.container, "textarea", "x".repeat(40_000));
    expect(
      await waitFor(
        () =>
          entry.container
            .querySelector("[data-genui-draft-note]")
            ?.textContent?.includes("too large") ?? false,
      ),
    ).toBe(true);
    expect(draftKeys()).toHaveLength(0);
  });

  it("Reset State clears the draft", async () => {
    const entry = await mountForm();
    await setFieldValue(entry.container, "input[name='draft-name']", "Grace");
    expect(await waitFor(() => draftKeys().length === 1)).toBe(true);

    await act(async () => {
      [...entry.container.querySelectorAll<HTMLElement>("button")]
        .find((button) => button.textContent === "Reset State")
        ?.click();
    });
    expect(await waitFor(() => draftKeys().length === 0)).toBe(true);
    expect(fieldValue(entry.container, "input[name='draft-name']")).toBe("");
  });

  it("does not restore a draft into a different conversation", async () => {
    const first = await mount(FORM_SPEC, undefined, "conv-draft-a");
    expect(
      await waitFor(() => first.container.querySelector("input[name='draft-name']") !== null),
    ).toBe(true);
    await setFieldValue(first.container, "input[name='draft-name']", "Grace");
    expect(await waitFor(() => draftKeys().length === 1)).toBe(true);
    // The draft exists before the switch: only the conversation differs.
    expect(draftKeys()[0]).toContain("conv-draft-a");

    unmount(first);
    const second = await mount(FORM_SPEC, undefined, "conv-draft-b");
    expect(
      await waitFor(() => second.container.querySelector("input[name='draft-name']") !== null),
    ).toBe(true);
    expect(fieldValue(second.container, "input[name='draft-name']")).toBe("");
  });

  it("filters sensitive paths out of a stored draft on restore", async () => {
    const entry = await mount(PASSWORD_SPEC);
    expect(
      await waitFor(() => entry.container.querySelector("input[name='draft-secret']") !== null),
    ).toBe(true);
    await setFieldValue(entry.container, "input[name='draft-name']", "Grace");
    expect(await waitFor(() => draftKeys().length === 1)).toBe(true);

    // Simulate a draft written before the password field existed (or by an
    // older build): restore must still refuse the sensitive path.
    const key = draftKeys()[0] ?? "";
    const stored = JSON.parse(globalThis.sessionStorage?.getItem(key) ?? "{}") as {
      values: Record<string, unknown>;
    };
    stored.values["/secret"] = "hunter2";
    globalThis.sessionStorage?.setItem(key, JSON.stringify(stored));

    unmount(entry);
    const second = await mount(PASSWORD_SPEC);
    expect(
      await waitFor(() => second.container.querySelector("input[name='draft-secret']") !== null),
    ).toBe(true);
    expect(
      await waitFor(() => fieldValue(second.container, "input[name='draft-name']") === "Grace"),
    ).toBe(true);
    expect(fieldValue(second.container, "input[name='draft-secret']")).toBe("");
  });

  it("does not resurrect the draft after success (Raw toggle + new host)", async () => {
    const entry = await mountForm();
    await setFieldValue(entry.container, "input[name='draft-name']", "Grace");
    expect(await waitFor(() => draftKeys().length === 1)).toBe(true);

    await act(async () => {
      [...entry.container.querySelectorAll<HTMLElement>("button")]
        .find((button) => button.textContent === "Send")
        ?.click();
    });
    expect(await waitFor(() => appendedCount === 1)).toBe(true);
    await rerender(entry, FORM_SPEC, "complete");
    expect(await waitFor(() => draftKeys().length === 0)).toBe(true);

    // Raw -> UI remounts the provider over the SAME submitted entry: the
    // save effect must not write the cleared draft back.
    const clickByText = async (label: string): Promise<void> => {
      await act(async () => {
        [...entry.container.querySelectorAll<HTMLElement>("button")]
          .find((button) => button.textContent === label)
          ?.click();
      });
    };
    await clickByText("Raw");
    await clickByText("UI");
    expect(
      await waitFor(() => fieldValue(entry.container, "input[name='draft-name']") === "Grace"),
    ).toBe(true);
    expect(draftKeys()).toHaveLength(0);

    // A new host after reload: no draft, and no LRU receipt either (the
    // submitted receipt stays host-scoped even though drafts are not).
    unmount(entry);
    const second = await mountForm();
    expect(fieldValue(second.container, "input[name='draft-name']")).toBe("");
    expect(second.container.textContent).not.toContain("Added to conversation");
  });

  it("shows the ChoiceCard receipt only after the reply confirms", async () => {
    const entry = await mount(CHOICE_SPEC);
    const optionButton = (): HTMLElement | undefined =>
      [...entry.container.querySelectorAll<HTMLElement>("button")].find(
        (button) => button.textContent === "A",
      );
    expect(await waitFor(() => optionButton() !== undefined)).toBe(true);
    await act(async () => {
      optionButton()?.click();
    });
    await act(async () => {
      [...entry.container.querySelectorAll<HTMLElement>("button")]
        .find((button) => button.textContent === "Send")
        ?.click();
    });
    expect(await waitFor(() => appendedCount === 1)).toBe(true);
    // Appended but not confirmed: controls lock, receipt stays hidden.
    expect(optionButton()?.hasAttribute("disabled")).toBe(true);
    expect(entry.container.querySelector("[data-genui-receipt]")).toBeNull();

    await rerender(entry, CHOICE_SPEC, "complete");
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-receipt]") !== null),
    ).toBe(true);
  });

  it("unlocks the form after a cancelled turn and keeps the draft", async () => {
    const entry = await mount(CHOICE_SPEC);
    const optionButton = (): HTMLElement | undefined =>
      [...entry.container.querySelectorAll<HTMLElement>("button")].find(
        (button) => button.textContent === "A",
      );
    expect(await waitFor(() => optionButton() !== undefined)).toBe(true);
    await act(async () => {
      optionButton()?.click();
    });
    await act(async () => {
      [...entry.container.querySelectorAll<HTMLElement>("button")]
        .find((button) => button.textContent === "Send")
        ?.click();
    });
    expect(await waitFor(() => appendedCount === 1)).toBe(true);
    expect(optionButton()?.hasAttribute("disabled")).toBe(true);

    await rerender(entry, CHOICE_SPEC, "cancelled");
    // Turn ended without an answer: editable again, no receipt, draft kept.
    expect(await waitFor(() => optionButton()?.hasAttribute("disabled") === false)).toBe(true);
    expect(entry.container.querySelector("[data-genui-receipt]")).toBeNull();
    expect(draftKeys()).toHaveLength(1);
  });

  it("shows the combined receipt once for a multi-question form", async () => {
    const entry = await mount(TWO_CHOICE_SPEC);
    const optionButton = (label: string): HTMLElement | undefined =>
      [...entry.container.querySelectorAll<HTMLElement>("button")].find(
        (button) => button.textContent === label,
      );
    expect(await waitFor(() => optionButton("A") !== undefined)).toBe(true);
    await act(async () => {
      optionButton("A")?.click();
      optionButton("C")?.click();
    });
    await act(async () => {
      [...entry.container.querySelectorAll<HTMLElement>("button")]
        .find((button) => button.textContent === "Send")
        ?.click();
    });
    expect(await waitFor(() => appendedCount === 1)).toBe(true);
    await rerender(entry, TWO_CHOICE_SPEC, "complete");
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-receipt]") !== null),
    ).toBe(true);
    // One combined receipt in the fence footer - not one per card.
    expect(entry.container.querySelectorAll("[data-genui-receipt]")).toHaveLength(1);
  });
});
