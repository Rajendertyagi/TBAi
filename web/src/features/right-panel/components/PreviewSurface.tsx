import { MonitorPlay } from "lucide-react";
import { rightPanelConfig } from "../config";

/**
 * Preview tab scaffold. P4 owns the real surface: a sandboxed `<iframe srcDoc>`
 * without `allow-same-origin`, its nonce-validated console bridge and the
 * artifact picker. Nothing renders artifacts yet.
 */
export function PreviewSurface() {
  const meta = rightPanelConfig.tabs.preview;
  return (
    <section
      role="tabpanel"
      id="right-panel-panel-preview"
      aria-labelledby="right-panel-tab-preview"
      data-testid="right-panel-preview"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
    >
      <MonitorPlay aria-hidden="true" className="size-6 text-muted-foreground/60" />
      <h2 className="text-sm font-medium text-foreground">{meta.title}</h2>
      <p className="max-w-60 text-xs text-muted-foreground">{meta.description}</p>
    </section>
  );
}
