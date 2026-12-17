import { Globe } from "lucide-react";
import { rightPanelConfig } from "../config";

/**
 * Browser tab scaffold. P3 owns the real surface: the Agent Browser page tabs,
 * toolbar and live Canvas viewport fed by the backend relay. No browser session
 * is started or contacted here.
 */
export function BrowserSurface() {
  const meta = rightPanelConfig.tabs.browser;
  return (
    <section
      role="tabpanel"
      id="right-panel-panel-browser"
      aria-labelledby="right-panel-tab-browser"
      data-testid="right-panel-browser"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
    >
      <Globe aria-hidden="true" className="size-6 text-muted-foreground/60" />
      <h2 className="text-sm font-medium text-foreground">{meta.title}</h2>
      <p className="max-w-60 text-xs text-muted-foreground">{meta.description}</p>
    </section>
  );
}
