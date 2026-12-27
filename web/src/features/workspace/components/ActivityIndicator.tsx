/**
 * Subtle live activity indicator for workspace tabs (R2 activity).
 *
 * Derived ONLY from the in-memory conversation-activity projection (live run
 * registry, pending approvals, engine state) - never from persisted rows.
 * Rendered as a sibling of the top-strip tab button so the tab's accessible
 * name stays exactly its label; no focus, navigation or click side effects.
 *
 * The `role="status"` live region is ALWAYS mounted (empty when idle) and its
 * text content changes on state transitions. Screen readers reliably observe
 * content changes on an existing live region, whereas a live region inserted
 * into the DOM on demand is often missed.
 */
import { cn } from "../../../lib/utils";
import {
  liveActivityOf,
  type ConversationActivityEntry,
  type LiveActivityState,
} from "../../chat/state/conversationActivity";

const LABELS: Record<LiveActivityState, string> = {
  "needs-approval": "Needs approval",
  running: "Running",
  failed: "Failed",
};

const COLORS: Record<LiveActivityState, string> = {
  "needs-approval": "bg-warning",
  running: "bg-primary animate-pulse",
  failed: "bg-destructive",
};

/** Highest-priority live state across a set of activity entries. */
export function aggregateActivity(
  entries: readonly (ConversationActivityEntry | undefined)[],
): LiveActivityState | null {
  const states = entries.map(liveActivityOf).filter((s): s is LiveActivityState => s !== null);
  if (states.includes("needs-approval")) return "needs-approval";
  if (states.includes("running")) return "running";
  if (states.includes("failed")) return "failed";
  return null;
}

export function ActivityIndicator({ state }: { state: LiveActivityState | null }) {
  return (
    <span
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-activity={state ?? undefined}
      title={state ? LABELS[state] : undefined}
      className={cn("shrink-0", state ? cn("size-1.5 rounded-full", COLORS[state]) : "sr-only")}
    >
      <span className="sr-only">{state ? LABELS[state] : ""}</span>
    </span>
  );
}
