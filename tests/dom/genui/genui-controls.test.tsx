/**
 * Phase 4A: local interactivity of the standard controls through the real
 * GenUI surface (MarkdownText -> fence -> json-render -> shadcn).
 *
 * Every case proves a LOCAL state update and its dependent effect. Nothing
 * here may reach the server or the AI: the runtime's send counter is asserted
 * to stay zero.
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

let sendCount = 0;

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

function Scene({ text, running = false }: { text: string; running?: boolean }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_controls",
        role: "assistant",
        status: running ? { type: "running" } : { type: "complete", reason: "stop" },
        content: [
          { type: "text", text, status: running ? { type: "running" } : { type: "complete" } },
        ],
      },
    ],
    isRunning: running,
    convertMessage: (message) => message,
    onNew: async () => {
      sendCount += 1;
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
  sendCount = 0;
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

async function mountText(text: string, running = false): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene text={text} running={running} />);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

/** Re-renders one mounted scene (streaming patches arrive this way). */
async function rerender(entry: Mounted, text: string, running = false): Promise<void> {
  await act(async () => {
    entry.root.render(<Scene text={text} running={running} />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

type ElementMap = Record<string, Record<string, unknown>>;

/** A spec fence from elements and optional state (root is always `main`). */
function fence(elements: ElementMap, state?: Record<string, unknown>): string {
  const lines = ['{"op":"add","path":"/root","value":"main"}'];
  for (const [key, value] of Object.entries(elements)) {
    lines.push(`{"op":"add","path":"/elements/${key}","value":${JSON.stringify(value)}}`);
  }
  if (state !== undefined) {
    lines.push(`{"op":"add","path":"/state","value":${JSON.stringify(state)}}`);
  }
  return ["```spec", ...lines, "```"].join("\n");
}

function element(type: string, props: Record<string, unknown> = {}, children: string[] = []) {
  return { type, props, children };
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

function byRole(container: HTMLElement, role: string, name?: RegExp): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(`[role="${role}"]`)].filter(
    (element) => name === undefined || name.test(element.textContent ?? ""),
  );
}

/** The echo element's exact text: a Text with variant "code" renders <code>. */
function echoText(container: HTMLElement): string | null {
  return container.querySelector("code")?.textContent ?? null;
}

function byText(container: HTMLElement, text: string): HTMLElement | null {
  const candidates = [
    ...container.querySelectorAll<HTMLElement>("button, [role='tab'], [role='radio']"),
  ];
  return candidates.find((candidate) => candidate.textContent?.trim() === text) ?? null;
}

describe("GenUI local controls (Phase 4A)", () => {
  it("two-way binds Input and Textarea through one state path", async () => {
    const entry = await mountText(
      fence({
        main: element("Stack", {}, ["input", "area", "echo"]),
        input: element("Input", {
          value: { $bindState: "/name" },
          label: "Name",
          name: "text-input",
        }),
        area: element("Textarea", {
          value: { $bindState: "/name" },
          label: "Area",
          name: "text-area",
        }),
        echo: element("Text", { text: { $state: "/name" }, variant: "code" }),
      }),
    );
    expect(
      await waitFor(() => entry.container.querySelector("input[name='text-input']") !== null),
    ).toBe(true);
    await act(async () => {
      setInputValue(
        entry.container.querySelector<HTMLInputElement>("input[name='text-input']")!,
        "Grace",
      );
    });
    expect(
      await waitFor(
        () =>
          entry.container.querySelector<HTMLTextAreaElement>("textarea[name='text-area']")
            ?.value === "Grace",
      ),
    ).toBe(true);
    expect(echoText(entry.container)).toBe("Grace");

    // The reverse direction: a Textarea write reaches the Input.
    await act(async () => {
      setInputValue(
        entry.container.querySelector<HTMLTextAreaElement>("textarea[name='text-area']")!,
        "Ada",
      );
    });
    expect(
      await waitFor(
        () =>
          entry.container.querySelector<HTMLInputElement>("input[name='text-input']")?.value ===
          "Ada",
      ),
    ).toBe(true);
    expect(echoText(entry.container)).toBe("Ada");
    expect(sendCount).toBe(0);
  }, 180000);

  it("two-way binds Checkbox and Switch through one path, driving visibility", async () => {
    const entry = await mountText(
      fence({
        main: element("Stack", {}, ["check", "sw", "badge"]),
        check: element("Checkbox", {
          checked: { $bindState: "/agree" },
          label: "Agree",
          name: "agree",
        }),
        sw: element("Switch", {
          checked: { $bindState: "/agree" },
          label: "Switch",
          name: "agree-switch",
        }),
        badge: { ...element("Badge", { text: "agreed" }), visible: { $state: "/agree", eq: true } },
      }),
    );
    expect(await waitFor(() => byRole(entry.container, "checkbox").length === 1)).toBe(true);
    expect(byRole(entry.container, "switch")[0]?.getAttribute("aria-checked")).toBe("false");
    expect(entry.container.textContent).not.toContain("agreed");
    await act(async () => {
      byRole(entry.container, "checkbox")[0]?.click();
    });
    expect(
      await waitFor(
        () => byRole(entry.container, "switch")[0]?.getAttribute("aria-checked") === "true",
      ),
    ).toBe(true);
    expect(await waitFor(() => (entry.container.textContent ?? "").includes("agreed"))).toBe(true);
    expect(sendCount).toBe(0);
  }, 180000);

  it("binds Radio options to state", async () => {
    const entry = await mountText(
      fence({
        main: element("Stack", {}, ["radio", "echo"]),
        radio: element("Radio", {
          options: ["alpha", "beta"],
          value: { $bindState: "/choice" },
          label: "Pick",
          name: "choice",
        }),
        echo: element("Text", { text: { $state: "/choice" }, variant: "code" }),
      }),
    );
    expect(await waitFor(() => byRole(entry.container, "radio").length === 2)).toBe(true);
    // Items render in options order: index 1 is "beta".
    await act(async () => {
      byRole(entry.container, "radio")[1]?.click();
    });
    // The echo element's exact content (it mounts empty), plus the radio's own
    // checked state - the option label alone satisfied the old assertion.
    expect(await waitFor(() => echoText(entry.container) === "beta")).toBe(true);
    expect(byRole(entry.container, "radio")[1]?.getAttribute("aria-checked")).toBe("true");
    expect(sendCount).toBe(0);
  }, 180000);

  it("binds Slider to a numeric state path", async () => {
    const entry = await mountText(
      fence({
        main: element("Stack", {}, ["slider", "text"]),
        slider: element("Slider", {
          value: { $bindState: "/level" },
          min: 0,
          max: 10,
          step: 1,
          label: "Level",
        }),
        text: element("Text", { text: { $state: "/level" }, variant: "code" }),
      }),
    );
    expect(await waitFor(() => byRole(entry.container, "slider").length === 1)).toBe(true);
    const thumb = byRole(entry.container, "slider")[0]!;
    await act(async () => {
      thumb.focus();
      thumb.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    // Exact: "1", never "10".
    expect(await waitFor(() => echoText(entry.container) === "1")).toBe(true);
    expect(sendCount).toBe(0);
  }, 180000);

  it("keeps Tabs, Toggle and ToggleGroup state local", async () => {
    const entry = await mountText(
      fence({
        main: element("Stack", {}, ["tabs", "panel", "toggle", "group", "echo"]),
        tabs: element("Tabs", {
          tabs: [
            { label: "One", value: "one" },
            { label: "Two", value: "two" },
          ],
          value: { $bindState: "/tab" },
          defaultValue: "one",
        }),
        panel: {
          ...element("Text", { text: "panel-two" }),
          visible: { $state: "/tab", eq: "two" },
        },
        toggle: element("Toggle", { label: "Flag", pressed: { $bindState: "/on" } }),
        group: element("ToggleGroup", {
          items: [
            { label: "X", value: "x" },
            { label: "Y", value: "y" },
          ],
          value: { $bindState: "/group" },
        }),
        echo: element("Text", { text: { $state: "/group" }, variant: "code" }),
      }),
    );
    expect(await waitFor(() => byRole(entry.container, "tab").length === 2)).toBe(true);
    expect(entry.container.textContent).not.toContain("panel-two");
    await act(async () => {
      const tab = byText(entry.container, "Two");
      // Radix Tabs activates on mousedown (automatic activation).
      tab?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      tab?.click();
    });
    expect(await waitFor(() => (entry.container.textContent ?? "").includes("panel-two"))).toBe(
      true,
    );

    const toggle = byText(entry.container, "Flag");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      toggle?.click();
    });
    expect(
      await waitFor(() => byText(entry.container, "Flag")?.getAttribute("aria-pressed") === "true"),
    ).toBe(true);

    await act(async () => {
      byText(entry.container, "Y")?.click();
    });
    // Exact echo content: a bare "y" would also match "yes" or a label.
    expect(await waitFor(() => echoText(entry.container) === "y")).toBe(true);
    expect(sendCount).toBe(0);
  }, 180000);

  it("renders repeated rows and applies pushState/removeState locally", async () => {
    const entry = await mountText(
      fence(
        {
          main: element("Stack", {}, ["rows", "add", "remove"]),
          rows: {
            ...element("Stack", {}, ["row-input"]),
            repeat: { statePath: "/rows", key: "id" },
          },
          "row-input": element("Input", {
            value: { $bindItem: "name" },
            label: "Row",
            name: "row-input",
          }),
          add: {
            ...element("Button", { label: "Add", variant: "outline" }),
            on: {
              press: {
                action: "pushState",
                params: { statePath: "/rows", value: { id: "r3", name: "third" } },
              },
            },
          },
          remove: {
            ...element("Button", { label: "Remove", variant: "outline" }),
            on: { press: { action: "removeState", params: { statePath: "/rows", index: 0 } } },
          },
        },
        {
          rows: [
            { id: "r1", name: "one" },
            { id: "r2", name: "two" },
          ],
        },
      ),
    );
    const rowValues = () =>
      [...entry.container.querySelectorAll<HTMLInputElement>("input[name='row-input']")].map(
        (input) => input.value,
      );
    expect(await waitFor(() => rowValues().length === 2)).toBe(true);
    expect(rowValues()).toEqual(["one", "two"]);

    await act(async () => {
      byText(entry.container, "Add")?.click();
    });
    expect(await waitFor(() => rowValues().length === 3)).toBe(true);

    await act(async () => {
      byText(entry.container, "Remove")?.click();
    });
    expect(await waitFor(() => rowValues().length === 2)).toBe(true);
    expect(rowValues()).toEqual(["two", "third"]);
    expect(sendCount).toBe(0);
  }, 180000);

  it("shows inline validation feedback from the standard checks", async () => {
    const entry = await mountText(
      fence({
        main: element("Stack", {}, ["email"]),
        email: element("Input", {
          value: { $bindState: "/email" },
          label: "Email",
          name: "email-input",
          validateOn: "change",
          checks: [{ type: "required", message: "Email is required" }],
        }),
      }),
    );
    expect(
      await waitFor(() => entry.container.querySelector("input[name='email-input']") !== null),
    ).toBe(true);
    await act(async () => {
      setInputValue(
        entry.container.querySelector<HTMLInputElement>("input[name='email-input']")!,
        "x",
      );
      setInputValue(
        entry.container.querySelector<HTMLInputElement>("input[name='email-input']")!,
        "",
      );
    });
    expect(
      await waitFor(() => (entry.container.textContent ?? "").includes("Email is required")),
    ).toBe(true);
    await act(async () => {
      setInputValue(
        entry.container.querySelector<HTMLInputElement>("input[name='email-input']")!,
        "a@b.c",
      );
    });
    expect(
      await waitFor(() => !(entry.container.textContent ?? "").includes("Email is required")),
    ).toBe(true);
  }, 180000);

  it("binds Select to state", async () => {
    const entry = await mountText(
      fence({
        main: element("Stack", {}, ["select", "echo"]),
        select: element("Select", {
          options: ["alpha", "beta"],
          value: { $bindState: "/picked" },
          label: "Pick",
          name: "picked",
        }),
        echo: element("Text", { text: { $state: "/picked" }, variant: "code" }),
      }),
    );
    expect(await waitFor(() => byRole(entry.container, "combobox").length === 1)).toBe(true);
    await act(async () => {
      const trigger = byRole(entry.container, "combobox")[0]!;
      trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      trigger.click();
    });
    const option = await (async () => {
      await waitFor(() => byRole(document.body, "option").length > 0);
      return byRole(document.body, "option", /beta/)[0];
    })();
    expect(option).toBeDefined();
    await act(async () => {
      option?.click();
    });
    // Exact echo content, not the trigger's own label.
    expect(await waitFor(() => echoText(entry.container) === "beta")).toBe(true);
    expect(sendCount).toBe(0);
  }, 180000);

  it("runs the local validateForm action", async () => {
    const entry = await mountText(
      fence({
        main: element("Stack", {}, ["email", "submit"]),
        email: element("Input", {
          value: { $bindState: "/email" },
          label: "Email",
          name: "email-input",
          checks: [{ type: "required", message: "Email is required" }],
        }),
        submit: {
          ...element("Button", { label: "Validate", variant: "outline" }),
          on: { press: { action: "validateForm" } },
        },
      }),
    );
    expect(await waitFor(() => byText(entry.container, "Validate") !== null)).toBe(true);
    await act(async () => {
      byText(entry.container, "Validate")?.click();
    });
    expect(
      await waitFor(() => (entry.container.textContent ?? "").includes("Email is required")),
    ).toBe(true);
    // Still local: nothing was sent.
    expect(sendCount).toBe(0);
  }, 180000);

  it("has no reply path: a pressed button never sends a message", async () => {
    const entry = await mountText(
      fence({
        main: element("Stack", {}, ["press", "badge"]),
        press: {
          ...element("Button", { label: "Press", variant: "outline" }),
          // A real local action, so the send counter is meaningful.
          on: { press: { action: "setState", params: { statePath: "/pressed", value: true } } },
        },
        badge: {
          ...element("Badge", { text: "pressed" }),
          visible: { $state: "/pressed", eq: true },
        },
      }),
    );
    expect(await waitFor(() => byText(entry.container, "Press") !== null)).toBe(true);
    await act(async () => {
      byText(entry.container, "Press")?.click();
    });
    // The action really ran (the badge appeared)...
    expect(await waitFor(() => (entry.container.textContent ?? "").includes("pressed"))).toBe(true);
    // ...and nothing was sent.
    expect(sendCount).toBe(0);
  }, 180000);

  it("preserves an edited value across streaming patches", async () => {
    const open = [
      "```spec",
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Stack","props":{},"children":["field"]}}',
      '{"op":"add","path":"/elements/field","value":{"type":"Input","props":{"label":"Name","name":"stream-input","value":{"$bindState":"/name"}},"children":[]}}',
      '{"op":"add","path":"/state","value":{"name":"Ada"}}',
    ].join("\n"); // no closing fence: still streaming
    const entry = await mountText(open, true);
    expect(
      await waitFor(() => entry.container.querySelector("input[name='stream-input']") !== null),
    ).toBe(true);
    expect(
      await waitFor(
        () =>
          entry.container.querySelector<HTMLInputElement>("input[name='stream-input']")?.value ===
          "Ada",
      ),
    ).toBe(true);

    await act(async () => {
      setInputValue(
        entry.container.querySelector<HTMLInputElement>("input[name='stream-input']")!,
        "Grace",
      );
    });

    // More patches arrive, including a later /state default for the same path.
    await rerender(
      entry,
      `${open}\n{"op":"add","path":"/elements/extra","value":{"type":"Text","props":{}}}\n{"op":"replace","path":"/state/name","value":"Changed"}`,
      true,
    );
    expect(await waitFor(() => (entry.container.textContent ?? "").length > 0)).toBe(true);
    // The user's edit survives both the growing spec and the later default.
    expect(
      entry.container.querySelector<HTMLInputElement>("input[name='stream-input']")?.value,
    ).toBe("Grace");
  }, 180000);
});
