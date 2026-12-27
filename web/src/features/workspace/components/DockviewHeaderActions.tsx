/**
 * Dockview right header actions (R2 closeout): one `+` New Chat button per
 * displayed context, wired through Dockview 8.9.1's official
 * `rightHeaderActionsComponent`.
 *
 * Opens a new draft in the owning context via `openDraftInContext` (window-local
 * selection, no shared-preference write). Gated on `isGroupActive` so split
 * groups do not show duplicate `+` buttons.
 */
import { useNavigate } from "react-router";
import type { IDockviewHeaderActionsProps } from "dockview-react";
import { Plus } from "lucide-react";
import { sidebarConfig } from "../../../config/sidebar";
import { openDraftInContext } from "../state/openDraftInContext";

export function createDockviewHeaderActions(
  contextKey: string,
): React.FunctionComponent<IDockviewHeaderActionsProps> {
  return function DockviewHeaderActions({ isGroupActive }: IDockviewHeaderActionsProps) {
    const navigate = useNavigate();
    if (!isGroupActive) return null;
    return (
      <button
        type="button"
        data-testid="dockview-new-chat"
        title={sidebarConfig.copy.newChat}
        aria-label={sidebarConfig.copy.newChat}
        onClick={() => openDraftInContext(contextKey, navigate)}
        className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Plus aria-hidden="true" className="size-3.5" />
      </button>
    );
  };
}
