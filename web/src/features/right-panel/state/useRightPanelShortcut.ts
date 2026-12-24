import { useEffect } from "react";
import { isComposing } from "../../../lib/ime";
import { useDesktopLayout } from "../../desktop/state/desktopLayout";

/**
 * Ctrl/Cmd+E toggles the right workbench (Ctrl+Shift+B is retired).
 *
 * Mounted by the shell, never by the panel itself: while the panel is hidden
 * there is no panel component to hold the listener, and hiding must stay a
 * pure UI toggle that never touches chat tabs, the chat route or a runtime.
 */
export function useRightPanelShortcut(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "e") return;
      if (isComposing(event)) return;
      event.preventDefault();
      useDesktopLayout.getState().toggleRightPanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
