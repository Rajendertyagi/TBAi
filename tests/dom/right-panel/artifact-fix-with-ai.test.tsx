/**
 * Fix with AI from the Artifact Console/Error drawer (P4a-4).
 *
 * Composition side, like the Browser toolbar's dispatch suite: a real
 * `DirectChatHost` (inside its own `AssistantRuntimeProvider`) is mounted
 * beside the real `ArtifactSurface`. The workbench is hoisted outside every
 * runtime, so the click must travel through the send bridge into the displayed
 * scope's runtime.
 *
 * Proven here:
 *  - the prompt carries the artifact reference and the sandbox console error;
 *  - two clicks in the same tick append exactly once (synchronous ref guard);
 *  - nothing is dispatched when the Artifact tab's scope is not the scope the
 *    workbench displays (pinned elsewhere), and the action is not offered.
 *
 * The runtime factory is the only heavy seam faked; stores, bridge, sandbox and
 * bridge validation are real.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useExternalStoreRuntime, type ThreadMessageLike } from "@assistant-ui/react";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO_ROOT } from "../../helpers/repo-root";

/** One message the fake runtime received. */
interface Append {
  threadId: string | undefined;
  text: string;
}

const appended: Append[] = [];

function textOf(message: { content: readonly { type: string; text?: string }[] }): string {
  return message.content.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("");
}

function useFakeChatRuntime(
  _adapter: unknown,
  threadId: string | undefined,
  _onThreadIdChange: (id: string | undefined) => void,
) {
  return useExternalStoreRuntime<ThreadMessageLike>({
    messages: [],
    isRunning: false,
    onNew: async (message) => {
      appended.push({ threadId, text: textOf(message) });
    },
    convertMessage: (message) => message,
  });
}

const runtimeModule = () => ({ useAppChatRuntime: useFakeChatRuntime });
mock.module("@web/runtime", runtimeModule);
mock.module(pathToFileURL(path.join(REPO_ROOT, "web/src/runtime.ts")).href, runtimeModule);

const adapterModule = () => ({ threadListAdapter: { id: "thread-list-adapter" } });
mock.module("@web/app/adapter", adapterModule);
mock.module(pathToFileURL(path.join(REPO_ROOT, "web/src/app/adapter.ts")).href, adapterModule);

const chatWindowModule = () => ({
  ChatWindow: () => <div data-testid="chat-window" />,
});
mock.module("@web/components/ChatWindow", chatWindowModule);
mock.module(
  pathToFileURL(path.join(REPO_ROOT, "web/src/components/ChatWindow.tsx")).href,
  chatWindowModule,
);

const chatHeaderModule = () => ({
  ChatHeader: ({ threadId }: { threadId: string }) => (
    <div data-testid="chat-header" data-thread-id={threadId} />
  ),
});
mock.module("@web/features/chat/components/ChatHeader", chatHeaderModule);
mock.module(
  pathToFileURL(path.join(REPO_ROOT, "web/src/features/chat/components/ChatHeader.tsx")).href,
  chatHeaderModule,
);

mock.module("@web/features/chat/state/conversationExistence", () => ({
  probeConversation: async () => ({
    status: "exists",
    data: { workspaceMode: "simple", workspaceFolderId: null },
  }),
  classifyExistence: (status: number) =>
    status === 404 ? "gone" : status >= 200 && status < 300 ? "exists" : "unknown",
  reconcileConversations: async (ids: string[]) => new Map(ids.map((id) => [id, "unknown"])),
  ConversationNotFoundError: class ConversationNotFoundError extends Error {},
}));

const { DirectChatHost } = await import("@web/features/workspace/components/DirectChatHost.tsx");
const { ArtifactSurface } = await import(
  "@web/features/right-panel/components/ArtifactSurface.tsx"
);
const { resetPreviewLibsManifestForTests } = await import(
  "@web/features/right-panel/artifact/previewRuntime.ts"
);
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
const { useFoldersStore } = await import("@web/features/folders/state/foldersStore.ts");
const { useAvailabilityStore } = await import("@web/features/availability/availabilityStore.ts");
const { RIGHT_PANEL_DEFAULT_WIDTH } = await import("@web/lib/window-chrome.ts");
const { artifactTabId } = await import("@web/features/right-panel/state/rightPanelStore.ts");
type ArtifactTabRecord =
  import("@web/features/right-panel/state/rightPanelStore.ts").ArtifactTabRecord;
type ArtifactSourceResolver =
  import("@web/features/right-panel/artifact/useArtifactSource.ts").ArtifactSourceResolver;

const SCOPE = { kind: "conversation", conversationId: "conv-1" } as const;
const SCOPE_KEY = "conversation:conv-1";

const VERSION = { conversationId: "conv-1", messageId: "msg-1", partId: "0:0" };

function makeTab(): ArtifactTabRecord {
  const id = artifactTabId(VERSION);
  return {
    id,
    kind: "artifact",
    artifactId: id,
    versions: [VERSION],
    selectedVersionIndex: 0,
    view: "preview",
    viewportPreset: "fit",
  };
}

/** Fixed source: the test never reads a conversation. */
const htmlResolver: ArtifactSourceResolver = async () => ({
  status: "ok",
  kind: "html",
  language: "html",
  source: "<p>artifact</p>",
});

/** Overridable per test (the TSX case compiles through the sandbox). */
let resolver: ArtifactSourceResolver = htmlResolver;

function ArtifactPane() {
  const tab = useRightPanelStore((s) => {
    const bucket = s.scopes[SCOPE_KEY];
    const found = bucket?.tabs.find((entry) => entry.id === bucket.activeTabId);
    return found?.kind === "artifact" ? found : undefined;
  });
  return tab ? <ArtifactSurface tab={tab} scopeRef={SCOPE} resolveSource={resolver} /> : null;
}

let container: HTMLElement;
let root: Root;

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(
      <>
        <DirectChatHost threadId="conv-1" />
        <ArtifactPane />
      </>,
    );
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(predicate: () => boolean, budgetMs = 15000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await settle();
  }
  return predicate();
}

function iframe(): HTMLIFrameElement | null {
  return container.querySelector<HTMLIFrameElement>('[data-testid="artifact-sandbox-iframe"]');
}

function click(selector: string, times = 1): void {
  const element = container.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`missing ${selector}`);
  act(() => {
    for (let index = 0; index < times; index += 1) {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  });
}

/** Report one error through the sandbox bridge (right window + token). */
function postError(text: string): void {
  const frame = iframe()!;
  const token = /var TOKEN = "([^"]+)"/.exec(frame.getAttribute("srcdoc") ?? "")?.[1] ?? null;
  expect(token).not.toBeNull();
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { token, type: "error", payload: { text } },
        source: frame.contentWindow,
      }),
    );
  });
}

/** The manifest the TSX sandbox needs, in the frontend's shape. */
const MANIFEST = {
  version: 1,
  modules: {
    react: "react-abc.js",
    "react-dom/client": "react-dom-client-def.js",
    "react/jsx-runtime": "react-jsx-runtime-ghi.js",
  },
  globals: {},
  files: ["react-abc.js", "react-dom-client-def.js", "react-jsx-runtime-ghi.js"],
};

let fetchRestore: (() => void) | null = null;

/**
 * Route the preview endpoints only; anything else fails like an offline API.
 * `transpileError` is the structured 400 body the compile endpoint returns.
 */
function stubPreviewFetch(transpileError: unknown): void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/workbench/preview-libs/manifest.json")) {
      return new Response(JSON.stringify(MANIFEST), { status: 200 });
    }
    if (url.endsWith("/api/workbench/artifacts/transpile")) {
      return new Response(JSON.stringify(transpileError), { status: 400 });
    }
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }) as typeof fetch;
  fetchRestore = () => {
    globalThis.fetch = original;
  };
}

beforeEach(() => {
  appended.length = 0;
  resolver = htmlResolver;
  useAvailabilityStore.setState({ status: "online" });
  useFoldersStore.setState({ folders: [], foldersLoaded: true });
  useDesktopLayout.setState({
    sidebarVisible: true,
    rightPanelVisible: true,
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    narrowPriority: "workbench",
  });
  useChatTabsStore.setState({
    localActiveKey: "chat:conv-1",
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
  const tab = makeTab();
  useRightPanelStore.setState({
    scopes: { [SCOPE_KEY]: { tabs: [tab], activeTabId: tab.id } },
    pinnedScopeRef: null,
  });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  fetchRestore?.();
  fetchRestore = null;
  resetPreviewLibsManifestForTests();
});

describe("Fix with AI from the Artifact drawer", () => {
  it("appends one message carrying the console error and the artifact reference", async () => {
    mount();
    expect(await waitFor(() => iframe() !== null)).toBe(true);
    click('[data-testid="artifact-action-console"]');
    postError("TypeError: artifact boom");
    await settle();

    const fix = container.querySelector<HTMLButtonElement>('[data-testid="artifact-console-fix"]');
    expect(fix).not.toBeNull();
    expect(fix!.disabled).toBe(false);

    click('[data-testid="artifact-console-fix"]');
    await settle();

    expect(appended).toHaveLength(1);
    expect(appended[0]!.threadId).toBe("conv-1");
    expect(appended[0]!.text).toContain("TypeError: artifact boom");
    expect(appended[0]!.text).toContain("conv-1 / msg-1 / 0:0");
  }, 60000);

  it("still appends once for two clicks in the same tick (sync ref guard)", async () => {
    mount();
    expect(await waitFor(() => iframe() !== null)).toBe(true);
    click('[data-testid="artifact-action-console"]');
    postError("TypeError: artifact boom");
    await settle();

    // No render between the clicks: only the guard can stop the second.
    click('[data-testid="artifact-console-fix"]', 2);
    await settle();

    expect(appended).toHaveLength(1);
  }, 60000);

  it("does not dispatch when the artifact's scope is not the displayed scope", async () => {
    // The panel is pinned to another scope; the Artifact tab still belongs to
    // conv-1, whose chat host is mounted and could receive a message.
    useRightPanelStore.getState().pinScope({ kind: "conversation", conversationId: "conv-2" });
    mount();
    expect(await waitFor(() => iframe() !== null)).toBe(true);
    click('[data-testid="artifact-action-console"]');
    postError("TypeError: artifact boom");
    await settle();

    expect(container.querySelector('[data-testid="artifact-console-fix"]')).toBeNull();
    expect(appended).toHaveLength(0);
  }, 60000);

  it("dispatches a structured compile error from the React preview", async () => {
    // TSX routes through the async sandbox: the compile fails with the
    // backend's structured body, which the drawer renders (and auto-opens).
    resolver = async () => ({
      status: "ok",
      kind: "tsx",
      language: "tsx",
      source: "const App = () => <p>broken</p>;",
    });
    stubPreviewFetch({
      kind: "syntax",
      message: "Unexpected token",
      line: 3,
      column: 7,
    });
    mount();
    expect(
      await waitFor(
        () => container.querySelector('[data-testid="artifact-compile-error"]') !== null,
      ),
    ).toBe(true);

    const fix = container.querySelector<HTMLButtonElement>('[data-testid="artifact-console-fix"]');
    expect(fix).not.toBeNull();
    expect(fix!.disabled).toBe(false);

    click('[data-testid="artifact-console-fix"]');
    await settle();

    expect(appended).toHaveLength(1);
    expect(appended[0]!.threadId).toBe("conv-1");
    expect(appended[0]!.text).toContain("syntax: Unexpected token (line 3, column 7)");
    expect(appended[0]!.text).toContain("conv-1 / msg-1 / 0:0");
  }, 60000);
});
