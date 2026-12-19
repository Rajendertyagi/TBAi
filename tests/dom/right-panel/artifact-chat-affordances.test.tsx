/**
 * Chat fence artifact affordances (P4a-4) through the real markdown surface.
 *
 * Proven here:
 *  - Pop out / Update current artifact appear only on supported fences
 *    (html/svg/json/markdown via StreamdownCode, mermaid via its renderer);
 *  - a streaming fence keeps both visible but disabled with its reason;
 *  - no fence identity (outside chat markdown) means no affordance at all;
 *  - Pop out opens or focuses the ref's Artifact tab (dedupe);
 *  - Update appends to the ACTIVE Artifact tab of the displayed scope.
 *
 * The conversation probe is mocked (one request per probe in production); the
 * workbench stores are real, so the results are asserted from state.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { Streamdown } from "streamdown";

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

const { MarkdownText } = await import("@web/components/assistant-ui/elements/markdown-text.tsx");
const { StreamdownCode } = await import("@web/components/assistant-ui/elements/streamdownCode.tsx");
const { OriginatingConversationProvider } = await import(
  "@web/features/chat/context/originatingConversation.tsx"
);
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { RIGHT_PANEL_DEFAULT_WIDTH } = await import("@web/lib/window-chrome.ts");

const SCOPE = { kind: "conversation", conversationId: "conv-1" } as const;
const SCOPE_KEY = "conversation:conv-1";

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
  conversationId = "conv-1",
}: {
  text: string;
  status?: "running" | "complete";
  conversationId?: string | null;
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "msg-a",
        role: "assistant",
        status: status === "running" ? { type: "running" } : { type: "complete", reason: "stop" },
        content: [{ type: "text", text }],
      },
    ],
    isRunning: status === "running",
    convertMessage: (message) => message,
    onNew: async () => {},
  });
  return (
    <OriginatingConversationProvider conversationId={conversationId}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root>
          <ThreadPrimitive.Messages components={{ Message }} />
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </OriginatingConversationProvider>
  );
}

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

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

async function mount(node: React.ReactNode): Promise<{ root: Root; container: HTMLElement }> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

function actions(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-testid="artifact-fence-actions"]')];
}

function button(container: HTMLElement, id: string): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
}

function click(container: HTMLElement, selector: string): void {
  act(() => {
    container
      .querySelector<HTMLElement>(selector)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

const TWO_FENCES = [
  "```html",
  "<p>poppable</p>",
  "```",
  "",
  "```ts",
  "const notAnArtifact = 1;",
  "```",
].join("\n");

beforeEach(() => {
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null });
  useDesktopLayout.setState({
    rightPanelVisible: false,
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    narrowPriority: "sidebar",
  });
  useChatTabsStore.setState({ localActiveKey: "chat:conv-1", hasLocalDraft: false });
});

describe("supported fences", () => {
  it("offers both actions on an artifact fence and none on a plain code fence", async () => {
    const { container } = await mount(<Scene text={TWO_FENCES} />);
    expect(await waitFor(() => actions(container).length === 1)).toBe(true);
    const [row] = actions(container);
    expect(row!.querySelector('[data-testid="artifact-fence-pop-out"]')).not.toBeNull();
    expect(row!.querySelector('[data-testid="artifact-fence-update"]')).not.toBeNull();
    // The ts fence below has no Artifact.
    expect(container.querySelectorAll('[data-testid="artifact-fence-pop-out"]')).toHaveLength(1);
  }, 60000);

  it("offers the actions on a mermaid fence through its own renderer", async () => {
    const { container } = await mount(<Scene text={"```mermaid\nflowchart TD\n  A-->B\n```"} />);
    expect(
      await waitFor(
        () =>
          container.querySelector(
            '[data-artifact-part-id] [data-testid="artifact-fence-actions"]',
          ) !== null,
      ),
    ).toBe(true);
    const row = container.querySelector<HTMLElement>(
      '[data-artifact-part-id] [data-testid="artifact-fence-actions"]',
    )!;
    expect(row.querySelector('[data-testid="artifact-fence-pop-out"]')).not.toBeNull();
    expect(row.querySelector('[data-testid="artifact-fence-update"]')).not.toBeNull();
  }, 60000);

  it("keeps the actions visible but disabled while the fence streams", async () => {
    // An unclosed fence is the streaming state Streamdown reports.
    const { container } = await mount(<Scene text={"```html\n<p>half"} status="running" />);
    expect(await waitFor(() => actions(container).length === 1)).toBe(true);
    const popOut = button(container, "artifact-fence-pop-out")!;
    const update = button(container, "artifact-fence-update")!;
    expect(popOut.disabled).toBe(true);
    expect(update.disabled).toBe(true);
    expect(popOut.title).toBeTruthy();
    expect(update.title).toBe(popOut.title);
  }, 60000);

  it("offers nothing outside the chat markdown identity provider", async () => {
    const { container } = await mount(
      <Streamdown components={{ code: StreamdownCode }}>{"```html\n<p>bare</p>\n```"}</Streamdown>,
    );
    expect(
      await waitFor(() => container.querySelector('[data-streamdown="code-block"]') !== null),
    ).toBe(true);
    expect(actions(container)).toEqual([]);
  }, 60000);
});

describe("pop out", () => {
  it("opens the ref's Artifact tab and focuses it on a second click", async () => {
    const { container } = await mount(<Scene text={"```html\n<p>pop</p>\n```"} />);
    expect(await waitFor(() => actions(container).length === 1)).toBe(true);

    click(container, '[data-testid="artifact-fence-pop-out"]');
    expect(
      await waitFor(
        () =>
          (useRightPanelStore.getState().scopes[SCOPE_KEY]?.tabs ?? []).filter(
            (tab) => tab.kind === "artifact",
          ).length === 1,
      ),
    ).toBe(true);
    const bucket = useRightPanelStore.getState().scopes[SCOPE_KEY]!;
    const [tab] = bucket.tabs;
    expect(tab).toMatchObject({
      kind: "artifact",
      versions: [{ conversationId: "conv-1", messageId: "msg-a", partId: "0:0" }],
      selectedVersionIndex: 0,
    });
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);

    // A second pop-out of the same fence dedupes to the same tab.
    click(container, '[data-testid="artifact-fence-pop-out"]');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(useRightPanelStore.getState().scopes[SCOPE_KEY]!.tabs).toHaveLength(1);
    expect(useRightPanelStore.getState().scopes[SCOPE_KEY]!.activeTabId).toBe(tab!.id);
  }, 60000);
});

describe("update current artifact", () => {
  it("appends the fence ref to the active Artifact tab of the displayed scope", async () => {
    useRightPanelStore.getState().pinScope(SCOPE);
    const seeded = useRightPanelStore.getState().openArtifactTab(SCOPE, {
      conversationId: "conv-1",
      messageId: "msg-old",
      partId: "0:0",
    });

    const { container } = await mount(<Scene text={"```html\n<p>next</p>\n```"} />);
    expect(await waitFor(() => actions(container).length === 1)).toBe(true);
    click(container, '[data-testid="artifact-fence-update"]');
    expect(
      await waitFor(() => {
        const tab = useRightPanelStore
          .getState()
          .scopes[SCOPE_KEY]?.tabs.find((entry) => entry.id === seeded);
        return tab?.kind === "artifact" && tab.versions.length === 2;
      }),
    ).toBe(true);

    const tab = useRightPanelStore
      .getState()
      .scopes[SCOPE_KEY]!.tabs.find((entry) => entry.id === seeded);
    expect(tab).toMatchObject({
      selectedVersionIndex: 1,
      versions: [
        { conversationId: "conv-1", messageId: "msg-old", partId: "0:0" },
        { conversationId: "conv-1", messageId: "msg-a", partId: "0:0" },
      ],
    });
  }, 60000);
});
