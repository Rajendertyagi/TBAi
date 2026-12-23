/**
 * Top workspace-context strip configuration (project names + `Chats`).
 *
 * Single source of truth for its copy - the component carries no literals.
 * This strip is window chrome for the TOP level of the dual-level tab
 * architecture; Dockview owns the lower level.
 */
export const contextTabsConfig = {
  copy: {
    stripLabel: "Workspace contexts",
    chats: "Chats",
    chatsTitle: "Standalone chats",
    projectTitle: (name: string) => `Open ${name}`,
    closeProject: (name: string) => `Hide ${name} tab`,
    reopenProjectTab: "Reopen project tab",
    retryProjects: "Retry projects",
    retryMetadata: "Retry chat metadata",
  },
} as const;
