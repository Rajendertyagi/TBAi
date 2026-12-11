"use client";

/**
 * Custom mermaid renderer for Streamdown adapter wiring (Phase 1, minimal).
 *
 * The wrapper adapter bypasses core's mermaid rendering, so a ```mermaid
 * fence needs this `componentsByLanguage.mermaid` renderer (Phase 0 proved
 * the fence otherwise renders as code). The engine is the lazily imported
 * `@streamdown/mermaid` singleton — never a `plugins.mermaid` entry, and
 * never a second direct `mermaid` dependency (plan locked decision).
 *
 * Renders are serialized through a promise queue (the engine is not
 * abortable; a rejected render resumes the queue, never poisons it, and
 * stale results are dropped by lineage guard). `getMermaid()` is called
 * inside the queued task. Zoom/pan and theme subscription are Phase 4;
 * this renderer is deliberately minimal: skeleton while incomplete or
 * loading, SVG when ready, error card with retry + source on failure.
 */

import { useEffect, useState, type FC } from "react";
import type { SyntaxHighlighterProps } from "@assistant-ui/react-streamdown";
import { useIsCodeFenceIncomplete } from "streamdown";
import { loadMermaidPlugin } from "@/components/assistant-ui/elements/streamdownEngines";

/** Serializes engine renders; a rejection never poisons the queue. */
let renderQueue: Promise<unknown> = Promise.resolve();

function enqueueRender(task: () => Promise<string>): Promise<string> {
  const run = renderQueue.then(task, task);
  renderQueue = run.catch(() => undefined);
  return run;
}

/** Monotonic render ids (sanitized — no `useId` colons in DOM ids). */
let mermaidCounter = 0;

type MermaidState =
  | { status: "loading" }
  | { status: "ready"; svg: string }
  | { status: "error"; message: string };

/** The `componentsByLanguage.mermaid` SyntaxHighlighter slot. */
export const StreamdownMermaidRenderer: FC<SyntaxHighlighterProps> = ({
  code,
  components: { Pre, Code },
}) => {
  const isIncomplete = useIsCodeFenceIncomplete();
  const [state, setState] = useState<MermaidState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    enqueueRender(async () => {
      const plugin = await loadMermaidPlugin();
      const instance = plugin.getMermaid();
      const rendered = await instance.render(`tbai-mermaid-${attempt}-${++mermaidCounter}`, code);
      return rendered.svg;
    })
      .then((svg) => {
        if (alive) setState({ status: "ready", svg });
      })
      .catch((cause: unknown) => {
        if (alive) {
          setState({
            status: "error",
            message: cause instanceof Error ? cause.message : String(cause),
          });
        }
      });
    return () => {
      alive = false;
    };
  }, [code, attempt]);

  if (state.status === "ready") {
    return (
      <div
        className="aui-mermaid overflow-x-auto"
        data-testid="streamdown-mermaid"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG comes from the @streamdown/mermaid singleton, which renders with securityLevel "strict" and suppressErrorRendering (plugin defaults); SVG injection is the only way to display engine output, and model-authored source cannot inject markup through the strict engine.
        dangerouslySetInnerHTML={{ __html: state.svg }}
      />
    );
  }

  if (state.status === "error") {
    return (
      <div className="aui-mermaid-error border-border/50 bg-muted/30 rounded-b-xl border border-t-0 p-3.5">
        <p role="alert" className="text-destructive text-sm">
          {state.message}
        </p>
        <button
          type="button"
          className="mt-2 text-sm underline underline-offset-2"
          onClick={() => setAttempt((value) => value + 1)}
        >
          Retry
        </button>
        <details className="mt-2">
          <summary className="text-muted-foreground cursor-pointer text-xs">Source</summary>
          <Pre>
            <Code>{code}</Code>
          </Pre>
        </details>
      </div>
    );
  }

  // Loading / incomplete skeleton: plain source through the adapter
  // Pre/Code so layout holds while the engine renders (or streams).
  return (
    <div aria-busy={isIncomplete ? undefined : true} data-testid="streamdown-mermaid-loading">
      <Pre>
        <Code>{code}</Code>
      </Pre>
    </div>
  );
};

StreamdownMermaidRenderer.displayName = "StreamdownMermaidRenderer";
