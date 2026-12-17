import type { RightPanelTab } from "../desktop/state/desktopLayout";

/**
 * Single source of truth for the right workbench's copy and tab list.
 *
 * P1 ships the shell only: Preview and Browser are placeholder surfaces here.
 * P4 owns the sandboxed Preview renderer and P3 owns the Agent Browser viewport.
 */
export interface RightPanelTabMeta {
  label: string;
  title: string;
  description: string;
}

export const RIGHT_PANEL_TAB_ORDER: readonly RightPanelTab[] = ["preview", "browser"];

export const RIGHT_PANEL_TAB_META: Record<RightPanelTab, RightPanelTabMeta> = {
  preview: {
    label: "Preview",
    title: "Preview",
    description: "Artifacts generated in chat will render here in a sandboxed surface.",
  },
  browser: {
    label: "Browser",
    title: "Browser",
    description: "The Agent Browser viewport will stream here, shared with the active project.",
  },
};

export const rightPanelConfig = {
  copy: {
    /** Accessible name of the whole workbench landmark. */
    title: "Workbench",
    tabsLabel: "Workbench views",
    globalScope: "Global",
    /** Accessible name of the neutral state while the active scope resolves. */
    resolvingScope: "Resolving conversation scope",
    /** Shown while a project folder's name has not been loaded yet. */
    projectFallback: "Project",
    collapse: "Collapse workbench",
    toggle: "Toggle workbench",
    resize: "Resize workbench",
    shortcut: "Ctrl+Shift+B",
  },
  tabOrder: RIGHT_PANEL_TAB_ORDER,
  tabs: RIGHT_PANEL_TAB_META,
} as const;
