import { Pin, PinOff } from "lucide-react";
import { cn } from "../../../lib/utils";
import { rightPanelConfig } from "../config";
import { useRightPanelStore } from "../state/rightPanelStore";
import { scopeLabel, type ActiveWorkbenchScope } from "../state/useActiveWorkbenchScope";

const PILL_CLASS =
  "flex min-w-0 items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground";

const PIN_BUTTON_CLASS =
  "flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40";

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
 * Scope pill + Pin toggle in the workbench chrome.
 *
 * Labels: a project is its folder alias/name with its colour dot; a simple
 * chat is "Chat" (never "Global"); no active chat is a neutral placeholder;
 * an unresolved scope is a loading state, never a guess.
 *
 * Pin locks the workbench to the DISPLAYED scope; unpinning returns to
 * following the active chat. Pinning never discards another scope's tabs.
 */
export function RightPanelScopePill({
  scope,
  pinned,
}: {
  scope: ActiveWorkbenchScope;
  pinned: boolean;
}) {
  const pinScope = useRightPanelStore((s) => s.pinScope);
  const unpinScope = useRightPanelStore((s) => s.unpinScope);

  const canPin = scope.kind === "project" || scope.kind === "conversation";
  const label = scopeLabel(scope);

  const togglePin = () => {
    if (pinned) {
      unpinScope();
      return;
    }
    if (scope.kind === "project" || scope.kind === "conversation") pinScope(scope.ref);
  };

  return (
    <div
      className="flex min-w-0 items-center gap-1"
      data-testid="right-panel-scope-group"
      data-scope-kind={scope.kind}
      data-scope-pinned={pinned ? "true" : undefined}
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
      <button
        type="button"
        data-testid="right-panel-pin"
        aria-pressed={pinned}
        aria-label={pinned ? rightPanelConfig.copy.unpin : rightPanelConfig.copy.pin}
        title={pinned ? rightPanelConfig.copy.unpin : rightPanelConfig.copy.pin}
        disabled={!canPin && !pinned}
        onClick={togglePin}
        className={cn(PIN_BUTTON_CLASS, pinned && "bg-muted text-foreground")}
      >
        {pinned ? (
          <PinOff aria-hidden="true" className="size-3" />
        ) : (
          <Pin aria-hidden="true" className="size-3" />
        )}
      </button>
    </div>
  );
}
