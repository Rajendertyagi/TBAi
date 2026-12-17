import { cn } from "../../../lib/utils";
import { rightPanelConfig } from "../config";
import { useActiveWorkbenchScope } from "../state/useActiveWorkbenchScope";

const PILL_CLASS =
  "flex min-w-0 items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground";

/**
 * Scope pill in the workbench chrome: the active project's colour dot + name,
 * "Global" when the active conversation has no registered project, or a
 * neutral placeholder while the conversation's scope is still resolving -
 * never "Global" for a pending project conversation.
 *
 * The dot's colour is a user-chosen palette value stored on the folder row, so
 * it is applied inline - the colour IS the data and must not follow the theme.
 */
export function RightPanelScopePill() {
  const scope = useActiveWorkbenchScope();

  if (scope.kind === "pending") {
    return (
      <span
        data-testid="right-panel-scope"
        data-scope-pending="true"
        title={rightPanelConfig.copy.resolvingScope}
        className={PILL_CLASS}
      >
        <span
          aria-hidden="true"
          data-scope-dot
          className="size-2 shrink-0 animate-pulse rounded-full bg-muted-foreground/40"
        />
        <span className="sr-only">{rightPanelConfig.copy.resolvingScope}</span>
        <span aria-hidden="true" className="truncate">
          …
        </span>
      </span>
    );
  }

  const label = scope.kind === "project" ? scope.name : rightPanelConfig.copy.globalScope;
  const color = scope.kind === "project" ? scope.color : null;

  return (
    <span data-testid="right-panel-scope" title={label} className={PILL_CLASS}>
      <span
        aria-hidden="true"
        data-scope-dot
        className={cn("size-2 shrink-0 rounded-full", color ? "" : "bg-muted-foreground/60")}
        style={color ? { backgroundColor: color } : undefined}
      />
      <span className="truncate">{label}</span>
    </span>
  );
}
