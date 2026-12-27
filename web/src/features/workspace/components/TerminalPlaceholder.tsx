/**
 * Terminal placeholder docked under the chat column (R2 closeout).
 *
 * UI-only: no PTY, no process, no Dockview tool group, no RightPanel ownership.
 * Real terminal behavior is R8's gate. Toggled by Ctrl/Cmd+J and the status-bar
 * toggle via `desktopLayout.terminalVisible` (transient, never persisted).
 */
import { Terminal } from "lucide-react";
import { statusBarConfig } from "../../../config/statusBar";
import { useDesktopLayout } from "../../desktop/state/desktopLayout";

export function TerminalPlaceholder() {
  const visible = useDesktopLayout((s) => s.terminalVisible);
  const toggleTerminal = useDesktopLayout((s) => s.toggleTerminal);
  if (!visible) return null;
  return (
    <section
      data-testid="terminal-placeholder"
      aria-label={statusBarConfig.copy.terminalTitle}
      className="flex h-40 shrink-0 flex-col border-t border-border/60 bg-sidebar text-sidebar-foreground"
    >
      <header className="flex h-7 shrink-0 items-center justify-between border-b border-border/40 px-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Terminal aria-hidden="true" className="size-3.5" />
          {statusBarConfig.copy.terminalTitle}
        </span>
        <button
          type="button"
          aria-label={statusBarConfig.copy.terminalClose}
          onClick={toggleTerminal}
          className="rounded px-1 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
        >
          ×
        </button>
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center px-3 text-xs text-muted-foreground">
        {statusBarConfig.copy.terminalPlaceholder}
      </div>
    </section>
  );
}
