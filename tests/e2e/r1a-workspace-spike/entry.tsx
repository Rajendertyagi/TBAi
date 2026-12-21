/**
 * R1a browser harness: the dual-level, multi-context workspace model running
 * on the real installed dockview-react in real Chromium. Bundled by the spec
 * with `bun build --target=browser` and served via route interception; the app
 * under test (`web/src`) is untouched.
 *
 * It exposes a small control surface on `window.__r1a` so the Playwright spec
 * can switch contexts, append stream deltas, split groups, serialize/restore
 * layouts and read identity/mount/scope state. That makes the R1a thresholds
 * measurable and reproducible rather than hand-observed.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { DockviewReact } from "../../../web/node_modules/dockview-react/dist/package/main.esm.mjs";
import "../../../web/node_modules/dockview-react/dist/styles/dockview.css";

type ContextKey = "project:A" | "project:B" | "chats";
const CONTEXTS: ContextKey[] = ["project:A", "project:B", "chats"];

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

function createStreamStore() {
  const text = new Map<string, string>();
  const listeners = new Map<string, Set<() => void>>();
  return {
    get: (id: string) => text.get(id) ?? "",
    append(id: string, delta: string) {
      text.set(id, (text.get(id) ?? "") + delta);
      for (const listener of listeners.get(id) ?? []) listener();
    },
    subscribe(id: string, listener: () => void) {
      const set = listeners.get(id) ?? new Set<() => void>();
      set.add(listener);
      listeners.set(id, set);
      return () => {
        set.delete(listener);
      };
    },
  };
}

const mounts: Record<string, number> = {};
const unmounts: Record<string, number> = {};
const streams = createStreamStore();
const activeChat = createExternalStore<Record<ContextKey, string | undefined>>({
  "project:A": undefined,
  "project:B": undefined,
  chats: undefined,
});
const activeContext = createExternalStore<ContextKey>("chats");
const layoutsStore = createExternalStore<{
  generation: number;
  layouts: Partial<Record<ContextKey, unknown>>;
}>({ generation: 0, layouts: {} });

const apis: Partial<Record<ContextKey, DockviewApiLike>> = {};

// Minimal declared surface for the browser bundle (real library at runtime).
interface DockviewPanelApiLike {
  readonly isActive: boolean;
  setActive(): void;
  moveTo(options: {
    group?: DockviewGroupPanelLike;
    position?: "right" | "left" | "top" | "bottom";
  }): void;
  updateParameters(parameters: Record<string, unknown>): void;
}
interface DockviewGroupPanelLike {
  readonly id: string;
  readonly panels: DockviewPanelLike[];
}
interface DockviewPanelLike {
  readonly id: string;
  readonly params: Record<string, unknown>;
  readonly group: DockviewGroupPanelLike;
  readonly api: DockviewPanelApiLike;
}
interface DockviewApiLike {
  readonly panels: DockviewPanelLike[];
  readonly groups: DockviewGroupPanelLike[];
  readonly activePanel: DockviewPanelLike | undefined;
  getPanel(id: string): DockviewPanelLike | undefined;
  addPanel(options: {
    id: string;
    component: string;
    title?: string;
    params?: Record<string, unknown>;
    position?: { direction: "right" | "left" | "top" | "bottom" };
    inactive?: boolean;
  }): DockviewPanelLike;
  toJSON(): unknown;
  fromJSON(data: unknown, options?: { reuseExistingPanels?: boolean }): void;
  onDidActivePanelChange(listener: (event: { panel: DockviewPanelLike | undefined }) => void): {
    dispose(): void;
  };
}

function ChatHost({ context, params }: { context: ContextKey; params: ChatParams }) {
  const conversationId = params.scope?.conversationId ?? "draft";
  const key = `${context}:${conversationId}`;
  const mountKeyRef = useRef(key);
  useEffect(() => {
    const mountKey = mountKeyRef.current;
    mounts[mountKey] = (mounts[mountKey] ?? 0) + 1;
    return () => {
      unmounts[mountKey] = (unmounts[mountKey] ?? 0) + 1;
    };
  }, []);
  const streamed = useSyncExternalStore(
    (listener) => streams.subscribe(conversationId, listener),
    () => streams.get(conversationId),
  );
  return (
    <div
      data-testid="chat-host"
      data-context={context}
      data-conversation-id={conversationId}
      data-draft-id={params.draftId ?? ""}
      data-folder={params.scope?.folder ?? ""}
      data-browser-profile={params.scope?.browserProfile ?? ""}
      data-runtime-id={params.scope?.runtimeId ?? ""}
      data-streamed={streamed}
    />
  );
}

function ToolHost() {
  return <div data-testid="tool-host" />;
}

const components = {
  chat: ({ params }: { params: ChatParams }) => (
    <ChatHost context={(params as ChatParams & { context: ContextKey }).context} params={params} />
  ),
  tool: ToolHost,
};

// The context is passed through panel params so the host can report it.
function wireActiveChat(context: ContextKey, dock: DockviewApiLike) {
  // Chat-owned active store wiring: only chat activation writes it.
  dock.onDidActivePanelChange((event) => {
    if (event.panel?.id.startsWith("chat:")) {
      activeChat.set({ ...activeChat.get(), [context]: event.panel.id });
    }
  });
}

function ContextHost({ context }: { context: ContextKey }) {
  const display = useSyncExternalStore(activeContext.subscribe, activeContext.get);
  const layouts = useSyncExternalStore(layoutsStore.subscribe, layoutsStore.get);
  const isActive = display === context;
  const seed = (api: DockviewApiLike) => {
    apis[context] = api;
    wireActiveChat(context, api);
    const saved = layouts.layouts[context];
    if (saved) {
      api.fromJSON(saved);
      return;
    }
    const addChat = (id: string, title: string, scope: ChatScope) =>
      api.addPanel({
        id: `chat:${id}`,
        component: "chat",
        title,
        params: { title, scope, context } satisfies ChatParams & { context: ContextKey },
      });
    if (context === "chats") {
      addChat("s1", "Standalone 1", {
        conversationId: "s1",
        folder: "workspace/chats/s1",
        browserProfile: "profile-s1",
        runtimeId: "runtime-s1",
      });
      addChat("s2", "Standalone 2", {
        conversationId: "s2",
        folder: "workspace/chats/s2",
        browserProfile: "profile-s2",
        runtimeId: "runtime-s2",
      });
      addChat("s3", "Standalone 3", {
        conversationId: "s3",
        folder: "workspace/chats/s3",
        browserProfile: "profile-s3",
        runtimeId: "runtime-s3",
      });
      api.addPanel({
        id: "chat:draft:1",
        component: "chat",
        title: "New chat",
        params: {
          title: "New chat",
          draftId: "draft:1",
          scope: null,
          context,
        } satisfies ChatParams & {
          context: ContextKey;
        },
      });
      return;
    }
    addChat(`${context}:1`, "Chat 1", {
      conversationId: `${context}:1`,
      folder: `workspace/${context}`,
      browserProfile: `profile-${context}`,
      runtimeId: `runtime-${context}`,
    });
    if (context === "project:A") {
      addChat(`${context}:2`, "Chat 2", {
        conversationId: `${context}:2`,
        folder: `workspace/${context}`,
        browserProfile: `profile-${context}`,
        runtimeId: `runtime-${context}`,
      });
    }
    api.addPanel({
      id: `tool:${context}:files`,
      component: "tool",
      title: "Files",
      position: { direction: "right" },
      inactive: true,
    });
  };
  return (
    <div
      data-testid={`context-${context}`}
      data-active={isActive ? "true" : "false"}
      style={{ position: "absolute", inset: 0, visibility: isActive ? "visible" : "hidden" }}
    >
      <DockviewReact
        key={`${context}:${layouts.generation}`}
        components={components as never}
        defaultRenderer="always"
        onReady={(event: { api: DockviewApiLike }) => seed(event.api)}
      />
    </div>
  );
}

function App() {
  return (
    <div style={{ position: "relative", width: "100vw", height: "100vh" }}>
      {CONTEXTS.map((context) => (
        <ContextHost key={context} context={context} />
      ))}
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
root.render(<App />);

const waitPaint = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

const state = () => {
  const contexts: Record<
    string,
    {
      visible: boolean;
      domNodes: number;
      groups: number;
      groupsDetail: string[][];
      tabBars: number;
      tabs: number;
      panels: string[];
    }
  > = {};
  for (const context of CONTEXTS) {
    const container = document.querySelector<HTMLElement>(`[data-testid="context-${context}"]`);
    const api = apis[context];
    contexts[context] = {
      visible: container?.style.visibility === "visible",
      domNodes: container?.querySelectorAll("*").length ?? 0,
      groups: api?.groups.length ?? 0,
      groupsDetail: api?.groups.map((group) => group.panels.map((panel) => panel.id)) ?? [],
      tabBars: container?.querySelectorAll(".dv-tabs-container").length ?? 0,
      tabs: container?.querySelectorAll(".dv-tab").length ?? 0,
      panels: api?.panels.map((panel) => panel.id).sort() ?? [],
    };
  }
  const hosts = [...document.querySelectorAll<HTMLElement>('[data-testid="chat-host"]')].map(
    (host) => ({
      context: host.getAttribute("data-context"),
      conversationId: host.getAttribute("data-conversation-id"),
      draftId: host.getAttribute("data-draft-id"),
      folder: host.getAttribute("data-folder"),
      browserProfile: host.getAttribute("data-browser-profile"),
      runtimeId: host.getAttribute("data-runtime-id"),
      streamed: host.getAttribute("data-streamed"),
    }),
  );
  return {
    contexts,
    hosts,
    mounts: { ...mounts },
    unmounts: { ...unmounts },
    domNodes: document.querySelectorAll("*").length,
    heapMb:
      Math.round(
        ((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
          ?.usedJSHeapSize ?? 0) /
          1024 /
          10,
      ) / 100,
    rects: Object.fromEntries(
      CONTEXTS.map((context) => {
        const el = document.querySelector<HTMLElement>(
          `[data-testid="context-${context}"] .dv-dockview`,
        );
        const rect = el?.getBoundingClientRect();
        return [context, rect ? { width: rect.width, height: rect.height } : null];
      }),
    ),
  };
};

const api = {
  switchContext(context: ContextKey) {
    activeContext.set(context);
  },
  async switchMeasured(context: ContextKey) {
    const t0 = performance.now();
    activeContext.set(context);
    await waitPaint();
    return performance.now() - t0;
  },
  appendStream(conversationId: string, delta: string) {
    streams.append(conversationId, delta);
  },
  split(context: ContextKey, chatId: string) {
    const panel = apis[context]?.getPanel(chatId);
    if (!panel) throw new Error(`no panel ${chatId}`);
    panel.api.moveTo({ group: panel.group, position: "right" });
  },
  activate(context: ContextKey, panelId: string) {
    apis[context]?.getPanel(panelId)?.api.setActive();
  },
  materializeDraft() {
    const draft = apis.chats?.getPanel("chat:draft:1");
    if (!draft) throw new Error("no draft");
    draft.api.updateParameters({
      title: "New chat",
      draftId: "draft:1",
      scope: {
        conversationId: "created-conv",
        folder: "workspace/chats/created-conv",
        browserProfile: "profile-created",
        runtimeId: "runtime-created",
      },
    });
  },
  serialize() {
    return Object.fromEntries(CONTEXTS.map((context) => [context, apis[context]?.toJSON()]));
  },
  restart(layouts: Record<string, unknown>) {
    layoutsStore.set({ generation: layoutsStore.get().generation + 1, layouts: layouts as never });
  },
  activeChatOf(context: ContextKey) {
    return activeChat.get()[context];
  },
  state,
};

(window as unknown as { __r1a: unknown }).__r1a = api;
window.__r1a = api;
