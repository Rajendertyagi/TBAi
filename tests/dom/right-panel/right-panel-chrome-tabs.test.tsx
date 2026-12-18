/**
 * Workbench tab strip: activating a Browser tab that has a native identity
 * tells the backend which tab to stream, while Artifact and blank tabs stay
 * local-only. The local switch is optimistic - it never waits for the backend
 * - and a failed select triggers a scoped re-read of the live tab list, so the
 * strip cannot stay optimistically wrong.
 *
 * RightPanelChrome, the stores and the API helpers are real; only `fetch` is
 * stubbed at the transport boundary.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ActiveWorkbenchScope } from "@web/features/right-panel/state/useActiveWorkbenchScope";

const { RightPanelChrome } = await import(
  "@web/features/right-panel/components/RightPanelChrome.tsx"
);
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");

const projectA = { kind: "project", folderId: "folder-a" } as const;
const projectKey = "project:folder-a";
const scope: ActiveWorkbenchScope = {
  kind: "project",
  ref: projectA,
  folderId: "folder-a",
  name: "Project A",
  color: null,
};

const SELECT_PATH = "/api/workbench/browser/tabs/select";
const LIST_PATH = "/api/workbench/browser/tabs";

interface FetchCall {
  url: string;
  init?: RequestInit;
}

let fetchCalls: FetchCall[] = [];
/** Overrides the select answer; null resolves a plain `{ tabs: [] }`. */
let selectResponse: (() => Promise<Response>) | null = null;
/** Overrides the scoped list answer; null resolves a plain `{ tabs: [] }`. */
let listResponse: (() => Promise<Response>) | null = null;
const originalFetch = globalThis.fetch;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubFetch(): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchCalls.push({ url, init });
    if (url === SELECT_PATH && selectResponse) return selectResponse();
    if (url.startsWith(`${LIST_PATH}?`) && listResponse) return listResponse();
    return Promise.resolve(json({ tabs: [] }));
  }) as typeof fetch;
}

function callsTo(path: string): FetchCall[] {
  return fetchCalls.filter((call) => call.url === path);
}

function listCalls(): FetchCall[] {
  return fetchCalls.filter((call) => call.url.startsWith(`${LIST_PATH}?`));
}

function bodyOf(call: FetchCall | undefined): Record<string, unknown> {
  return call?.init?.body ? (JSON.parse(String(call.init.body)) as Record<string, unknown>) : {};
}

let container: HTMLElement;
let root: Root | null = null;
let tabA = "";
let tabB = "";
let artifact = "";
let blank = "";

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<RightPanelChrome scope={scope} pinned={false} />);
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function tabButton(tabId: string): HTMLElement {
  return container.querySelector<HTMLElement>(`[data-tab-id="${tabId}"] [role="tab"]`)!;
}

function clickTab(tabId: string): void {
  act(() => tabButton(tabId).dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

function press(key: string): void {
  const tablist = container.querySelector<HTMLElement>('[role="tablist"]')!;
  act(() => tablist.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
}

function activeTabId(): string | null {
  return useRightPanelStore.getState().scopes[projectKey]?.activeTabId ?? null;
}

beforeEach(() => {
  fetchCalls = [];
  selectResponse = null;
  listResponse = null;
  stubFetch();
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null, artifactView: "visual" });
  const store = useRightPanelStore.getState();
  tabA = store.openBrowserTab(projectA, {
    url: "https://a.example/",
    agentBrowserTabRef: "target-a",
  })!;
  blank = store.openBrowserTab(projectA, { url: "" })!;
  artifact = store.openArtifactTab(projectA, {
    conversationId: "conv-1",
    messageId: "msg-1",
    partId: "part-1",
  });
  // Last opened is active: tabB starts as the shown tab.
  tabB = store.openBrowserTab(projectA, {
    url: "https://b.example/",
    agentBrowserTabRef: "target-b",
  })!;
  mount();
});

afterEach(() => {
  if (root) act(() => root.unmount());
  root = null;
  container?.remove();
  globalThis.fetch = originalFetch;
});

describe("activating a workbench tab", () => {
  it("selects the native tab optimistically, before the backend answers", async () => {
    let resolveSelect!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveSelect = resolve;
    });
    selectResponse = () => pending;

    clickTab(tabA);

    // The local switch is instant: it is not waiting for the select answer.
    expect(activeTabId()).toBe(tabA);
    expect(callsTo(SELECT_PATH)).toHaveLength(1);
    expect(bodyOf(callsTo(SELECT_PATH)[0])).toEqual({ ref: projectA, targetId: "target-a" });

    await act(async () => {
      resolveSelect(json({ tabs: [] }));
      await pending;
    });
  });

  it("sends nothing for an Artifact tab or a blank Browser tab", async () => {
    clickTab(artifact);
    expect(activeTabId()).toBe(artifact);
    clickTab(blank);
    expect(activeTabId()).toBe(blank);
    expect(callsTo(SELECT_PATH)).toHaveLength(0);
  });

  it("selects the Home/End target through the keyboard path too", async () => {
    press("Home");
    expect(activeTabId()).toBe(tabA);
    press("End");
    expect(activeTabId()).toBe(tabB);

    const targets = callsTo(SELECT_PATH).map((call) => bodyOf(call).targetId);
    expect(targets).toEqual(["target-a", "target-b"]);
  });

  it("resyncs the strip from the scoped live list when select fails", async () => {
    selectResponse = () => Promise.resolve(json({ error: "browser_tab_not_found" }, 404));
    listResponse = () =>
      Promise.resolve(
        json({
          tabs: [
            { targetId: "target-b", url: "https://b.example/", active: true },
            { targetId: "target-a", url: "https://a.example/", active: false },
          ],
        }),
      );

    clickTab(tabA);
    await settle();

    // The refused select triggers one scoped re-read ...
    const reads = listCalls();
    expect(reads).toHaveLength(1);
    expect(reads[0]!.url).toBe(`${LIST_PATH}?scopeKey=${encodeURIComponent(projectKey)}`);
    // ... and the native active tab is authoritative: the optimistic switch
    // is corrected back to tabB.
    expect(activeTabId()).toBe(tabB);
  });

  it("keeps the optimistic switch when the resync read fails too", async () => {
    selectResponse = () => Promise.resolve(json({ error: "browser_tab_not_found" }, 404));
    listResponse = () => Promise.resolve(json({ error: "browser_daemon_gone" }, 502));

    clickTab(tabA);
    await settle();

    expect(listCalls()).toHaveLength(1);
    // A failed read is not "no tabs": nothing is synced away.
    expect(activeTabId()).toBe(tabA);
  });
});
