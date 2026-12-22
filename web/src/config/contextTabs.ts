/**
 * Top workspace-context strip configuration (project names + `Chats`).
 *
 * Single source of truth for its copy and scan limits - the component carries
 * no literals. The strip is window chrome for the TOP level of the dual-level
 * tab architecture; Dockview owns the lower level.
 */
export const contextTabsConfig = {
  copy: {
    stripLabel: "Workspace contexts",
    chats: "Chats",
    chatsTitle: "Standalone chats",
    projectTitle: (name: string) => `Open ${name}`,
  },

  limits: {
    /**
     * One conversation scan feeds project-to-open-chat matching. The server
     * clamps to its accepted maximum; matching only needs open chats, which
     * are few, so the ceiling is a bound, not a page walk.
     */
    conversationScan: 200,
  },
} as const;
