/**
 * DOM regression proof for R2 Package 1 (H2):
 *
 * Proves that `DirectPanel` preserves the live mounted `<DraftChatHost />`
 * instance (mount count === 1) when a draft panel materializes in place via
 * `panel.api.updateParameters({ tabKey: "chat:<id>", contentType: "direct" })`,
 * and seamlessly delegates to `<OpenCodePanel />` inside the same immutable
 * panel when `api.updateParameters({ tabKey: "agent:<id>", contentType: "opencode" })`
 * fires for an OpenCode draft.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { REPO_ROOT } from "../../helpers/repo-root";

let draftHostMounts = 0;
let draftHostUnmounts = 0;
let opencodePanelMounts = 0;
let lastDraftId: string | undefined;
let lastConversationId: string | null | undefined;

function StubDraftHost({ conversationId }: { conversationId?: string | null }) {
  const { useDraftIdentity } = require("@web/features/workspace/state/workspaceContextProvider");
  const identity = useDraftIdentity();
  lastDraftId = identity?.draftId;
  lastConversationId = conversationId;
  useEffect(() => {
    draftHostMounts += 1;
    return () => {
      draftHostUnmounts += 1;
    };
  }, []);
  return (
    <div
      data-testid="stub-draft-host"
      data-draft-id={identity?.draftId ?? ""}
      data-conversation-id={conversationId ?? ""}
    />
  );
}

function StubOpenCodePanel(props: { params: { tabKey: string; contentType: string } }) {
  useEffect(() => {
    opencodePanelMounts += 1;
  }, []);
  return <div data-testid="stub-opencode-panel" data-tab-key={props.params.tabKey} />;
}

function StubDirectHost({ conversationId }: { conversationId: string }) {
  return <div data-testid="stub-direct-host" data-conversation-id={conversationId} />;
}

mock.module("@web/features/workspace/components/DraftChatHost", () => ({
  DraftChatHost: StubDraftHost,
}));
mock.module(
  pathToFileURL(nodePath.join(REPO_ROOT, "web/src/features/workspace/components/DraftChatHost.tsx"))
    .href,
  () => ({ DraftChatHost: StubDraftHost }),
);
mock.module("@web/features/workspace/components/OpenCodePanel", () => ({
  OpenCodePanel: StubOpenCodePanel,
}));
mock.module(
  pathToFileURL(nodePath.join(REPO_ROOT, "web/src/features/workspace/components/OpenCodePanel.tsx"))
    .href,
  () => ({ OpenCodePanel: StubOpenCodePanel }),
);
mock.module("@web/features/workspace/components/DirectChatHost", () => ({
  DirectChatHost: StubDirectHost,
}));
mock.module(
  pathToFileURL(
    nodePath.join(REPO_ROOT, "web/src/features/workspace/components/DirectChatHost.tsx"),
  ).href,
  () => ({ DirectChatHost: StubDirectHost }),
);

const { DirectPanel } = await import("@web/features/workspace/components/DirectPanel");
const { WorkspaceContextProvider } = await import(
  "@web/features/workspace/state/workspaceContextProvider"
);

let container: HTMLDivElement | null = null;
let root: Root | null = null;

type DirectPanelProps = Parameters<typeof DirectPanel>[0];

function makePanelProps(
  id: string,
  tabKey: string,
  contentType: "direct" | "opencode",
  onUpdate?: (params: Record<string, unknown>) => void,
): DirectPanelProps {
  return {
    api: {
      id,
      isVisible: true,
      onDidVisibilityChange: () => ({ dispose: () => {} }),
      updateParameters: (next: Record<string, unknown>) => onUpdate?.(next),
    },
    params: { tabKey, contentType },
  } as unknown as DirectPanelProps;
}

describe("DirectPanel in-place draft materialization (H2 DOM proof)", () => {
  beforeEach(() => {
    draftHostMounts = 0;
    draftHostUnmounts = 0;
    opencodePanelMounts = 0;
    lastDraftId = undefined;
    lastConversationId = undefined;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    container?.remove();
    container = null;
  });

  it("keeps DraftChatHost mounted (0 unmounts, 1 mount) when Direct draft materializes in place", () => {
    const props1 = makePanelProps("draft:d-100", "draft:d-100", "direct");
    act(() => {
      root!.render(
        <WorkspaceContextProvider contextKey="project:alpha">
          <DirectPanel {...props1} />
        </WorkspaceContextProvider>,
      );
    });
    expect(draftHostMounts).toBe(1);
    expect(draftHostUnmounts).toBe(0);
    expect(lastDraftId).toBe("d-100");
    expect(lastConversationId).toBeNull();
    expect(container!.querySelector('[data-testid="stub-draft-host"]')).not.toBeNull();

    // Dockview re-renders the same panel with updated params after updateParameters().
    const props2 = makePanelProps("draft:d-100", "chat:conv-live-100", "direct");
    act(() => {
      root!.render(
        <WorkspaceContextProvider contextKey="project:alpha">
          <DirectPanel {...props2} />
        </WorkspaceContextProvider>,
      );
    });
    expect(draftHostMounts).toBe(1);
    expect(draftHostUnmounts).toBe(0);
    expect(container!.querySelector('[data-testid="stub-draft-host"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="stub-direct-host"]')).toBeNull();
    // Presentation switches to the real conversation identity without remount.
    expect(lastConversationId).toBe("conv-live-100");
    expect(
      container!
        .querySelector('[data-testid="stub-draft-host"]')
        ?.getAttribute("data-conversation-id"),
    ).toBe("conv-live-100");
  });

  it("switches in place to OpenCodePanel when an OpenCode draft materializes via updateParameters", () => {
    const props1 = makePanelProps("draft:d-200", "draft:d-200", "direct");
    act(() => {
      root!.render(
        <WorkspaceContextProvider contextKey="project:alpha">
          <DirectPanel {...props1} />
        </WorkspaceContextProvider>,
      );
    });
    expect(draftHostMounts).toBe(1);
    expect(opencodePanelMounts).toBe(0);

    // OpenCode materialization updates params to agent:<id> + contentType: "opencode".
    const props2 = makePanelProps("draft:d-200", "agent:conv-oc-200", "opencode");
    act(() => {
      root!.render(
        <WorkspaceContextProvider contextKey="project:alpha">
          <DirectPanel {...props2} />
        </WorkspaceContextProvider>,
      );
    });
    expect(opencodePanelMounts).toBe(1);
    const ocEl = container!.querySelector('[data-testid="stub-opencode-panel"]');
    expect(ocEl?.getAttribute("data-tab-key")).toBe("agent:conv-oc-200");
  });
});
