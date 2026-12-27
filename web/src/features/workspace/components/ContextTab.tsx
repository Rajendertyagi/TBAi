/**
 * One tab in the top workspace-context strip (project or `Chats`).
 *
 * Presentational only: selection, pending and close affordances are supplied
 * by `ContextTabsView`. Extracted from `ContextTabs.tsx` for file-size hygiene
 * (R2h audit follow-up); behavior is unchanged.
 */
import type { ReactNode } from "react";
import { RefreshCw, X } from "lucide-react";
import { cn } from "../../../lib/utils";
import type { LiveActivityState } from "../../chat/state/conversationActivity";
import { ActivityIndicator } from "./ActivityIndicator";

export function ContextTab({
  active,
  pending = false,
  activity = null,
  icon,
  label,
  title,
  onClick,
  onClose,
  closeLabel,
}: {
  active: boolean;
  pending?: boolean;
  /** Live activity aggregated from this context's conversations (never persisted). */
  activity?: LiveActivityState | null;
  icon: ReactNode;
  label: string;
  title: string;
  onClick: () => void;
  onClose?: () => void;
  closeLabel?: string;
}) {
  return (
    <div
      className={cn(
        "group flex h-6 max-w-[9rem] shrink-0 items-center rounded transition-colors",
        active
          ? "bg-[var(--sidebar-row-active)] text-foreground"
          : "text-muted-foreground hover:bg-[var(--sidebar-row-hover-soft)] hover:text-foreground",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        aria-busy={pending || undefined}
        data-pending={pending ? "true" : undefined}
        title={title}
        onClick={onClick}
        className="flex h-full min-w-0 items-center gap-1 rounded px-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <span aria-hidden="true" className="shrink-0">
          {pending ? <RefreshCw className="size-3.5 animate-spin" /> : icon}
        </span>
        <span className="truncate">{label}</span>
      </button>
      {/* Sibling of the tab button: keeps the tab's accessible name exactly
          `label` (getByRole("tab", { name: "Alpha" })) while exposing the live
          state via role="status". */}
      <ActivityIndicator state={activity} />
      {onClose && (
        <button
          type="button"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
          className={cn(
            "mr-0.5 flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-[var(--sidebar-row-hover-soft)] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring",
            // The active tab's close is always visible; inactive tabs reveal it
            // on hover/focus so the strip stays quiet.
            active ? "opacity-100" : "opacity-0 group-hover:opacity-100",
          )}
        >
          <X aria-hidden="true" className="size-3" />
        </button>
      )}
    </div>
  );
}
