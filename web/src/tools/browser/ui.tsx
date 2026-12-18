import { useState } from "react";
import type { ToolCallMessagePartComponent, ToolCallMessagePartProps } from "@assistant-ui/react";
import { BackendToolView } from "../filesystem/ui";
import { BoundedBody } from "@/tools/body-budget";
import { toolsConfig } from "@/config/tools";
import { resolveApiUrl } from "@/lib/platform";

type AnyArgs = Record<string, unknown>;
type AnyResult = unknown;
type AnyProps = ToolCallMessagePartProps<AnyArgs, AnyResult>;

/**
 * What a screenshot result carries: identity and shape only. The image bytes
 * live in the backend's bounded media store; a host path is never sent.
 */
export type BrowserScreenshot = {
  screenshotId: string;
  mimeType: string;
  bytes: number;
};

type BrowserResult = {
  action: string;
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  screenshot?: BrowserScreenshot;
};

/** The backend media route that serves registered screenshots. */
export const BROWSER_SCREENSHOT_ROUTE = "/api/workbench/screenshots";

/**
 * Absolute URL of one screenshot in the current runtime.
 *
 * In the browser this is a same-origin path; in packaged Tauri it resolves
 * against the verified backend origin. The id is opaque and URL-encoded, so a
 * malformed id can never add path segments.
 */
export function screenshotUrl(screenshot: BrowserScreenshot): string {
  return resolveApiUrl(
    `${BROWSER_SCREENSHOT_ROUTE}/${encodeURIComponent(screenshot.screenshotId)}`,
  );
}

/**
 * Render-only browser tool views. Execution happens server-side (the
 * agent-browser CLI); these cards only display the structured result.
 *
 * A screenshot renders as a BOUNDED image fetched from the media route - not
 * as the host path it used to print - and a failed fetch (expired or evicted
 * bytes) falls back to a plain status line instead of a broken image.
 */
function browserTitle(args: AnyArgs): string {
  const action = String(args.action ?? "");
  const detail = [args.url, args.ref, args.key, args.prompt, args.text]
    .filter(Boolean)
    .map(String)[0];
  return `browser · ${action}${detail ? ` ${detail}` : ""}`;
}

/** One screenshot, bounded, with an expired fallback for a 404. */
export function ScreenshotView({ screenshot }: { screenshot: BrowserScreenshot }) {
  const [expired, setExpired] = useState(false);
  if (expired) {
    return (
      <div className="text-muted-foreground" role="status">
        {toolsConfig.copy.status.screenshotExpired}
      </div>
    );
  }
  return (
    <img
      src={screenshotUrl(screenshot)}
      alt={toolsConfig.copy.status.screenshotAlt}
      // Bounded both ways: a huge viewport capture must not push the chat
      // layout around, and object-contain keeps it readable without cropping.
      className="max-h-96 max-w-full rounded-md border border-border object-contain"
      onError={() => setExpired(true)}
    />
  );
}

export function browserSummary(result: AnyResult) {
  const r = result as BrowserResult | undefined;
  if (!r) return null;

  if (r.screenshot) {
    return (
      <div className="space-y-1">
        <ScreenshotView screenshot={r.screenshot} />
        <div className="text-muted-foreground">
          {r.ok
            ? toolsConfig.copy.status.screenshotSaved
            : toolsConfig.copy.status.screenshotFailed}
        </div>
        {r.stdout ? <BoundedBody text={r.stdout} /> : null}
      </div>
    );
  }

  // Bounded, and it says so when it cuts. This used to be a hardcoded
  // `slice(0, 4000)` with no notice at all, so a reader of a long page scrape
  // or a verbose CLI saw a block that stopped mid-sentence and had no way to
  // know it was one fortieth of what the tool returned - a silent truncation
  // reads as a complete answer.
  const output = [r.stdout, r.stderr].filter(Boolean).join("\n");
  return <BoundedBody text={output} empty={r.ok ? "ok" : `exit ${r.exitCode ?? "?"}`} />;
}

export const BrowserToolUI: ToolCallMessagePartComponent = (p: AnyProps) => (
  <BackendToolView
    title={browserTitle(p.args)}
    args={p.args}
    result={p.result}
    status={p.status}
    isError={p.isError}
    approval={p.approval}
    respondToApproval={p.respondToApproval}
    runningLabel={toolsConfig.copy.running.browsing}
    summarize={browserSummary}
  />
);

export const BrowserActionToolUI: ToolCallMessagePartComponent = (p: AnyProps) => (
  <BackendToolView
    title={browserTitle(p.args)}
    args={p.args}
    result={p.result}
    status={p.status}
    isError={p.isError}
    approval={p.approval}
    respondToApproval={p.respondToApproval}
    runningLabel={toolsConfig.copy.running.acting}
    summarize={browserSummary}
  />
);
