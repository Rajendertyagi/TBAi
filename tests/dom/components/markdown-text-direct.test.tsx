/**
 * The direct substrate: core `<Streamdown>` rendered by `MarkdownText`.
 *
 * These cases assert what the direct path owns and the wrapper used to:
 * liveness props instead of a `mode` flip, `data-status`, the D6 harden
 * override, the in-page footnote handler, and `useDeferredValue` text.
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
import {
  MarkdownText,
  resolveFragmentTarget,
} from "@web/components/assistant-ui/elements/markdown-text.tsx";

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
  status = "complete",
}: {
  text: string;
  status?: "running" | "complete" | "incomplete";
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_direct_substrate",
        role: "assistant",
        status:
          status === "running"
            ? { type: "running" }
            : status === "incomplete"
              ? { type: "incomplete", reason: "cancelled" }
              : { type: "complete", reason: "stop" },
        content: [{ type: "text", text }],
      },
    ],
    isRunning: status === "running",
    convertMessage: (message) => message,
    onNew: async () => {},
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
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

async function waitFor(predicate: () => boolean, budgetMs = 15000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  return predicate();
}

async function mountText(
  text: string,
  status: "running" | "complete" | "incomplete" = "complete",
): Promise<
  Mounted & {
    render(next: { text: string; status?: "running" | "complete" | "incomplete" }): Promise<void>;
  }
> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene text={text} status={status} />);
  });
  const entry = {
    root,
    container,
    async render(next: { text: string; status?: "running" | "complete" | "incomplete" }) {
      await act(async () => {
        root.render(<Scene text={next.text} status={next.status ?? "complete"} />);
      });
    },
  };
  mounted.push(entry);
  return entry;
}

function markdownRoot(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>(".aui-md");
  if (!element) throw new Error("missing .aui-md root");
  return element;
}

describe("direct Streamdown substrate", () => {
  it("reports the real part status and repairs only while running", async () => {
    const entry = await mountText("hello **world**", "complete");
    expect(markdownRoot(entry.container).getAttribute("data-status")).toBe("complete");

    await entry.render({ text: "hello **world**", status: "running" });
    expect(markdownRoot(entry.container).getAttribute("data-status")).toBe("running");
    // isAnimating follows the running part: animated text markers appear only
    // while running (the wrapper's isAnimating wiring, now ours).
    expect(await waitFor(() => entry.container.querySelector("[data-sd-animate]") !== null)).toBe(
      true,
    );

    await entry.render({ text: "hello **world**", status: "complete" });
    expect(markdownRoot(entry.container).getAttribute("data-status")).toBe("complete");
  }, 30000);

  it("does not repair a terminal incomplete part (only running text is repaired)", async () => {
    // An unterminated bold marker is the observable: repaired, it becomes a
    // <strong> element and the asterisks leave the text; unrepaired, they stay.
    const unterminated = "hello **wor";
    const incomplete = await mountText(unterminated, "incomplete");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(markdownRoot(incomplete.container).getAttribute("data-status")).toBe("incomplete");
    expect(incomplete.container.textContent).toContain("**wor");

    const running = await mountText(unterminated, "running");
    expect(await waitFor(() => !(running.container.textContent ?? "").includes("**"))).toBe(true);
    expect(running.container.textContent).not.toContain("**");
  }, 30000);

  it("applies the D6 harden override to protocols the default allows", async () => {
    // `tel:` survives Streamdown's own sanitize schema (it adds tel), so a
    // blocked tel link is proof the narrowed harden policy is the one applied.
    const entry = await mountText("[call](tel:+15551234)");
    expect(await waitFor(() => entry.container.textContent?.includes("call") ?? false)).toBe(true);
    expect(entry.container.querySelector('a[href^="tel:"]')).toBeNull();
  }, 30000);

  it("follows an in-page footnote link to its sanitized target without changing the URL", async () => {
    const entry = await mountText('[1](#note)\n\n<span id="note">the note</span>');
    const anchor = await (async () => {
      await waitFor(
        () =>
          entry.container.querySelector('a[href$="#note"], a[href$="user-content-note"]') !== null,
      );
      return entry.container.querySelector<HTMLAnchorElement>(
        'a[href$="#note"], a[href$="user-content-note"]',
      );
    })();
    expect(anchor).not.toBeNull();
    const target = [...entry.container.querySelectorAll("[id]")].find(
      (element) => element.id === "user-content-note",
    );
    expect(target).toBeDefined();
    const hashBefore = window.location.hash;

    act(() => anchor?.click());

    expect(document.activeElement?.id).toBe("user-content-note");
    expect(window.location.hash).toBe(hashBefore);
  }, 30000);

  it("prefers the sanitize-prefixed id over an exact match (documented precedence)", () => {
    const container = document.createElement("div");
    // DOM order puts the exact match FIRST: precedence must not be "first hit".
    container.innerHTML =
      '<span id="note">exact</span><span id="user-content-note">prefixed</span>';
    expect(resolveFragmentTarget(container, "note")?.id).toBe("user-content-note");
    // The prefixed form of the href resolves the same way.
    expect(resolveFragmentTarget(container, "user-content-note")?.id).toBe("user-content-note");
    // With only the exact target, it is the fallback.
    const exactOnly = document.createElement("div");
    exactOnly.innerHTML = '<span id="note">exact</span>';
    expect(resolveFragmentTarget(exactOnly, "note")?.id).toBe("note");
    // No target at all.
    expect(resolveFragmentTarget(document.createElement("div"), "note")).toBeNull();
  });

  it("denies remote, relative and data images while ordinary links still render", async () => {
    const entry = await mountText(
      [
        "![remote](https://evil.example/x.png)",
        "",
        "![relative](/local.png)",
        "",
        "![data](data:image/png;base64,iVBORw0KGgo=)",
        "",
        "[link](https://example.com/page)",
      ].join("\n"),
    );
    expect(await waitFor(() => entry.container.querySelector("a") !== null)).toBe(true);
    // Harden's image policy: no image element survives any of the three.
    expect(entry.container.querySelector("img")).toBeNull();
    // An ordinary https LINK is still an anchor: links keep the D6 routing
    // posture, only passive image fetches are denied.
    expect(entry.container.querySelector('a[href="https://example.com/page"]')).not.toBeNull();
  });

  it("renders deferred text once it settles", async () => {
    const entry = await mountText("first version");
    await entry.render({ text: "second version" });
    expect(
      await waitFor(() => entry.container.textContent?.includes("second version") ?? false),
    ).toBe(true);
    expect(entry.container.textContent).not.toContain("first version");
  }, 30000);
});
