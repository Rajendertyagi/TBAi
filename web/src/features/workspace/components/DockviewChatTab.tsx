/**
 * Default Dockview chat tab (R2 activity), wired via Dockview 8.9.1's official
 * `defaultTabComponent` so it applies to all panels including restored layouts
 * without changing `addPanel` or persisted JSON.
 *
 * Preserves Dockview's default tab structure exactly (`.dv-default-tab`,
 * `data-testid="dockview-dv-default-tab"`, `.dv-default-tab-content`,
 * `.dv-default-tab-action` close button, pointer/middle-click handlers, title
 * subscription) so existing E2E selectors, pointer drag and the supported
 * `getTabContextMenuItems` right-click menu keep working. Adds one live
 * `ActivityIndicator` sibling inside `.dv-default-tab`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { IDockviewDefaultTabProps, IDockviewPanelHeaderProps } from "dockview-react";
import { liveActivityOf, useConversationActivity } from "../../chat/state/conversationActivity";
import { NEW_DRAFT_TAB_ID, parseTabKey } from "../../chat/state/chatTabs";
import { DRAFT_PANEL_ID, type DraftAlias } from "../draftAlias";
import { useContextTabsStore } from "../state/contextTabsStore";
import { ActivityIndicator } from "./ActivityIndicator";

/** Resolve a mounted panel id to the canonical conversation id for activity. */
export type ResolveActivityConversationId = (panelId: string) => string | null;

/**
 * Resolve a panel id through the draft alias to its canonical conversation id.
 * A materialized draft keeps the immutable `chat:new` panel id, so without the
 * alias its live activity dot would be missing.
 */
export function resolveActivityConversationId(alias: DraftAlias, panelId: string): string | null {
  const parsed = parseTabKey(alias.canonicalKeyFor(panelId));
  return parsed && parsed.ref !== NEW_DRAFT_TAB_ID ? parsed.ref : null;
}

function usePanelTitle(api: IDockviewDefaultTabProps["api"]): string {
  const [title, setTitle] = useState(api.title ?? api.id);
  useEffect(() => {
    const disposable = api.onDidTitleChange((event) => setTitle(event.title ?? api.id));
    setTitle(api.title ?? api.id);
    return () => disposable.dispose();
  }, [api]);
  return title;
}

export function createDockviewChatTab(
  resolveConversationId: ResolveActivityConversationId,
  contextKey?: string,
): React.FunctionComponent<IDockviewPanelHeaderProps> {
  return function DockviewChatTab(props: IDockviewDefaultTabProps) {
    const { api, hideClose, closeActionOverride, onPointerDown, onPointerUp, onPointerLeave } =
      props;
    const title = usePanelTitle(api);
    // The `chat:new` panel keeps its immutable id after first-send
    // materialization. Subscribe to the authoritative draft record instead of
    // relying on the parent's mutable alias binding order across a portal.
    const isDraftPanel = api.id === DRAFT_PANEL_ID && Boolean(contextKey);
    const draftConversationId = useContextTabsStore((s) => {
      if (!isDraftPanel || !contextKey) return null;
      const draft = s.draftsByContext[contextKey];
      return draft?.materializedKey && draft.engine !== "opencode" ? draft.materializedKey : null;
    });
    const conversationId = isDraftPanel ? draftConversationId : resolveConversationId(api.id);
    const activity = useConversationActivity(conversationId);
    const middleDown = useRef(false);

    const close = useCallback(
      (event: { preventDefault: () => void }) => {
        event.preventDefault();
        if (closeActionOverride) closeActionOverride();
        else api.close();
      },
      [api, closeActionOverride],
    );
    const stopPointerDown = useCallback((event: React.MouseEvent) => {
      event.preventDefault();
    }, []);
    const handlePointerDown = useCallback(
      (event: React.PointerEvent<HTMLDivElement>) => {
        middleDown.current = event.button === 1;
        onPointerDown?.(event);
      },
      [onPointerDown],
    );
    const handlePointerUp = useCallback(
      (event: React.PointerEvent<HTMLDivElement>) => {
        if (middleDown.current && event.button === 1 && !hideClose) {
          middleDown.current = false;
          close(event);
        }
        onPointerUp?.(event);
      },
      [onPointerUp, close, hideClose],
    );
    const handlePointerLeave = useCallback(
      (event: React.PointerEvent<HTMLDivElement>) => {
        middleDown.current = false;
        onPointerLeave?.(event);
      },
      [onPointerLeave],
    );

    return (
      <div
        data-testid="dockview-dv-default-tab"
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        className="dv-default-tab"
      >
        <span className="dv-default-tab-content">{title}</span>
        <ActivityIndicator state={liveActivityOf(activity)} />
        {!hideClose && (
          <button
            type="button"
            className="dv-default-tab-action"
            aria-label="Close tab"
            onPointerDown={stopPointerDown}
            onClick={close}
          >
            <svg
              height="11"
              width="11"
              viewBox="0 0 28 28"
              aria-hidden="false"
              focusable="false"
              className="dv-svg"
            >
              <title>Close tab</title>
              <path d="M2.1 27.3L0 25.2L11.55 13.65L0 2.1L2.1 0L13.65 11.55L25.2 0L27.3 2.1L15.75 13.65L27.3 25.2L25.2 27.3L13.65 15.75L2.1 27.3Z" />
            </svg>
          </button>
        )}
      </div>
    );
  };
}
