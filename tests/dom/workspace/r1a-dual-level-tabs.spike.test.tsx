/**
 * R1a feasibility spike: dual-level tabs, multi-context parking, standalone
 * scoping, split groups, draft materialization, focus isolation and restart
 * restore, against the real installed dockview-react 8.9.1.
 *
 * happy-dom has no layout engine, so this suite asserts API/identity facts,
 * never pixels. The real-runtime evidence (live Direct/OpenCode streaming,
 * actual app identity/draft/restart behavior) is recorded separately in the
 * R1a report from the app's own e2e/runtime suites.
 *
 * The library is resolved from web/node_modules by entry file (as the P0 spike
 * does); the small API surface used here is declared below, copied from the
 * installed 8.9.1 declarations - not guessed - and exercised against the real
 * library at runtime.
 */
import { describe, it, expect } from "bun:test";
import { act, useEffect, useRef, useSyncExternalStore, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { PersistedLayout } from "@web/features/workspace/state/layoutPersistence";
import { DockviewReact as DockviewReactImpl } from "../../../web/node_modules/dockview-react/dist/package/main.esm.mjs";
import type { DockviewReact as DockviewReactDeclared } from "../../../web/node_modules/dockview-react/dist/cjs/index.d.ts";

const DockviewReact: typeof DockviewReactDeclared = DockviewReactImpl;

// ── Declared mirror of the installed API surface (dockview-core 8.9.1) ──────
type SerializedDockview = PersistedLayout["layout"];
type Position = "top" | "bottom" | "left" | "right" | "center";

interface DockviewPanelApiLike {
  readonly isActive: boolean;
  readonly title: string | undefined;
  setActive(): void;
  moveTo(options: {
    group?: DockviewGroupPanelLike;
    position?: Position;
    index?: number;
    skipSetActive?: boolean;
  }): void;
  updateParameters(parameters: Record<string, unknown>): void;
}

interface DockviewGroupPanelApiLike {
  readonly isActive: boolean;
  setSize(event: { width?: number; height?: number }): void;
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
  title?: string;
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

interface TabProps {
  api: DockviewPanelApiLike;
  params: ChatParams;
}

interface DockviewPropsLike {
  components: Record<string, FunctionComponent<{ params: ChatParams }>>;
  tabComponents?: Record<string, FunctionComponent<TabProps>>;
  defaultTabComponent?: FunctionComponent<TabProps>;
  defaultRenderer?: "always" | "onlyWhenVisible";
  onReady(event: { api: DockviewApiLike }): void;
}

const Dockview = DockviewReact as unknown as FunctionComponent<DockviewPropsLike>;

// ── Domain shapes ───────────────────────────────────────────────────────────
type ContextKey = "project:A" | "project:B" | "chats";

const CONTEXTS: ContextKey[] = ["project:A", "project:B", "chats"];

/** Presentation is shared; this identity is not. One per chat panel. */
interface ChatScope {
  conversationId: string;
  folder: string;
  browserProfile: string;
  runtimeId: string;
}

interface ChatParams {
  title: string;
  draftId?: string;
  scope: ChatScope | null;
}

// ── Small stores ───────────────────────────────────────────────────────────
interface ExternalStore<T> {
  get(): T;
  set(value: T): void;
  subscribe(listener: () => void): () => void;
}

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

/** Per-conversation streamed text, exactly like a token stream arriving. */
function createStreamStore() {
  const text = new Map<string, string>();
  const listeners = new Map<string, Set<() => void>>();
  const emit = (id: string) => {
    for (const listener of listeners.get(id) ?? []) listener();
  };
  return {
    get: (id: string) => text.get(id) ?? "",
    append(id: string, delta: string) {
      text.set(id, (text.get(id) ?? "") + delta);
      emit(id);
    },
    subscribe(id: string, listener: () => void) {
      const set = listeners.get(id) ?? new Set();
      set.add(listener);
      listeners.set(id, set);
      return () => {
        set.delete(listener);
      };
    },
  };
}

type StreamStore = ReturnType<typeof createStreamStore>;

interface MountLog {
  mounts: Record<string, number>;
  unmounts: Record<string, number>;
}

function bump(record: Record<string, number>, key: string): void {
  record[key] = (record[key] ?? 0) + 1;
}

// ── Hosts ──────────────────────────────────────────────────────────────────
function createHosts(
  log: MountLog,
  streams: StreamStore,
  activeChat: ExternalStore<Record<ContextKey, string | undefined>>,
  context: ContextKey,
) {
  function ChatHost({ params }: { params: ChatParams }) {
    const conversationId = params.scope?.conversationId ?? "draft";
    const key = `${context}:${conversationId}`;
    // The mount key is captured once: a param rebind (draft -> conversation)
    // must not be counted as an unmount. Only a real React unmount is.
    const mountKeyRef = useRef(key);
    useEffect(() => {
      const mountKey = mountKeyRef.current;
      bump(log.mounts, mountKey);
      return () => bump(log.unmounts, mountKey);
    }, []);
    const streamed = useSyncExternalStore(
      (listener) => streams.subscribe(conversationId, listener),
      () => streams.get(conversationId),
    );
    const active = useSyncExternalStore(activeChat.subscribe, activeChat.get);
    return (
      <div
        data-testid="chat-host"
        data-context={context}
        data-conversation-id={conversationId}
        data-draft-id={params.draftId ?? ""}
        data-folder={params.scope?.folder ?? ""}
        data-browser-profile={params.scope?.browserProfile ?? ""}
        data-runtime-id={params.scope?.runtimeId ?? ""}
        data-active-chat={active[context] ?? ""}
        data-streamed={streamed}
      />
    );
  }
  function ToolHost() {
    return <div data-testid="tool-host" />;
  }
  function ChatTab({ api, params }: TabProps) {
    return (
      <div data-r1a-tab={api.title ?? params.title} data-tab-context={context}>
        {params.title}
      </div>
    );
  }
  return {
    components: { chat: ChatHost, tool: ToolHost } satisfies Record<
      string,
      FunctionComponent<{ params: ChatParams }>
    >,
    tabComponents: { chat: ChatTab },
  };
}

// ── Shell: three top-level contexts, parked ───────────────────────────────
interface ShellControls {
  setContext(context: ContextKey): void;
}

interface ShellHandle {
  container: HTMLElement;
  root: Root;
  apis: Partial<Record<ContextKey, DockviewApiLike>>;
  controls: ShellControls;
  unmount(): void;
}

function renderShell(options: {
  log: MountLog;
  streams: StreamStore;
  activeChat: ExternalStore<Record<ContextKey, string | undefined>>;
  activeContext: ExternalStore<ContextKey>;
  initialLayouts?: Partial<Record<ContextKey, SerializedDockview>>;
}): ShellHandle {
  const { log, streams, activeChat, activeContext, initialLayouts } = options;
  const apis: Partial<Record<ContextKey, DockviewApiLike>> = {};
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  function seed(context: ContextKey, api: DockviewApiLike): void {
    const saved = initialLayouts?.[context];
    if (saved) {
      api.fromJSON(saved);
      return;
    }
    if (context === "chats") {
      for (const [index, id] of ["s1", "s2", "s3"].entries()) {
        api.addPanel({
          id: `chat:${id}`,
          component: "chat",
          title: `Standalone ${index + 1}`,
          params: {
            title: `Standalone ${index + 1}`,
            scope: {
              conversationId: id,
              folder: `workspace/chats/${id}`,
              browserProfile: `profile-${id}`,
              runtimeId: `runtime-${id}`,
            },
          } satisfies ChatParams,
        });
      }
      api.addPanel({
        id: "chat:draft:1",
        component: "chat",
        title: "New chat",
        params: {
          title: "New chat",
          draftId: "draft:1",
          scope: null,
        } satisfies ChatParams,
      });
      return;
    }
    api.addPanel({
      id: `chat:${context}:1`,
      component: "chat",
      title: "Chat 1",
      params: {
        title: "Chat 1",
        scope: {
          conversationId: `${context}:1`,
          folder: `workspace/${context}`,
          browserProfile: `profile-${context}`,
          runtimeId: `runtime-${context}`,
        },
      } satisfies ChatParams,
    });
    api.addPanel({
      id: `chat:${context}:2`,
      component: "chat",
      title: "Chat 2",
      params: {
        title: "Chat 2",
        scope: {
          conversationId: `${context}:2`,
          folder: `workspace/${context}`,
          browserProfile: `profile-${context}`,
          runtimeId: `runtime-${context}`,
        },
      } satisfies ChatParams,
    });
    api.addPanel({
      id: `tool:${context}:files`,
      component: "tool",
      title: "Files",
      position: { direction: "right" },
      inactive: true,
    });
  }

  function ContextHost({ context }: { context: ContextKey }) {
    const display = useSyncExternalStore(activeContext.subscribe, activeContext.get);
    const isActive = display === context;
    const hosts = createHosts(log, streams, activeChat, context);
    return (
      <div
        data-testid={`context-${context}`}
        data-active={isActive ? "true" : "false"}
        style={{ position: "absolute", inset: 0, visibility: isActive ? "visible" : "hidden" }}
      >
        <Dockview
          components={hosts.components}
          tabComponents={{ chat: hosts.tabComponents.chat }}
          defaultTabComponent={hosts.tabComponents.chat}
          defaultRenderer="always"
          onReady={(event) => {
            apis[context] = event.api;
            seed(context, event.api);
          }}
        />
      </div>
    );
  }

  act(() => {
    root.render(CONTEXTS.map((context) => <ContextHost key={context} context={context} />));
  });

  return {
    container,
    root,
    apis,
    controls: { setContext: (context) => activeContext.set(context) },
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function fresh(log: MountLog) {
  return {
    log,
    streams: createStreamStore(),
    activeChat: createExternalStore<Record<ContextKey, string | undefined>>({
      "project:A": undefined,
      "project:B": undefined,
      chats: undefined,
    }),
    activeContext: createExternalStore<ContextKey>("chats"),
  };
}

function visibleContexts(shell: ShellHandle): string[] {
  return CONTEXTS.filter(
    (context) =>
      shell.container.querySelector<HTMLElement>(`[data-testid="context-${context}"]`)?.style
        .visibility === "visible",
  );
}

function chatTabCounts(shell: ShellHandle): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const tab of shell.container.querySelectorAll<HTMLElement>("[data-r1a-tab]")) {
    const key = tab.getAttribute("data-r1a-tab")!;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** Every chat navigation element must live inside a Dockview tab bar. */
function chatsOutsideDockviewTabBars(shell: ShellHandle): number {
  return [...shell.container.querySelectorAll("[data-r1a-tab]")].filter(
    (tab) => !tab.closest(".dv-tabs-container"),
  ).length;
}

describe("R1a dual-level tabs and multi-context parking", () => {
  it("keeps exactly one context visible, each chat in exactly one Dockview tab bar, and allows legit split groups", () => {
    const shell = renderShell(fresh({ mounts: {}, unmounts: {} }));
    try {
      expect(visibleContexts(shell)).toEqual(["chats"]);
      const counts = chatTabCounts(shell);
      // Every chat and the draft appears exactly once across all contexts.
      expect(counts["Standalone 1"]).toBe(1);
      expect(counts["Standalone 2"]).toBe(1);
      expect(counts["Standalone 3"]).toBe(1);
      expect(counts["New chat"]).toBe(1);
      expect(counts["Chat 1"]).toBe(2); // one per project context, same title
      // No chat navigation outside Dockview's tab bars.
      expect(chatsOutsideDockviewTabBars(shell)).toBe(0);

      // A legitimate split creates a second group with its own tab bar.
      const projectA = shell.apis["project:A"]!;
      const chat2 = projectA.getPanel("chat:project:A:2")!;
      act(() => chat2.api.moveTo({ group: chat2.group, position: "right" }));
      expect(projectA.groups.length).toBe(3); // chat group, tool group, split chat group
      const groupsWithChatTab = projectA.groups.filter((group) =>
        group.panels.some((panel) => panel.id.startsWith("chat:")),
      );
      expect(groupsWithChatTab.length).toBe(2);
      for (const panel of projectA.panels.filter((p) => p.id.startsWith("chat:"))) {
        const owners = projectA.groups.filter((group) =>
          group.panels.some((other) => other.id === panel.id),
        );
        expect(owners.length).toBe(1);
      }
      expect(chatsOutsideDockviewTabBars(shell)).toBe(0);
    } finally {
      shell.unmount();
    }
  });

  it("switches contexts without remounting chat hosts, including while a background stream continues", () => {
    const { log, streams, activeChat, activeContext } = fresh({ mounts: {}, unmounts: {} });
    const shell = renderShell({ log, streams, activeChat, activeContext });
    try {
      const mountsBefore = { ...log.mounts };
      expect(mountsBefore["chats:s2"]).toBe(1);

      // Start a stream on a standalone chat, then switch away while it runs.
      act(() => streams.append(String("s2"), "token-1 "));
      act(() => shell.controls.setContext("project:A"));
      expect(visibleContexts(shell)).toEqual(["project:A"]);
      act(() => streams.append("s2", "token-2 "));
      act(() => shell.controls.setContext("project:B"));
      act(() => streams.append("s2", "token-3"));
      act(() => shell.controls.setContext("chats"));

      const host = shell.container.querySelector<HTMLElement>(
        '[data-testid="chat-host"][data-context="chats"][data-conversation-id="s2"]',
      )!;
      expect(host.getAttribute("data-streamed")).toBe("token-1 token-2 token-3");
      expect(log.mounts["chats:s2"]).toBe(1);
      expect(log.unmounts["chats:s2"] ?? 0).toBe(0);
      // Every context's hosts stayed mounted across all switches.
      for (const key of Object.keys(mountsBefore)) {
        expect(log.mounts[key]).toBe(mountsBefore[key]);
      }
    } finally {
      shell.unmount();
    }
  });

  it("standalone chats share presentation layout only - folder, browser and runtime identities stay independent", () => {
    const shell = renderShell(fresh({ mounts: {}, unmounts: {} }));
    try {
      const hosts = [
        ...shell.container.querySelectorAll<HTMLElement>('[data-context="chats"]'),
      ].map((el) => el.closest("[data-testid='chat-host']") as HTMLElement | null);
      const chatsContext = shell.container.querySelector('[data-testid="context-chats"]')!;
      const chatHosts = [
        ...chatsContext.querySelectorAll<HTMLElement>('[data-testid="chat-host"]'),
      ];
      expect(chatHosts.length).toBe(4); // s1, s2, s3, draft
      const scoped = chatHosts.filter(
        (host) => host.getAttribute("data-conversation-id") !== "draft",
      );
      expect(scoped.map((host) => host.getAttribute("data-folder")).sort()).toEqual([
        "workspace/chats/s1",
        "workspace/chats/s2",
        "workspace/chats/s3",
      ]);
      expect(scoped.map((host) => host.getAttribute("data-browser-profile")).sort()).toEqual([
        "profile-s1",
        "profile-s2",
        "profile-s3",
      ]);
      expect(scoped.map((host) => host.getAttribute("data-runtime-id")).sort()).toEqual([
        "runtime-s1",
        "runtime-s2",
        "runtime-s3",
      ]);
      // Presentation is shared: all four live in ONE Dockview instance/tab bar.
      expect(shell.apis.chats!.groups.length).toBe(1);
      expect(hosts.length).toBeGreaterThan(0);
    } finally {
      shell.unmount();
    }
  });

  it("draft materialization rebinds the same host to the originating draft without a remount", () => {
    const { log } = fresh({ mounts: {}, unmounts: {} });
    const shell = renderShell({ ...fresh(log), log });
    try {
      const draftPanel = shell.apis.chats!.getPanel("chat:draft:1")!;
      const hostBefore = shell.container.querySelector<HTMLElement>(
        '[data-testid="chat-host"][data-draft-id="draft:1"]',
      )!;
      expect(hostBefore.getAttribute("data-conversation-id")).toBe("draft");
      expect(log.mounts["chats:draft"]).toBe(1);

      act(() =>
        draftPanel.api.updateParameters({
          title: "New chat",
          draftId: "draft:1",
          scope: {
            conversationId: "created-conv",
            folder: "workspace/chats/created-conv",
            browserProfile: "profile-created",
            runtimeId: "runtime-created",
          },
        }),
      );

      const hostAfter = shell.container.querySelector<HTMLElement>(
        '[data-testid="chat-host"][data-draft-id="draft:1"]',
      )!;
      expect(hostAfter).toBe(hostBefore);
      expect(hostAfter.getAttribute("data-conversation-id")).toBe("created-conv");
      expect(log.mounts["chats:draft"]).toBe(1);
      expect(log.unmounts["chats:draft"] ?? 0).toBe(0);
    } finally {
      shell.unmount();
    }
  });

  it("focus isolation: tool activation or a parked context never retargets the active chat", () => {
    const { log, streams, activeChat, activeContext } = fresh({ mounts: {}, unmounts: {} });
    const shell = renderShell({
      log,
      streams,
      activeChat,
      activeContext,
      initialLayouts: undefined,
    });
    try {
      const chats = shell.apis.chats!;
      const s1 = chats.getPanel("chat:s1")!;
      const s2 = chats.getPanel("chat:s2")!;

      // Wire the chat-owned active store the way the app's controller does:
      // only CHAT activation writes it.
      chats.onDidActivePanelChange((event) => {
        if (event.panel?.id.startsWith("chat:")) {
          const current = activeChat.get();
          activeChat.set({ ...current, chats: event.panel.id });
        }
      });

      act(() => s1.api.setActive());
      expect(activeChat.get().chats).toBe("chat:s1");

      // Activating another chat updates the context's active chat...
      act(() => s2.api.setActive());
      expect(activeChat.get().chats).toBe("chat:s2");

      // ...but switching contexts does not retarget it.
      act(() => shell.controls.setContext("project:A"));
      expect(activeChat.get().chats).toBe("chat:s2");
      // ...and tool activation in the displayed context does not either.
      const tool = shell.apis["project:A"]!.panels.find((p) => p.id.startsWith("tool:"))!;
      act(() => tool.api.setActive());
      expect(activeChat.get().chats).toBe("chat:s2");
      expect(activeChat.get()["project:A"]).toBeUndefined();
    } finally {
      shell.unmount();
    }
  });

  it("restart restore rebuilds every context's panels and params from serialized layouts", () => {
    const first = fresh({ mounts: {}, unmounts: {} });
    const shell = renderShell(first);
    let saved: Record<string, SerializedDockview>;
    try {
      saved = {
        "project:A": shell.apis["project:A"]!.toJSON(),
        "project:B": shell.apis["project:B"]!.toJSON(),
        chats: shell.apis.chats!.toJSON(),
      };
    } finally {
      shell.unmount();
    }

    const second = fresh({ mounts: {}, unmounts: {} });
    const restored = renderShell({
      ...second,
      initialLayouts: saved as Partial<Record<ContextKey, SerializedDockview>>,
    });
    try {
      const chats = restored.apis.chats!;
      expect(chats.panels.map((panel) => panel.id).sort()).toEqual([
        "chat:draft:1",
        "chat:s1",
        "chat:s2",
        "chat:s3",
      ]);
      expect(chats.getPanel("chat:s2")!.params).toMatchObject({
        title: "Standalone 2",
        scope: { conversationId: "s2", runtimeId: "runtime-s2" },
      });
      expect(restored.apis["project:A"]!.panels.map((p) => p.id).sort()).toEqual([
        "chat:project:A:1",
        "chat:project:A:2",
        "tool:project:A:files",
      ]);
      // Restart is a fresh mount (expected), and each chat has exactly one host.
      const hosts = restored.container.querySelectorAll('[data-testid="chat-host"]');
      const ids = [...hosts].map((host) => host.getAttribute("data-conversation-id"));
      expect(new Set(ids).size).toBe(ids.length);
    } finally {
      restored.unmount();
    }
  });
});
