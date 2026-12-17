import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { PanelRightClose } from "lucide-react";
import { cn } from "../../../lib/utils";
import { rightPanelConfig } from "../config";
import { useDesktopLayout, type RightPanelTab } from "../../desktop/state/desktopLayout";
import { RightPanelScopePill } from "./RightPanelScopePill";

const CHROME_BUTTON_CLASS =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring";

function RightPanelTabButton({ tab }: { tab: RightPanelTab }) {
  const active = useDesktopLayout((s) => s.rightPanelTab === tab);
  const setRightPanelTab = useDesktopLayout((s) => s.setRightPanelTab);
  const meta = rightPanelConfig.tabs[tab];

  return (
    <button
      type="button"
      role="tab"
      id={`right-panel-tab-${tab}`}
      aria-selected={active}
      aria-controls={`right-panel-panel-${tab}`}
      tabIndex={active ? 0 : -1}
      onClick={() => setRightPanelTab(tab)}
      className={cn(
        "rounded px-2 py-0.5 text-xs outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-ring",
        active
          ? "bg-background text-foreground shadow-sm"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {meta.label}
    </button>
  );
}

/**
 * Workbench header: project scope pill, Preview | Browser switcher, collapse.
 * Collapsing only flips `rightPanelVisible`; it never closes a browser daemon,
 * discards preview state, or touches the chat.
 */
export function RightPanelChrome() {
  const setRightPanelVisible = useDesktopLayout((s) => s.setRightPanelVisible);

  const onTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const current = useDesktopLayout.getState().rightPanelTab;
    const next: RightPanelTab = current === "preview" ? "browser" : "preview";
    useDesktopLayout.getState().setRightPanelTab(next);
    document.getElementById(`right-panel-tab-${next}`)?.focus();
  };

  return (
    <header className="flex h-[var(--title-bar-height)] shrink-0 items-center gap-1.5 border-b border-border/60 px-2">
      <div className="min-w-0 flex-1">
        <RightPanelScopePill />
      </div>
      <div
        role="tablist"
        aria-label={rightPanelConfig.copy.tabsLabel}
        onKeyDown={onTabListKeyDown}
        className="flex shrink-0 items-center gap-0.5 rounded-md bg-muted/50 p-0.5"
      >
        {rightPanelConfig.tabOrder.map((tab) => (
          <RightPanelTabButton key={tab} tab={tab} />
        ))}
      </div>
      <button
        type="button"
        onClick={() => setRightPanelVisible(false)}
        title={rightPanelConfig.copy.collapse}
        aria-label={rightPanelConfig.copy.collapse}
        className={CHROME_BUTTON_CLASS}
      >
        <PanelRightClose aria-hidden="true" className="size-3.5" />
      </button>
    </header>
  );
}
