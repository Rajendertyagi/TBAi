/**
 * Presentation of the sandboxed Artifact preview: the iframe and the
 * console/error drawer.
 *
 * The iframe's state (document, token, log) is owned by `useArtifactSandbox`;
 * this component only attaches to it. The iframe is never keyed or
 * conditionally swapped for a different element while the sandbox is active -
 * the hook updates its `srcdoc` in place - and the surface keeps it mounted in
 * every Artifact view (hidden in Code) so a view switch cannot reload the
 * running document. The drawer is exported separately so the surface can
 * render it OUTSIDE that hidden region: console output stays readable in Code
 * view.
 */

import { Loader2 } from "lucide-react";
import { rightPanelConfig } from "../config";
import { ARTIFACT_SANDBOX } from "./artifactHarness";
import type { ArtifactBridgeLog } from "./artifactBridge";
import { ArtifactCompileErrorView } from "./ArtifactStateViews";
import type { ArtifactCompileError } from "./previewRuntime";
import type { ArtifactSandboxHandle } from "./useArtifactSandbox";

const copy = rightPanelConfig.copy;

/** What the drawer needs to offer "Fix with AI" for its latest error. */
export interface ArtifactConsoleFix {
  /** Undefined when this artifact's scope cannot receive a chat. */
  onFixWithAi: (() => boolean) | undefined;
  /** Render-time gates (running, send-disabled, offline). */
  disabled: boolean;
  /** The latest error was already dispatched. */
  sent: boolean;
}

/** Bounded console/error log captured from the sandboxed document. */
export function ArtifactConsoleDrawer({
  log,
  onClear,
  fix,
  compileError,
  compiling,
}: {
  log: ArtifactBridgeLog;
  onClear: () => void;
  /** Omitted when the artifact cannot dispatch a fix. */
  fix?: ArtifactConsoleFix;
  /** TSX/JSX: the latest structured compile failure. */
  compileError?: ArtifactCompileError | null;
  /** TSX/JSX: a compile is in flight. */
  compiling?: boolean;
}) {
  const hasEntries = log.entries.length > 0;
  // A compile failure or an in-flight compile already explains the empty
  // drawer; "No console output yet." beside it would contradict that notice.
  const showEmpty = !hasEntries && !compileError && !compiling;
  return (
    <section
      data-testid="artifact-console"
      aria-label={copy.artifactConsole}
      className="flex max-h-48 shrink-0 flex-col border-t border-border/60 bg-muted/20"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 px-3 py-1">
        <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
          {copy.artifactConsole}
        </span>
        <div className="flex items-center gap-1">
          {fix?.onFixWithAi ? (
            <button
              type="button"
              data-testid="artifact-console-fix"
              disabled={fix.disabled || fix.sent}
              title={fix.disabled ? copy.artifactConsoleFixUnavailable : copy.artifactConsoleFix}
              onClick={() => {
                fix.onFixWithAi?.();
              }}
              className="rounded px-1.5 py-0.5 text-2xs text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
            >
              {fix.sent ? copy.artifactConsoleFixSent : copy.artifactConsoleFix}
            </button>
          ) : null}
          <button
            type="button"
            data-testid="artifact-console-clear"
            onClick={onClear}
            disabled={!hasEntries}
            className="rounded px-1.5 py-0.5 text-2xs text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40"
          >
            {copy.artifactConsoleClear}
          </button>
        </div>
      </header>
      {log.dropped > 0 ? (
        <p
          data-testid="artifact-console-dropped"
          className="shrink-0 px-3 pb-1 text-2xs text-muted-foreground"
        >
          {copy.artifactConsoleDropped(log.dropped)}
        </p>
      ) : null}
      {compileError ? <ArtifactCompileErrorView error={compileError} /> : null}
      {compiling ? (
        <p
          data-testid="artifact-console-compiling"
          className="flex shrink-0 items-center gap-1 px-3 pb-2 text-2xs text-muted-foreground"
        >
          <Loader2 aria-hidden="true" className="size-3 animate-spin" />
          {copy.artifactCompiling}
        </p>
      ) : null}
      {hasEntries ? (
        <ol className="min-h-0 flex-1 overflow-auto px-3 pb-2 font-mono text-2xs">
          {log.entries.map((entry) => (
            <li
              key={entry.seq}
              data-testid="artifact-console-entry"
              data-type={entry.type}
              data-level={entry.level ?? undefined}
              data-seq={entry.seq}
              className={
                entry.type === "error" || entry.level === "error"
                  ? "whitespace-pre-wrap break-words text-destructive"
                  : "whitespace-pre-wrap break-words text-foreground"
              }
            >
              <span className="mr-1 uppercase text-muted-foreground">
                {entry.type === "console" ? entry.level : "error"}
              </span>
              {entry.text}
              {entry.stack ? (
                <span className="mt-0.5 block text-muted-foreground">{entry.stack}</span>
              ) : null}
            </li>
          ))}
        </ol>
      ) : showEmpty ? (
        <p
          data-testid="artifact-console-empty"
          className="px-3 pb-2 text-2xs text-muted-foreground"
        >
          {copy.artifactConsoleEmpty}
        </p>
      ) : null}
    </section>
  );
}

/** The sandboxed iframe for one Artifact surface. */
export function ArtifactSandboxView({ sandbox }: { sandbox: ArtifactSandboxHandle }) {
  return (
    <div
      data-testid="artifact-sandbox"
      data-compiling={sandbox.compiling ? "true" : undefined}
      className="flex min-h-0 flex-1 flex-col"
    >
      <iframe
        ref={sandbox.iframeRef}
        title={copy.artifactSandboxTitle}
        data-testid="artifact-sandbox-iframe"
        data-kind={sandbox.kind ?? undefined}
        // The whole isolation contract: scripts run, but the document keeps
        // an opaque origin and cannot navigate the app.
        sandbox={ARTIFACT_SANDBOX}
        srcDoc={sandbox.srcdoc ?? undefined}
        className="min-h-0 w-full flex-1 border-0 bg-white"
      />
    </div>
  );
}
