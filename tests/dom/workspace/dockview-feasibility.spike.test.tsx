/**
 * P0 feasibility spike for the project-aware workspace plan (item 3):
 * dockview-react 8.9.1 can hold the center chat group beside a right tool
 * group, serialize/restore that layout while keeping a live chat host mounted,
 * and keeps chat focus/identity untouched while the tool group resizes/moves
 * and while a hoisted sibling RightPanel (outside Dockview) resizes/floats.
 *
 * happy-dom has no layout engine, so this suite asserts API/identity facts,
 * never pixels. Real geometry is deferred to the Playwright spec named in
 * docs/2026-12-17-workspace-p0-evidence.md.
 *
 * Resolving the real library: `dockview-react` is declared by
 * `web/package.json` and installed under `web/node_modules`, so the root test
 * project cannot resolve it as a bare specifier. Both imports below therefore
 * name the installed package's own entry FILES, as its package.json declares
 * them: the ESM value entry (`exports["."].import`, imported by path like
 * tests/e2e/streamdown-spike/entry.tsx does) and the declaration entry
 * (`types`). A relative import of the package DIRECTORY is what the repository's
 * no-orphan scanner cannot resolve - it resolves a specifier by appending known
 * extensions to the path and checking for a real file - so the entry files are
 * named instead. The rest of the surface this spike uses is declared below,
 * copied from the installed dockview-core 8.9.1 declarations - not guessed.
 * Everything here is exercised against the real library at runtime, so a
 * drifted declaration fails the test, not the compiler.
 */
import { describe, it, expect } from "bun:test";
import { act, useEffect, useState, useSyncExternalStore, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { PersistedLayout } from "@web/features/workspace/state/layoutPersistence";
import { DockviewReact as DockviewReactImpl } from "../../../web/node_modules/dockview-react/dist/package/main.esm.mjs";
import type { DockviewReact as DockviewReactDeclared } from "../../../web/node_modules/dockview-react/dist/cjs/index.d.ts";

/** The runtime bundle ships no declarations; bind it to the package's own. */
const DockviewReact: typeof DockviewReactDeclared = DockviewReactImpl;

// ── Declared mirror of the installed API surface (dockview-core 8.9.1) ──────
type SerializedDockview = PersistedLayout["layout"];
type Position = "top" | "bottom" | "left" | "right" | "center";

interface SizeEvent {
  readonly width?: number;
  readonly height?: number;
}

interface DockviewPanelApiLike {
  readonly isActive: boolean;
  setActive(): void;
  moveTo(options: {
    group?: DockviewGroupPanelLike;
    position?: Position;
    index?: number;
    skipSetActive?: boolean;
  }): void;
}

interface DockviewGroupPanelApiLike {
  readonly isActive: boolean;
  setSize(event: SizeEvent): void;
}

interface DockviewGroupPanelLike {
  readonly id: string;
  readonly api: DockviewGroupPanelApiLike;
  readonly panels: DockviewPanelLike[];
}

interface DockviewPanelLike {
  readonly id: string;
  readonly params: Record<string, unknown> | undefined;
  readonly group: DockviewGroupPanelLike;
  readonly api: DockviewPanelApiLike;
}

interface DockviewActivePanelChangeEventLike {
  readonly panel: DockviewPanelLike | undefined;
}

interface AddPanelOptionsLike {
  id: string;
  component: string;
  params?: Record<string, unknown>;
  position?: { direction: Exclude<Position, "center"> };
  inactive?: boolean;
}

interface DockviewApiLike {
  readonly panels: DockviewPanelLike[];
  readonly groups: DockviewGroupPanelLike[];
  readonly activePanel: DockviewPanelLike | undefined;
  readonly activeGroup: DockviewGroupPanelLike | undefined;
  getPanel(id: string): DockviewPanelLike | undefined;
  addPanel(options: AddPanelOptionsLike): DockviewPanelLike;
  toJSON(): SerializedDockview;
  fromJSON(data: SerializedDockview, options?: { reuseExistingPanels?: boolean }): void;
  onDidActivePanelChange(listener: (event: DockviewActivePanelChangeEventLike) => void): {
    dispose(): void;
  };
}

interface PanelParams {
  tabKey: string;
  contentType: "direct" | "tool";
}

// ── Harness ─────────────────────────────────────────────────────────────────

interface MountLog {
  mounts: number;
  unmounts: number;
}

interface ExternalStore<T> {
  get(): T;
  set(value: T): void;
  subscribe(listener: () => void): () => void;
}

/** Minimal external store with the same contract chatTabs exposes to React. */
function createExternalStore<T>(initial: T): ExternalStore<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

interface Hosts {
  components: Record<string, FunctionComponent<{ params: PanelParams }>>;
}

/**
 * Chat and tool panel hosts. The chat host counts real React mounts (effect
 * runs, not renders) and renders the chat-owned external store's active key,
 * so a remount or a foreign focus write would be observable.
 */
function createHosts(log: MountLog, chatActive: ExternalStore<string | undefined>): Hosts {
  function ChatHost(props: { params: PanelParams }) {
    useEffect(() => {
      log.mounts += 1;
      return () => {
        log.unmounts += 1;
      };
    }, []);
    const activeKey = useSyncExternalStore(chatActive.subscribe, chatActive.get);
    return (
      <div
        data-testid="chat-host"
        data-tab-key={props.params.tabKey}
        data-active-key={activeKey ?? ""}
      />
    );
  }
  function ToolHost(props: { params: PanelParams }) {
    return <div data-testid="tool-host" data-tab-key={props.params.tabKey} />;
  }
  return { components: { chat: ChatHost, tool: ToolHost } };
}

interface RenderedDockview {
  container: HTMLElement;
  root: Root;
  api(): DockviewApiLike;
  chatHost(): HTMLElement | null;
  unmount(): void;
}

function renderDockview(hosts: Hosts, onReady: (api: DockviewApiLike) => void): RenderedDockview {
  let readyApi: DockviewApiLike | undefined;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <DockviewReact
        components={hosts.components}
        onReady={(event: { api: DockviewApiLike }) => {
          readyApi = event.api;
          onReady(event.api);
        }}
      />,
    );
  });
  if (!readyApi) throw new Error("DockviewReact onReady did not fire");
  return {
    container,
    root,
    api: () => readyApi as DockviewApiLike,
    chatHost: () => container.querySelector<HTMLElement>('[data-testid="chat-host"]'),
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

/** Add the center chat panel plus a right tool group. */
function addChatAndTool(api: DockviewApiLike): void {
  api.addPanel({
    id: "chat:a",
    component: "chat",
    params: { tabKey: "chat:a", contentType: "direct" } satisfies PanelParams,
  });
  api.addPanel({
    id: "tool:right",
    component: "tool",
    params: { tabKey: "tool:right", contentType: "tool" } satisfies PanelParams,
    position: { direction: "right" },
  });
}

interface SerializedLeaf {
  id: string;
  views: string[];
  activeView?: string;
}

/** Collect the leaf groups of a serialized Dockview grid (branch nodes nest). */
function serializedLeaves(node: SerializedDockview["grid"]["root"]): SerializedLeaf[] {
  const shaped = node as { type: string; data: unknown };
  if (shaped.type === "leaf") return [shaped.data as SerializedLeaf];
  return (shaped.data as SerializedDockview["grid"]["root"][]).flatMap((child) =>
    serializedLeaves(child),
  );
}

describe("P0 Dockview feasibility", () => {
  it("holds a center chat group and a right tool group, and a toJSON/fromJSON round-trip keeps chat id and params with the live host mounted", () => {
    const log: MountLog = { mounts: 0, unmounts: 0 };
    const chatActive = createExternalStore<string | undefined>(undefined);
    const hosts = createHosts(log, chatActive);
    const dock = renderDockview(hosts, (api) => addChatAndTool(api));
    try {
      const api = dock.api();
      expect(api.panels.map((panel) => panel.id).sort()).toEqual(["chat:a", "tool:right"]);
      expect(api.groups.length).toBe(2);
      const chatPanel = api.getPanel("chat:a")!;
      const toolPanel = api.getPanel("tool:right")!;
      expect(chatPanel.group.id).not.toBe(toolPanel.group.id);

      const saved = api.toJSON();
      expect(saved.panels["chat:a"]!.params).toEqual({
        tabKey: "chat:a",
        contentType: "direct",
      });
      expect(saved.panels["tool:right"]!.params).toEqual({
        tabKey: "tool:right",
        contentType: "tool",
      });
      // The two groups persist as two distinct leaves, with chat still the
      // active view of its own leaf.
      const leaves = serializedLeaves(saved.grid.root);
      expect(leaves.length).toBe(2);
      const chatLeaf = leaves.find((leaf) => leaf.views.includes("chat:a"))!;
      const toolLeaf = leaves.find((leaf) => leaf.views.includes("tool:right"))!;
      expect(chatLeaf.id).not.toBe(toolLeaf.id);
      expect(chatLeaf.activeView).toBe("chat:a");
      expect(log.mounts).toBe(1);
      const hostBeforeRestore = dock.chatHost();
      expect(hostBeforeRestore).not.toBeNull();

      act(() => api.fromJSON(saved, { reuseExistingPanels: true }));

      expect(api.getPanel("chat:a")).toBeDefined();
      expect(api.getPanel("chat:a")!.params).toEqual({ tabKey: "chat:a", contentType: "direct" });
      expect(api.panels.map((panel) => panel.id).sort()).toEqual(["chat:a", "tool:right"]);
      expect(api.groups.length).toBe(2);
      // Live host preserved: no React remount and the same DOM node.
      expect(log.mounts).toBe(1);
      expect(log.unmounts).toBe(0);
      expect(dock.chatHost()).toBe(hostBeforeRestore);
    } finally {
      dock.unmount();
    }
  });

  it("control: the same restore WITHOUT reuseExistingPanels remounts the chat host, so the mount counter is live", () => {
    const log: MountLog = { mounts: 0, unmounts: 0 };
    const chatActive = createExternalStore<string | undefined>(undefined);
    const hosts = createHosts(log, chatActive);
    const dock = renderDockview(hosts, (api) => addChatAndTool(api));
    try {
      const api = dock.api();
      const saved = api.toJSON();
      expect(log.mounts).toBe(1);
      act(() => api.fromJSON(saved));
      expect(log.mounts).toBe(2);
      expect(log.unmounts).toBe(1);
    } finally {
      dock.unmount();
    }
  });

  it("keeps the chat host mounted across tool add, activation, group resize and panel move", () => {
    const log: MountLog = { mounts: 0, unmounts: 0 };
    const chatActive = createExternalStore<string | undefined>(undefined);
    const hosts = createHosts(log, chatActive);
    const dock = renderDockview(hosts, (api) => {
      api.addPanel({
        id: "chat:a",
        component: "chat",
        params: { tabKey: "chat:a", contentType: "direct" } satisfies PanelParams,
      });
    });
    try {
      const api = dock.api();
      const chatPanel = api.getPanel("chat:a")!;
      const chatGroupId = chatPanel.group.id;
      const hostNode = dock.chatHost();
      expect(log.mounts).toBe(1);

      // Add the tool panel as a right-hand group, without stealing activation.
      let toolPanel!: DockviewPanelLike;
      act(() => {
        toolPanel = api.addPanel({
          id: "tool:right",
          component: "tool",
          params: { tabKey: "tool:right", contentType: "tool" } satisfies PanelParams,
          position: { direction: "right" },
          inactive: true,
        });
      });
      expect(api.groups.length).toBe(2);
      expect(log.mounts).toBe(1);

      // Activate the tool panel.
      act(() => toolPanel.api.setActive());
      expect(api.activePanel?.id).toBe("tool:right");
      expect(log.mounts).toBe(1);

      // Resize the tool group through its own API; the group identity survives.
      const toolGroup = toolPanel.group;
      act(() => toolGroup.api.setSize({ width: 320 }));
      expect(api.getPanel("tool:right")!.group).toBe(toolGroup);
      expect(log.mounts).toBe(1);

      // Move the tool panel into the chat group (a real relocation).
      act(() => toolPanel.api.moveTo({ group: chatPanel.group }));
      expect(api.getPanel("tool:right")!.group.id).toBe(chatGroupId);
      expect(api.groups.length).toBe(1);
      expect(log.mounts).toBe(1);

      // Move it back out into a new right-hand group beside chat.
      act(() => toolPanel.api.moveTo({ group: chatPanel.group, position: "right" }));
      expect(api.groups.length).toBe(2);
      expect(api.getPanel("tool:right")!.group.id).not.toBe(chatGroupId);
      expect(api.getPanel("chat:a")!.group.id).toBe(chatGroupId);
      expect(log.mounts).toBe(1);

      // The chat panel object and its host DOM node never changed identity.
      expect(api.getPanel("chat:a")).toBe(chatPanel);
      expect(dock.chatHost()).toBe(hostNode);
      expect(log.unmounts).toBe(0);
    } finally {
      dock.unmount();
    }
  });

  it("tool focus does not change the chat panel's active state or the chat-owned external store", () => {
    const log: MountLog = { mounts: 0, unmounts: 0 };
    const chatActive = createExternalStore<string | undefined>(undefined);
    const hosts = createHosts(log, chatActive);
    const activeEvents: Array<string | undefined> = [];
    const dock = renderDockview(hosts, (api) => {
      // The focus contract under test: only a chat panel activation may write
      // the chat-owned store; tool activation is a different surface.
      api.onDidActivePanelChange((event) => {
        activeEvents.push(event.panel?.id);
        if (event.panel?.id.startsWith("chat:")) chatActive.set(event.panel.id);
      });
      addChatAndTool(api);
    });
    try {
      const api = dock.api();
      const chatPanel = api.getPanel("chat:a")!;
      const toolPanel = api.getPanel("tool:right")!;
      // Adding the tool panel made it active, but only the chat add wrote the store.
      expect(api.activePanel?.id).toBe("tool:right");
      expect(chatActive.get()).toBe("chat:a");
      expect(dock.chatHost()!.getAttribute("data-active-key")).toBe("chat:a");

      // Establish a chat-active baseline first: the tool panel is already
      // active after being added, so activating it again would be a no-op.
      act(() => chatPanel.api.setActive());
      expect(chatPanel.api.isActive).toBe(true);

      activeEvents.length = 0;
      act(() => toolPanel.api.setActive());

      expect(api.activePanel?.id).toBe("tool:right");
      expect(chatPanel.api.isActive).toBe(false);
      expect(api.activeGroup?.id).toBe(toolPanel.group.id);
      expect(chatPanel.group.api.isActive).toBe(false);
      // The chat-owned state is untouched by tool focus.
      expect(chatActive.get()).toBe("chat:a");
      expect(activeEvents).toEqual(["tool:right"]);
      expect(dock.chatHost()!.getAttribute("data-active-key")).toBe("chat:a");
      expect(log.mounts).toBe(1);

      // Returning focus to chat is what writes the store - the contract is live.
      activeEvents.length = 0;
      act(() => chatPanel.api.setActive());
      expect(chatPanel.api.isActive).toBe(true);
      expect(chatActive.get()).toBe("chat:a");
      expect(activeEvents).toEqual(["chat:a"]);
      expect(dock.chatHost()!.getAttribute("data-active-key")).toBe("chat:a");
      expect(log.mounts).toBe(1);
    } finally {
      dock.unmount();
    }
  });

  it("a hoisted sibling RightPanel resizing and floating does not remount or re-key the Dockview instance or the chat host", () => {
    const log: MountLog = { mounts: 0, unmounts: 0 };
    const chatActive = createExternalStore<string | undefined>(undefined);
    const hosts = createHosts(log, chatActive);
    interface ShellControls {
      setWidth(width: number): void;
      setFloating(floating: boolean): void;
    }
    const controls: { current: ShellControls | null } = { current: null };
    let readyApi: DockviewApiLike | undefined;

    function Shell() {
      const [width, setWidth] = useState(240);
      const [floating, setFloating] = useState(false);
      controls.current = { setWidth, setFloating };
      return (
        <div>
          <div data-testid="dockview-slot">
            <DockviewReact
              components={hosts.components}
              onReady={(event: { api: DockviewApiLike }) => {
                readyApi = event.api;
                event.api.addPanel({
                  id: "chat:a",
                  component: "chat",
                  params: { tabKey: "chat:a", contentType: "direct" } satisfies PanelParams,
                });
              }}
            />
          </div>
          <aside
            data-testid="right-panel"
            style={{
              width,
              position: floating ? "absolute" : "static",
              right: floating ? 0 : undefined,
            }}
          />
        </div>
      );
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(<Shell />));
    try {
      expect(readyApi).toBeDefined();
      const apiBefore = readyApi!;
      const hostBefore = container.querySelector<HTMLElement>('[data-testid="chat-host"]');
      const dockviewElement = container.querySelector<HTMLElement>(".dv-dockview");
      const rightPanel = container.querySelector<HTMLElement>('[data-testid="right-panel"]')!;
      const chatGroupId = apiBefore.getPanel("chat:a")!.group.id;
      expect(hostBefore).not.toBeNull();
      expect(dockviewElement).not.toBeNull();
      expect(rightPanel.style.width).toBe("240px");
      expect(log.mounts).toBe(1);

      act(() => controls.current!.setWidth(420));
      expect(rightPanel.style.width).toBe("420px");
      expect(readyApi).toBe(apiBefore);
      expect(container.querySelector(".dv-dockview")).toBe(dockviewElement);
      expect(container.querySelector('[data-testid="chat-host"]')).toBe(hostBefore);
      expect(apiBefore.getPanel("chat:a")!.group.id).toBe(chatGroupId);
      expect(apiBefore.activePanel?.id).toBe("chat:a");
      expect(log.mounts).toBe(1);

      act(() => controls.current!.setFloating(true));
      expect(rightPanel.style.position).toBe("absolute");
      expect(readyApi).toBe(apiBefore);
      expect(container.querySelector(".dv-dockview")).toBe(dockviewElement);
      expect(container.querySelector('[data-testid="chat-host"]')).toBe(hostBefore);
      expect(apiBefore.getPanel("chat:a")!.group.id).toBe(chatGroupId);
      expect(apiBefore.activePanel?.id).toBe("chat:a");
      expect(log.mounts).toBe(1);
      expect(log.unmounts).toBe(0);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
