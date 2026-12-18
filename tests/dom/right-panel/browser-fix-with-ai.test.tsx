/**
 * Fix with AI, dispatch side (P3b slice 3): the e84e5c9 one-shot guard.
 *
 * The hook runs against a real assistant-ui runtime (the same external-store
 * runtime the Direct and OpenCode hosts provide), so the test proves the
 * contract rather than the wiring: two clicks in the SAME tick send one
 * message, a repeated click after the render is still refused, a new error
 * re-arms it, and the gates (running / offline / no runtime) disable it.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { buildBrowserFixPrompt, useOneShotSend } from "@web/features/right-panel/browser/fixWithAi";
import { useAvailabilityStore } from "@web/features/availability/availabilityStore";

const sent: string[] = [];

function textOf(message: { content: readonly { type: string; text?: string }[] }): string {
  return message.content.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("");
}

function FixButton({ error }: { error: string }) {
  const fix = useOneShotSend();
  const prompt = buildBrowserFixPrompt({
    error,
    url: "https://a.example/",
    tabTitle: "A",
  });
  return (
    <button
      type="button"
      data-testid="fix"
      data-sent={fix.sentKey === error ? "true" : undefined}
      data-has-send={fix.send ? "true" : undefined}
      disabled={fix.disabled}
      onClick={() => fix.send?.(prompt, error)}
    >
      fix
    </button>
  );
}

function Harness({ error, isRunning = false }: { error: string; isRunning?: boolean }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [],
    isRunning,
    onNew: async (message) => {
      sent.push(textOf(message));
    },
    convertMessage: (message) => message,
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <FixButton error={error} />
    </AssistantRuntimeProvider>
  );
}

let container: HTMLElement;
let root: Root;

function mount(element: ReactElement): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(element);
  });
}

function rerender(element: ReactElement): void {
  act(() => root.render(element));
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function button(): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>('[data-testid="fix"]')!;
}

function click(): void {
  act(() => button().dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

/** Two clicks with no render in between: the same-tick duplicate case. */
function doubleClick(): void {
  act(() => {
    button().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    button().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(() => {
  sent.length = 0;
  useAvailabilityStore.setState({ status: "online" });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
});

describe("duplicate-send guard", () => {
  it("sends once for two clicks in the same tick", async () => {
    mount(<Harness error="boom" />);
    await settle();
    doubleClick();
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("boom");
  });

  it("stays refused for the same error and re-arms for a new one", async () => {
    mount(<Harness error="first" />);
    await settle();
    click();
    await settle();
    click();
    await settle();
    expect(sent).toHaveLength(1);

    rerender(<Harness error="second" />);
    await settle();
    click();
    await settle();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("second");
  });
});

describe("gates", () => {
  it("is disabled while the thread is running", async () => {
    mount(<Harness error="boom" isRunning />);
    await settle();
    expect(button().disabled).toBe(true);
    click();
    await settle();
    expect(sent).toHaveLength(0);
  });

  it("is disabled while the app is offline", async () => {
    useAvailabilityStore.setState({ status: "offline" });
    mount(<Harness error="boom" />);
    await settle();
    expect(button().disabled).toBe(true);
    click();
    await settle();
    expect(sent).toHaveLength(0);
  });

  it("has no send action with no runtime in context (hoisted panel)", async () => {
    mount(<FixButton error="boom" />);
    await settle();
    // Exactly the Mermaid contract: the action is omitted, not just disabled.
    expect(button().getAttribute("data-has-send")).toBeNull();
    click();
    await settle();
    expect(sent).toHaveLength(0);
  });
});
