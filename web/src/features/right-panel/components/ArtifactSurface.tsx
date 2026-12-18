import { Copy, Download, ExternalLink, MonitorPlay } from "lucide-react";
import { cn } from "../../../lib/utils";
import { rightPanelConfig } from "../config";
import { useRightPanelStore, type ArtifactTabRecord } from "../state/rightPanelStore";

const ACTION_CLASS =
  "flex items-center gap-1 rounded-md border border-border/60 bg-background px-2 py-1 text-xs text-foreground outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40";

/**
 * Artifact tab placeholder. P4 owns the real renderer: the sandboxed
 * `<iframe srcDoc>` WITHOUT `allow-same-origin`, its source-validated console
 * bridge and the artifact version switcher. This surface keeps the tab's
 * identity visible (the exact conversation/message/part it came from), the
 * Visual/Code selection, and the toolbar the renderer will fill in.
 */
export function ArtifactSurface({ tab }: { tab: ArtifactTabRecord }) {
  const view = useRightPanelStore((s) => s.artifactView);
  const setView = useRightPanelStore((s) => s.setArtifactView);
  const { conversationId, messageId, partId } = tab.artifactRef;
  const unavailable = rightPanelConfig.copy.artifactUnavailable;

  return (
    <section
      data-testid="right-panel-artifact"
      data-tab-id={tab.id}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
    >
      <MonitorPlay aria-hidden="true" className="size-6 text-muted-foreground/60" />
      <h2 className="text-sm font-medium text-foreground">{rightPanelConfig.copy.artifactTitle}</h2>
      <div className="flex w-full max-w-80 min-w-0 flex-col gap-1">
        <span className="text-2xs uppercase tracking-wide text-muted-foreground">
          {rightPanelConfig.copy.artifactRef}
        </span>
        <span
          data-testid="artifact-source-ref"
          data-conversation-id={conversationId}
          data-message-id={messageId}
          data-part-id={partId}
          className="truncate rounded-md border border-border/60 bg-muted/30 px-2 py-1 font-mono text-xs text-foreground"
          title={`${conversationId} / ${messageId} / ${partId}`}
        >
          {conversationId} / {messageId} / {partId}
        </span>
      </div>

      <div
        role="group"
        aria-label="Artifact view"
        data-testid="artifact-view-toggle"
        className="flex items-center gap-0.5 rounded-md bg-muted/50 p-0.5"
      >
        {(["visual", "code"] as const).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={view === option}
            data-view={option}
            onClick={() => setView(option)}
            className={cn(
              "rounded px-2 py-0.5 text-xs outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-ring",
              view === option
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option === "visual"
              ? rightPanelConfig.copy.artifactVisual
              : rightPanelConfig.copy.artifactCode}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-1">
        <button
          type="button"
          disabled
          title={rightPanelConfig.copy.copyUnavailable}
          className={ACTION_CLASS}
        >
          <Copy aria-hidden="true" className="size-3" />
          {rightPanelConfig.copy.copyCode}
        </button>
        <button
          type="button"
          disabled
          title={rightPanelConfig.copy.copyUnavailable}
          className={ACTION_CLASS}
        >
          <Download aria-hidden="true" className="size-3" />
          {rightPanelConfig.copy.download}
        </button>
        <button type="button" disabled title={unavailable} className={ACTION_CLASS}>
          <ExternalLink aria-hidden="true" className="size-3" />
          {rightPanelConfig.copy.openExternal}
        </button>
      </div>

      <p className="max-w-60 text-xs text-muted-foreground">{unavailable}</p>
    </section>
  );
}
