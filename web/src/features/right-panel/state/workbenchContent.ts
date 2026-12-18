import { logger } from "../../../lib/logger";
import { useDesktopLayout } from "../../desktop/state/desktopLayout";
import type { WorkspaceRef } from "@shared/workspaceRef";
import { useRightPanelStore, type ArtifactRef } from "./rightPanelStore";
import { workspaceRefKey } from "./scopeRef";

/**
 * The one entry point for opening workbench content - shared by the tab strip,
 * chat links/code spans and artifact pop-outs.
 *
 * It mutates exactly the bucket of the scope it is given (never "the active
 * one"), activates the resulting tab and opens the panel through
 * `desktopLayout.setRightPanelVisible(true)`: that also grants the workbench the
 * narrow-width priority, so a suppressed floating panel comes back in ONE
 * click. It never reads or writes the pin - an open action cannot retarget what
 * the workbench is pinned to.
 *
 * Browser tabs are reused by normalized URL within the scope unless
 * `opts.newTab` (or an explicit `newTab` target field) asks for a new instance;
 * an Agent Browser tab ref, when known, is matched first.
 */

/** Unified target accepted by `openWorkbenchContent` and `focusPanel`. */
export type WorkbenchTarget =
  | {
      kind: "browser";
      /** http(s) URL. Omitted/empty opens a blank new tab. */
      url?: string;
      /** Agent Browser's native tab ref (P3); focuses that record. */
      tabRef?: string;
      title?: string;
      /** Explicit new instance: skip same-URL reuse. */
      newTab?: boolean;
    }
  | { kind: "artifact"; artifactRef: ArtifactRef; title?: string }
  | { kind: "tab"; tabId: string };

export interface OpenWorkbenchOptions {
  /** Explicit new instance for browser targets. */
  newTab?: boolean;
}

/**
 * Open or focus `target` in `scopeRef`'s bucket and show the workbench.
 *
 * @returns The focused tab id, or null when the target was refused (invalid
 *   URL, or a tab id that does not belong to the scope).
 */
export function openWorkbenchContent(
  scopeRef: WorkspaceRef,
  target: WorkbenchTarget,
  opts: OpenWorkbenchOptions = {},
): string | null {
  const store = useRightPanelStore.getState();
  let tabId: string | null = null;

  switch (target.kind) {
    case "browser":
      tabId = store.openBrowserTab(scopeRef, {
        url: target.url ?? "",
        ...(target.title ? { title: target.title } : {}),
        ...(target.tabRef ? { agentBrowserTabRef: target.tabRef } : {}),
        ...(opts.newTab || target.newTab ? { newTab: true } : {}),
      });
      break;
    case "artifact":
      tabId = store.openArtifactTab(scopeRef, target.artifactRef, target.title);
      break;
    case "tab": {
      const bucket = store.scopes[workspaceRefKey(scopeRef)];
      if (bucket?.tabs.some((tab) => tab.id === target.tabId)) {
        store.activateTab(scopeRef, target.tabId);
        tabId = target.tabId;
      }
      break;
    }
  }

  if (!tabId) {
    logger.debug("right-panel", "workbench_open_refused", {
      scopeKey: workspaceRefKey(scopeRef),
      targetKind: target.kind,
    });
    return null;
  }
  // Narrow-width one-click open: showing also takes the workbench priority.
  useDesktopLayout.getState().setRightPanelVisible(true);
  return tabId;
}
