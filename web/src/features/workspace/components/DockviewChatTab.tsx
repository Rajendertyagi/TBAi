/**
 * Default Dockview chat tab (R2 activity), wired via Dockview 8.9.1's official
 * `defaultTabComponent` so it applies to all panels including restored layouts
 * without changing `addPanel` or persisted JSON.
 *
 * Subscribes natively to `api.onDidParametersChange` so a draft panel whose
 * `params.tabKey` transitions from `draft:<id>` to `chat:<convId>` or
 * `agent:<convId>` immediately picks up its live activity indicator without
 * any side-channel alias or store lookup.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { IDockviewDefaultTabProps, IDockviewPanelHeaderProps } from "dockview-react";
import { liveActivityOf, useConversationActivity } from "../../chat/state/conversationActivity";
import { NEW_DRAFT_TAB_ID, parseTabKey } from "../../chat/state/chatTabs";
import { parsePanelParams } from "../dockviewParams";
import { ActivityIndicator } from "./ActivityIndicator";

/** Resolve a panel's live tabKey (or panelId) to its conversation id for activity. */
export function resolveActivityConversationId(tabKeyOrId: string): string | null {
  const parsed = parseTabKey(tabKeyOrId);
  if (!parsed || parsed.kind === "draft" || parsed.ref === NEW_DRAFT_TAB_ID) return null;
  return parsed.ref;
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

function readTabKey(api: IDockviewDefaultTabProps["api"]): string {
  const raw = typeof api.getParameters === "function" ? api.getParameters() : undefined;
  const parsed = parsePanelParams(raw);
  return parsed?.tabKey ?? api.id;
}

function usePanelTabKey(api: IDockviewDefaultTabProps["api"]): string {
  const [tabKey, setTabKey] = useState(() => readTabKey(api));
  useEffect(() => {
    setTabKey(readTabKey(api));
    if (typeof api.onDidParametersChange !== "function") return;
    const disposable = api.onDidParametersChange((nextParams) => {
      const parsed = parsePanelParams(nextParams);
      setTabKey(parsed?.tabKey ?? api.id);
    });
    return () => disposable.dispose();
  }, [api]);
  return tabKey;
}

export function createDockviewChatTab(): React.FunctionComponent<IDockviewPanelHeaderProps> {
  return function DockviewChatTab(props: IDockviewDefaultTabProps) {
    const { api, hideClose, closeActionOverride, onPointerDown, onPointerUp, onPointerLeave } =
      props;
    const title = usePanelTitle(api);
    const tabKey = usePanelTabKey(api);
    const conversationId = resolveActivityConversationId(tabKey);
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
