import { Globe } from "lucide-react";
import { rightPanelConfig } from "../config";
import type { BrowserTabRecord } from "../state/rightPanelStore";
import { openExternalLink } from "../state/openChatLink";

/**
 * Browser tab placeholder. P3 owns the real surface: the Agent Browser page
 * tabs, toolbar and live Canvas viewport fed by the backend relay. No browser
 * session is started or contacted here - the placeholder only proves the tab
 * record (target URL) and keeps public links one click from the OS browser.
 */
export function BrowserSurface({ tab }: { tab: BrowserTabRecord }) {
  return (
    <section
      data-testid="right-panel-browser"
      data-tab-id={tab.id}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
    >
      <Globe aria-hidden="true" className="size-6 text-muted-foreground/60" />
      <h2 className="text-sm font-medium text-foreground">Browser</h2>
      <div className="flex w-full max-w-80 min-w-0 flex-col gap-1">
        <span className="text-2xs uppercase tracking-wide text-muted-foreground">
          {rightPanelConfig.copy.browserAddress}
        </span>
        <span
          data-testid="browser-target-url"
          title={tab.url || undefined}
          className="truncate rounded-md border border-border/60 bg-muted/30 px-2 py-1 font-mono text-xs text-foreground"
        >
          {tab.url || rightPanelConfig.copy.browserBlank}
        </span>
      </div>
      <button
        type="button"
        data-testid="browser-open-external"
        disabled={!tab.url}
        onClick={() => {
          if (tab.url) openExternalLink(tab.url);
        }}
        className="rounded-md border border-border/60 bg-background px-3 py-1 text-xs text-foreground outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40"
      >
        {rightPanelConfig.copy.openExternal}
      </button>
      <p className="max-w-60 text-xs text-muted-foreground">
        {rightPanelConfig.copy.browserPlaceholder}
      </p>
    </section>
  );
}
