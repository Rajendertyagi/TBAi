/**
 * React scope of one mounted workspace context.
 *
 * Every Dockview context host is wrapped in this provider, so a panel (and the
 * draft host inside it) can read WHICH context owns it without putting context
 * into the persisted panel params - params stay identity-only.
 *
 * Outside a context host (legacy routes, unit tests, the harness) the value is
 * `null`, and every consumer falls back to the pre-context single-workspace
 * behavior.
 */
import { createContext, useContext, type ReactNode } from "react";

const WorkspaceContextKey = createContext<string | null>(null);

export function WorkspaceContextProvider({
  contextKey,
  children,
}: {
  contextKey: string;
  children: ReactNode;
}) {
  return <WorkspaceContextKey.Provider value={contextKey}>{children}</WorkspaceContextKey.Provider>;
}

/** The context key of the owning Dockview host, or null outside one. */
export function useWorkspaceContextKey(): string | null {
  return useContext(WorkspaceContextKey);
}
