/**
 * Dockview panel for an OpenCode (Code mode) conversation.
 *
 * Only the public `OpenCodeChatHost` is imported — no OpenCode internals cross
 * into generic Dockview infrastructure. The host owns its own isolation
 * boundary, runtime and tool config; this panel only supplies identity,
 * visibility state and the duplicate-mount guard.
 */
import type { IDockviewPanelProps } from "dockview-react";
import { OpenCodeChatHost } from "../../opencode/OpenCodeChatHost";
import { parsePanelParams, type PanelParams } from "../dockviewParams";
import {
  useDisposeWorkspacePanelOnUnmount,
  useIsWorkspacePanelStarted,
} from "../state/workspaceActivation";
import { usePanelVisibility } from "./usePanelVisibility";
import { usePanelMountClaim } from "./usePanelMountClaim";
import { useWorkspaceContextKey } from "../state/workspaceContextProvider";

/** Render an OpenCode conversation host inside its Dockview panel. */
export function OpenCodePanel(props: IDockviewPanelProps<PanelParams>) {
  const params = parsePanelParams(props.params);
  const visible = usePanelVisibility(props.api);

  if (params?.contentType !== "opencode") {
    return (
      <div
        className="flex h-full items-center justify-center p-6 text-sm text-destructive"
        data-testid="dockview-invalid-params"
        data-panel-id={props.api.id}
      >
        This panel has invalid or non-serializable parameters.
      </div>
    );
  }

  const ref = params.tabKey.slice("agent:".length);
  return (
    <BoundOpenCodePanel
      panelId={props.api.id}
      tabKey={params.tabKey}
      refId={ref}
      visible={visible}
    />
  );
}

function BoundOpenCodePanel({
  panelId,
  tabKey,
  refId,
  visible,
}: {
  panelId: string;
  tabKey: string;
  refId: string;
  visible: boolean;
}) {
  const owned = usePanelMountClaim(tabKey);
  const contextKey = useWorkspaceContextKey();
  const storeActivated = useIsWorkspacePanelStarted(tabKey);
  // A real Dockview panel's immutable id IS its canonical tab key
  // (dockviewController.addPanelForTabKey sets `id: tabKey`; OpenCode panels are
  // never the aliased `chat:new` draft). Only such panels participate in the
  // workspace activation contract. A mount with a synthetic id is not part of
  // the managed workspace and has no activation lifecycle, so it runs its
  // runtime immediately — this keeps direct harness mounts working.
  const activated = panelId === tabKey ? storeActivated : true;
  // Genuine removal (including canonical reconciliation, which skips
  // onPanelClose) unmounts this component; hide/move do not. Pass the immutable
  // panel id so the resolver can map it to the canonical key at disposal.
  useDisposeWorkspacePanelOnUnmount(panelId, contextKey ?? undefined);
  return (
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      data-testid="dockview-opencode-panel"
      data-panel-id={panelId}
      data-tab-key={tabKey}
      data-conversation-id={refId}
      data-engine="opencode"
      data-visible={visible}
    >
      {owned ? (
        <OpenCodeChatHost conversationId={refId} activated={activated} />
      ) : (
        <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
          This conversation is already open in another panel.
        </div>
      )}
    </div>
  );
}
