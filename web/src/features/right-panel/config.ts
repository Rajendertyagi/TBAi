/**
 * Single source of truth for the right workbench's copy.
 *
 * P2 ships the scope pill + pin, the unified tab strip and placeholder
 * Browser/Artifact surfaces. P3 owns the live Agent Browser viewport and P4
 * the sandboxed Artifact renderer; they plug into this chrome without changing
 * the store contract.
 */
export const rightPanelConfig = {
  copy: {
    /** Accessible name of the whole workbench landmark. */
    title: "Workbench",
    /** Accessible name of the unified tab strip. */
    tabsLabel: "Workbench tabs",
    /** Label for a simple chat's scope - never "Global". */
    conversationScope: "Chat",
    /** Neutral label when no chat is active. */
    noScope: "No chat",
    /** Accessible name of the neutral state while the active scope resolves. */
    resolvingScope: "Resolving conversation scope",
    /** Shown while a project folder's name has not been loaded yet. */
    projectFallback: "Project",
    /** Pin toggle: locks the workbench to the displayed scope. */
    pin: "Pin workbench scope",
    /** Pin toggle while pinned: returns to following the active chat. */
    unpin: "Follow active chat",
    pinned: "Pinned",
    newTab: "New tab",
    closeTab: "Close tab",
    /** Marker on a tab the agent opened (shared browser session). */
    agentTab: "Opened by the agent",
    collapse: "Collapse workbench",
    toggle: "Toggle workbench",
    resize: "Resize workbench",
    shortcut: "Ctrl+Shift+B",
    /** Empty workbench (no tabs in this scope). */
    emptyTitle: "No workbench tabs",
    emptyDescription: "Open a link from chat or start a new Browser tab.",
    openNewTab: "Open a Browser tab",
    /** Browser surface placeholder (P3 replaces the viewport). */
    browserAddress: "Address",
    browserBlank: "Blank tab - no address yet",
    openExternal: "Open in External Browser",
    /** Artifact surface placeholder (P4 replaces the renderer). */
    artifactTitle: "Artifact",
    artifactRef: "Source",
    artifactVisual: "Visual",
    artifactCode: "Code",
    copyCode: "Copy Code",
    download: "Download",
    artifactUnavailable: "The artifact renderer arrives with P4.",
    copyUnavailable: "No artifact source is available yet.",
    copied: "Copied",
    browserPlaceholder: "The live Agent Browser viewport arrives with P3.",
  },
} as const;
