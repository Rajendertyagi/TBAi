/**
 * R1a real-host harness: the ACTUAL application DockviewWorkspace (real
 * DirectPanel chat hosts, real runtimes, real transport) mounted once per
 * top-level context, parked with visibility:hidden, exactly as the proposed
 * multi-context architecture parks them.
 *
 * It creates six real Direct conversations through the app's own API, renders
 * three contexts (Project A 2 chats, Project B 1 chat, Chats 3 standalone) and
 * exposes controls/state on `window.__r1a` for the Playwright spec. The top
 * context strip here is a harness control: the real project top strip is R2a's
 * deliverable and does not exist in the app yet.
 */
import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { DockviewWorkspace } from "../../../web/src/features/workspace/components/DockviewWorkspace";

type ContextKey = "project:A" | "project:B" | "chats";

interface ContextDef {
  key: ContextKey;
  label: string;
  chatCount: number;
}

const CONTEXTS: ContextDef[] = [
  { key: "project:A", label: "Project A", chatCount: 2 },
  { key: "project:B", label: "Project B", chatCount: 1 },
  { key: "chats", label: "Chats", chatCount: 3 },
];

function createExternalStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: T) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const activeContext = createExternalStore<ContextKey>("project:A");
const conversationIds: Record<ContextKey, string[]> = {
  "project:A": [],
  "project:B": [],
  chats: [],
};
let markerCounter = 0;
const projectFolders: Partial<Record<ContextKey, { id: string; path: string }>> = {};

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${url} failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

async function createConversations(
  projectPaths: Partial<Record<ContextKey, string>>,
): Promise<void> {
  for (const context of CONTEXTS) {
    if (context.key !== "chats") {
      const projectPath = projectPaths[context.key];
      if (!projectPath) throw new Error(`missing project path for ${context.key}`);
      projectFolders[context.key] = await postJson<{ id: string; path: string }>("/api/folders", {
        path: projectPath,
        name: `R1a ${context.label}`,
      });
    }
    for (let i = 0; i < context.chatCount; i++) {
      const projectFolder = projectFolders[context.key];
      const created = await postJson<{ id: string }>("/api/conversations", {
        title: `${context.label} chat ${i + 1}`,
        engine: "direct",
        ...(projectFolder
          ? { workspaceMode: "project", workspaceFolderId: projectFolder.id }
          : { workspaceMode: "simple" }),
      });
      conversationIds[context.key].push(created.id);
    }
  }
}

function tagHosts(): void {
  for (const host of document.querySelectorAll<HTMLElement>(
    '[data-testid="dockview-direct-panel"]',
  )) {
    if (!host.getAttribute("data-r1a-marker")) {
      markerCounter += 1;
      host.setAttribute("data-r1a-marker", `m${markerCounter}`);
    }
  }
}

function contextState(key: ContextKey) {
  const container = document.querySelector<HTMLElement>(`[data-testid="context-${key}"]`);
  const hosts = [
    ...(container?.querySelectorAll<HTMLElement>('[data-testid="dockview-direct-panel"]') ?? []),
  ].map((host) => ({
    conversationId: host.getAttribute("data-conversation-id"),
    marker: host.getAttribute("data-r1a-marker"),
    visible: host.getAttribute("data-visible"),
  }));
  return {
    visible: container?.style.visibility === "visible",
    domNodes: container?.querySelectorAll("*").length ?? 0,
    hosts,
  };
}

function state() {
  tagHosts();
  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return {
    contexts: Object.fromEntries(
      CONTEXTS.map((context) => [context.key, contextState(context.key)]),
    ),
    docNodes: document.querySelectorAll("*").length,
    heapMb: Math.round(((memory?.usedJSHeapSize ?? 0) / 1024 / 1024) * 10) / 10,
  };
}

const waitPaint = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

function App() {
  const active = useSyncExternalStore(activeContext.subscribe, activeContext.get);
  return (
    <MemoryRouter>
      <div style={{ position: "relative", width: "100vw", height: "100vh" }}>
        {/* Harness-only top context strip. The real project strip is R2a. */}
        <div
          data-testid="r1a-top-strip"
          style={{ height: 36, display: "flex", gap: 4, alignItems: "center", padding: 4 }}
        >
          {CONTEXTS.map((context) => (
            <button
              key={context.key}
              type="button"
              data-testid={`top-${context.key}`}
              aria-pressed={active === context.key}
              onClick={() => activeContext.set(context.key)}
            >
              {context.label}
            </button>
          ))}
        </div>
        <div style={{ position: "absolute", inset: "36px 0 0 0" }}>
          {CONTEXTS.map((context) => {
            const isActive = active === context.key;
            return (
              <div
                key={context.key}
                data-testid={`context-${context.key}`}
                data-active={isActive ? "true" : "false"}
                style={{
                  position: "absolute",
                  inset: 0,
                  visibility: isActive ? "visible" : "hidden",
                }}
              >
                <DockviewWorkspace
                  openTabKeys={conversationIds[context.key].map((id) => `chat:${id}`)}
                  activeTabKey={
                    conversationIds[context.key][0]
                      ? `chat:${conversationIds[context.key][0]}`
                      : undefined
                  }
                  storageKey={`r1a-context-${context.key}`}
                />
              </div>
            );
          })}
        </div>
      </div>
    </MemoryRouter>
  );
}

const root = createRoot(document.getElementById("root")!);

interface R1aAppApi {
  switchContext(key: ContextKey): void;
  switchMeasured(key: ContextKey): Promise<number>;
  state(): ReturnType<typeof state>;
  conversationIds: Record<ContextKey, string[]>;
  projectFolders: Partial<Record<ContextKey, { id: string; path: string }>>;
}

(window as unknown as { __r1a: R1aAppApi }).__r1a = {
  switchContext: (key: ContextKey) => activeContext.set(key),
  async switchMeasured(key: ContextKey) {
    const started = performance.now();
    activeContext.set(key);
    await waitPaint();
    return performance.now() - started;
  },
  state,
  conversationIds,
  projectFolders,
};

const query = new URLSearchParams(location.search);
createConversations({
  "project:A": query.get("projectA") ?? "",
  "project:B": query.get("projectB") ?? "",
})
  .then(() => {
    root.render(<App />);
  })
  .catch((error) => {
    document.body.textContent = `harness setup failed: ${String(error)}`;
  });
