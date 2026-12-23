/**
 * `useOpenChatProbes` invalidation contract.
 *
 * A metadata invalidation must CLEAR the hook's local probe copies before
 * re-probing: otherwise a consumer keeps rendering a stale scope (the old
 * project of a chat) until the new request happens to resolve. The observable
 * proof uses a second request that deliberately never resolves - a hook that
 * kept its copy would still show the old verdict.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { useOpenChatProbes } = await import("@web/features/workspace/state/useOpenChatProbes.ts");
const { invalidateConversationMeta } = await import("@web/features/chat/state/conversationMeta.ts");

function row(id: string): Response {
  return new Response(
    JSON.stringify({
      id,
      title: id,
      status: "regular",
      engine: "direct",
      workspaceMode: "project",
      workspaceFolderId: "folder-a",
      opencodeAgent: null,
      opencodeModel: null,
      opencodeVariant: null,
      opencodeAutoApprove: false,
      createdAt: "",
      updatedAt: "",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function ProbeView() {
  const { probes, failedRefs, retry } = useOpenChatProbes(["a"]);
  const status = probes.a?.status ?? "none";
  const folder = probes.a?.status === "exists" ? probes.a.data.workspaceFolderId : null;
  return (
    <div
      data-testid="probe"
      data-status={status}
      data-folder={folder ?? ""}
      data-failed={String(failedRefs.length > 0)}
      data-retry={typeof retry === "function" ? "yes" : "no"}
    />
  );
}

let container: HTMLElement;
let root: Root;

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<ProbeView />);
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function probe(): HTMLElement {
  return container.querySelector<HTMLElement>('[data-testid="probe"]')!;
}

const realFetch = globalThis.fetch;

beforeEach(() => {
  invalidateConversationMeta();
  globalThis.fetch = (async () => row("a")) as unknown as typeof fetch;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = realFetch;
  invalidateConversationMeta();
});

describe("useOpenChatProbes invalidation", () => {
  it("clears the local copy on invalidation instead of rendering the stale scope", async () => {
    mount();
    await settle();
    expect(probe().getAttribute("data-status")).toBe("exists");
    expect(probe().getAttribute("data-folder")).toBe("folder-a");

    // The re-probe is held forever: only a CLEARED local copy can read "none".
    let release: ((response: Response) => void) | null = null;
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        release = resolve;
      })) as unknown as typeof fetch;

    act(() => invalidateConversationMeta());
    await settle();
    expect(probe().getAttribute("data-status")).toBe("none");

    // And the held request still lands in the hook once it resolves.
    await act(async () => {
      release?.(row("a"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(probe().getAttribute("data-status")).toBe("exists");
  });
});
