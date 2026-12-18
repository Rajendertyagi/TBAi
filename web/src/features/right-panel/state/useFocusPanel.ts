import { useCallback } from "react";
import { logger } from "../../../lib/logger";
import { scopeKeyOf, useDisplayedWorkbenchScope } from "./useActiveWorkbenchScope";
import {
  openWorkbenchContent,
  type OpenWorkbenchOptions,
  type WorkbenchTarget,
} from "./workbenchContent";

/**
 * Focus or open a workbench target, but only for the scope the workbench is
 * CURRENTLY displaying (the pinned scope if pinned, else the active chat).
 *
 * This is the agent/background-caller seam: a browser action or tool result
 * from another project must not steal the visible panel. Background scopes are
 * ignored and logged by stable scope key only - never by path or content.
 *
 * @returns A stable callback: `(scopeKey, target, opts?) => boolean`, true
 *   when the target was opened or focused.
 */
export function useFocusPanel(): (
  scopeKey: string,
  target: WorkbenchTarget,
  opts?: OpenWorkbenchOptions,
) => boolean {
  const { scope } = useDisplayedWorkbenchScope();
  const displayedKey = scopeKeyOf(scope);
  const ref = scope.kind === "project" || scope.kind === "conversation" ? scope.ref : null;

  return useCallback(
    (scopeKey, target, opts) => {
      if (!ref || !displayedKey || scopeKey !== displayedKey) {
        logger.debug("right-panel", "focus_panel_ignored", {
          requestedScope: scopeKey,
          displayedScope: displayedKey ?? "none",
        });
        return false;
      }
      return openWorkbenchContent(ref, target, opts) !== null;
    },
    [displayedKey, ref],
  );
}
