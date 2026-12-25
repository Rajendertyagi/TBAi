import { cn } from "../../../lib/utils";
import { scopeLabel, type ActiveWorkbenchScope } from "../state/useActiveWorkbenchScope";

const PILL_CLASS =
  "flex min-w-0 items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground";

/** The dot: the project's stored palette colour, else a neutral marker. */
function ScopeDot({ scope }: { scope: ActiveWorkbenchScope }) {
  const color = scope.kind === "project" ? scope.color : null;
  return (
    <span
      aria-hidden="true"
      data-scope-dot
      className={cn(
        "size-2 shrink-0 rounded-full",
        scope.kind === "pending" && "animate-pulse bg-muted-foreground/40",
        scope.kind !== "pending" && !color && "bg-muted-foreground/60",
      )}
      // A user-chosen palette value stored on the folder row: the colour IS
      // the data, so it must not follow the theme.
      style={color ? { backgroundColor: color } : undefined}
    />
  );
}

/**
 * Scope pill in the workbench chrome.
 *
 * Labels: a project is its folder alias/name with its colour dot; a simple
 * chat is "Chat" (never "Global"); no active chat is a neutral placeholder;
 * an unresolved scope is a loading state, never a guess.
 *
 * The displayed scope is the selected top context's scope (see
 * `useActiveWorkbenchScope`); there is no pin/follow override.
 */
export function RightPanelScopePill({ scope }: { scope: ActiveWorkbenchScope }) {
  const label = scopeLabel(scope);

  return (
    <div
      className="flex min-w-0 items-center gap-1"
      data-testid="right-panel-scope-group"
      data-scope-kind={scope.kind}
    >
      <span
        data-testid="right-panel-scope"
        data-scope-kind={scope.kind}
        {...(scope.kind === "pending" ? { "data-scope-pending": "true" } : {})}
        title={label}
        className={PILL_CLASS}
      >
        <ScopeDot scope={scope} />
        {scope.kind === "pending" ? (
          <>
            <span className="sr-only">{label}</span>
            <span aria-hidden="true" className="truncate">
              …
            </span>
          </>
        ) : (
          <span className="truncate">{label}</span>
        )}
      </span>
    </div>
  );
}
