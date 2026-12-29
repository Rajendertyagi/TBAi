/**
 * Dockview panel for a Direct conversation or an unsent draft.
 *
 * Unsent drafts mount here with immutable panel id `draft:<draftId>` and
 * `params: { tabKey: "draft:<draftId>", contentType: "direct" }`.
 *  - Direct materialization updates `params.tabKey` to `chat:<id>` in place via
 *    `api.updateParameters()`: `startedAsDraftRef` keeps `<DraftChatHost />`
 *    mounted for the live session so streaming is never interrupted.
 *  - OpenCode materialization updates `params` to `{ tabKey: "agent:<id>",
 *    contentType: "opencode" }` in place: this component delegates directly to
 *    `<OpenCodePanel />` in the exact same Dockview panel (preserving split
 *    group and geometry).
 *  - On reload, restored panels with `params.tabKey === "chat:<id>"` mount
 *    `<DirectChatHost />` directly (and `"agent:<id>"` mounts `<OpenCodePanel />`).
 */
import { useMemo, useRef } from "react";
import type { IDockviewPanelProps } from "dockview-react";
import { NEW_DRAFT_TAB_ID, parseTabKey } from "../../chat/state/chatTabs";
import { parsePanelParams, type PanelParams } from "../dockviewParams";
import { useDisposeWorkspacePanelOnUnmount } from "../state/workspaceActivation";
import { CHATS_CONTEXT } from "../state/workspaceContext";
import {
  DraftIdentityProvider,
  useWorkspaceContextKey,
  type DraftIdentity,
} from "../state/workspaceContextProvider";
import { DirectChatHost } from "./DirectChatHost";
import { DraftChatHost } from "./DraftChatHost";
import { OpenCodePanel } from "./OpenCodePanel";
import { usePanelVisibility } from "./usePanelVisibility";
import { usePanelMountClaim } from "./usePanelMountClaim";

/** Render a Direct or draft conversation host inside its Dockview panel. */
export function DirectPanel(props: IDockviewPanelProps<PanelParams>) {
  const params = parsePanelParams(props.params);
  const visible = usePanelVisibility(props.api);

  // Draft materialized into OpenCode (live or restored from saved layout):
  // delegate directly to OpenCodePanel in this same immutable Dockview panel.
  if (params?.contentType === "opencode") {
    return <OpenCodePanel {...props} />;
  }

  if (params?.contentType !== "direct") {
    return <InvalidPanelParams panelId={props.api.id} />;
  }

  const parsed = parseTabKey(params.tabKey);
  if (!parsed) {
    return <InvalidPanelParams panelId={props.api.id} />;
  }

  const isDraftNow =
    parsed.kind === "draft" || (parsed.kind === "chat" && parsed.ref === NEW_DRAFT_TAB_ID);
  const draftId = parsed.kind === "draft" ? parsed.ref : null;

  return (
    <BoundDirectPanel
      api={props.api}
      panelId={props.api.id}
      tabKey={params.tabKey}
      refId={isDraftNow ? NEW_DRAFT_TAB_ID : parsed.ref}
      isDraftNow={isDraftNow}
      draftId={draftId}
      visible={visible}
    />
  );
}

function BoundDirectPanel({
  api,
  panelId,
  tabKey,
  refId,
  isDraftNow,
  draftId,
  visible,
}: {
  api: IDockviewPanelProps<PanelParams>["api"];
  panelId: string;
  tabKey: string;
  refId: string;
  isDraftNow: boolean;
  draftId: string | null;
  visible: boolean;
}) {
  const contextKey = useWorkspaceContextKey();
  // Latched on mount: a panel that started as an unsent draft keeps
  // `<DraftChatHost />` mounted after `updateParameters()` flips `tabKey` to
  // `chat:<id>`, so the live Direct stream is never torn down.
  const startedAsDraftRef = useRef(isDraftNow);
  const draftIdRef = useRef<string | null>(draftId);
  if (draftId && !draftIdRef.current) draftIdRef.current = draftId;

  const draftIdentity = useMemo<DraftIdentity | null>(() => {
    const id = draftIdRef.current;
    if (!id) return null;
    return {
      draftId: id,
      contextKey: contextKey ?? CHATS_CONTEXT,
      materializePanel: (nextTabKey, nextContentType) => {
        api.updateParameters({ tabKey: nextTabKey, contentType: nextContentType });
      },
    };
  }, [api, contextKey]);

  const owned = usePanelMountClaim(tabKey);
  useDisposeWorkspacePanelOnUnmount(panelId, contextKey ?? undefined);

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      data-testid="dockview-direct-panel"
      data-panel-id={panelId}
      data-tab-key={tabKey}
      data-conversation-id={refId}
      data-engine="direct"
      data-visible={visible}
    >
      {startedAsDraftRef.current ? (
        owned ? (
          <DraftIdentityProvider value={draftIdentity}>
            <DraftChatHost conversationId={isDraftNow ? null : refId} />
          </DraftIdentityProvider>
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
            This draft is already open in another panel.
          </div>
        )
      ) : owned ? (
        <DirectChatHost threadId={refId} isDraft={false} />
      ) : (
        <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
          This conversation is already open in another panel.
        </div>
      )}
    </div>
  );
}

function InvalidPanelParams({ panelId }: { panelId: string }) {
  return (
    <div
      className="flex h-full items-center justify-center p-6 text-sm text-destructive"
      data-testid="dockview-invalid-params"
      data-panel-id={panelId}
    >
      This panel has invalid or non-serializable parameters.
    </div>
  );
}
