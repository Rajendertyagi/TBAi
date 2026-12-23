/**
 * Workbench scope pruning authority: a project scope is removed ONLY on a
 * confirmed 404 from the folder registry. A closed folder (2xx, is_open = 0)
 * and a temporary failure (5xx/network) must keep the bucket and the pin.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  useRightPanelStore,
  type ScopeBucket,
} from "@web/features/right-panel/state/rightPanelStore";
import { useWorkbenchScopePruning } from "@web/features/right-panel/state/useActiveWorkbenchScope";

const bucket = (): ScopeBucket => ({ tabs: [], activeTabId: null });

function Probe() {
  useWorkbenchScopePruning();
  return <div />;
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;
const realFetch = globalThis.fetch;

const STATUS_BY_FOLDER: Record<string, number> = {
  closed: 200,
  deleted: 404,
  flaky: 500,
};

beforeEach(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [folder, status] of Object.entries(STATUS_BY_FOLDER)) {
      if (url.includes(`/api/folders/${folder}`)) {
        return new Response(status === 404 ? "missing" : "ok", { status });
      }
    }
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  useRightPanelStore.setState({
    scopes: {
      "project:closed": bucket(),
      "project:deleted": bucket(),
      "project:flaky": bucket(),
    },
    pinnedScopeRef: { kind: "project", folderId: "closed" },
  });

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<Probe />));
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  globalThis.fetch = realFetch;
});

describe("workbench project scope pruning", () => {
  it("keeps closed and temporarily-unavailable projects, prunes only confirmed deletion", async () => {
    // Longest retry chain for the 500 folder is 400 + 1000 + 2500 ms. A scope
    // created WHILE the sweep runs must survive: pruning is targeted per
    // confirmed id, never a snapshot of the ids known at sweep start.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    act(() =>
      useRightPanelStore.setState((current) => ({
        scopes: { ...current.scopes, "project:new": bucket() },
      })),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 4000));
    });
    const state = useRightPanelStore.getState();
    expect(state.scopes["project:closed"]).toBeDefined();
    expect(state.scopes["project:flaky"]).toBeDefined();
    expect(state.scopes["project:new"]).toBeDefined();
    expect(state.scopes["project:deleted"]).toBeUndefined();
    // The pin on the closed project survives.
    expect(state.pinnedScopeRef).toEqual({ kind: "project", folderId: "closed" });
  });
});
