/**
 * Preview rendering for one resolved Artifact source, by kind, through
 * existing TBAi renderers only:
 *
 * - Markdown goes through the app's Streamdown configuration (sanitized
 *   rehype chain, lazy code/math engines, the TBAi code dispatcher).
 * - JSON is pretty-printed and bounded.
 * - Mermaid reuses TBAi's own Mermaid renderer core.
 * - HTML and SVG are owned by the Artifact surface, which renders them in a
 *   sandboxed iframe (P4a-3). Reaching this renderer with one is a routing
 *   bug, so it falls back to plain Code - the safe direction: never execute
 *   source in the parent DOM.
 * - Anything else is plain code.
 */

import { useMemo } from "react";
import { defaultComponents, Streamdown } from "streamdown";
import { MermaidRendererInner } from "../../../components/assistant-ui/elements/streamdownMermaid";
import { StreamdownCode } from "../../../components/assistant-ui/elements/streamdownCode";
import { useStreamdownPlugins } from "../../../components/assistant-ui/elements/streamdownPlugins";
import { buildRehypePlugins, MARKDOWN_IMAGE_HOSTS } from "../../../config/markdown";
import { rightPanelConfig } from "../config";
import { ArtifactCodeView } from "./ArtifactCodeView";
import { formatArtifactJson } from "./jsonPreview";
import type { ArtifactKind } from "../state/artifactSource";

/** A resolved source, as the preview renders it. */
export interface ArtifactPreviewSource {
  kind: ArtifactKind;
  language: string;
  source: string;
}

/**
 * The rehype chain for artifact markdown: the same policy as chat markdown
 * (native steps kept, protocols narrowed, no data images). Module scope, and
 * origin-guarded because unit tests import this tree without a DOM.
 */
const MARKDOWN_REHYPE_PLUGINS = buildRehypePlugins(
  MARKDOWN_IMAGE_HOSTS,
  typeof window === "undefined" ? null : window.location.origin,
);

/** Native code parts the Mermaid renderer's skeleton and error source use. */
const NATIVE_CODE_PARTS = {
  Pre: defaultComponents.pre,
  Code: defaultComponents.code,
};

/** Markdown through Streamdown, with the app's policy and engine loading. */
function MarkdownPreview({ source }: { source: string }) {
  const plugins = useStreamdownPlugins(source);
  // A new object only when the loader's own identity changes: `plugins` is
  // reference-compared by Streamdown's root memo.
  const streamdownPlugins = useMemo(() => ({ ...plugins }), [plugins]);
  const components = useMemo(() => ({ code: StreamdownCode }), []);
  return (
    <div data-testid="artifact-markdown" className="min-w-0">
      <Streamdown
        mode="static"
        className="aui-md"
        plugins={streamdownPlugins}
        rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
        components={components}
      >
        {source}
      </Streamdown>
    </div>
  );
}

/** Pretty-printed, bounded JSON; invalid JSON stays verbatim and is labeled. */
function JsonPreview({ source }: { source: string }) {
  const { bounded, valid } = formatArtifactJson(source);
  return (
    <div data-testid="artifact-json" data-valid={valid} className="flex min-w-0 flex-col gap-1">
      {!valid ? (
        <p className="text-xs text-muted-foreground">{rightPanelConfig.copy.artifactInvalidJson}</p>
      ) : null}
      <pre className="overflow-auto whitespace-pre rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-xs leading-relaxed text-foreground">
        <code>{bounded.text}</code>
      </pre>
      {bounded.truncated ? (
        <p role="status" className="text-2xs text-muted-foreground">
          {rightPanelConfig.copy.artifactJsonTruncated(bounded.omitted)}
        </p>
      ) : null}
    </div>
  );
}

/** TBAi's own Mermaid renderer core, outside the chat runtime. */
function MermaidPreview({ source }: { source: string }) {
  return (
    <div data-testid="artifact-mermaid" className="min-w-0">
      <MermaidRendererInner code={source} components={NATIVE_CODE_PARTS} isIncomplete={false} />
    </div>
  );
}

/** Render one resolved source in Preview. */
export function ArtifactPreview({ resolved }: { resolved: ArtifactPreviewSource }) {
  switch (resolved.kind) {
    case "markdown":
      return <MarkdownPreview source={resolved.source} />;
    case "json":
      return <JsonPreview source={resolved.source} />;
    case "mermaid":
      return <MermaidPreview source={resolved.source} />;
    // The Artifact surface renders these in the sandboxed iframe and never
    // routes them here; if that ever regresses, show the source, not a blank.
    // (TSX/JSX included: the parent DOM must never execute them either.)
    case "html":
    case "svg":
    case "tsx":
    case "jsx":
    case "code":
      return <ArtifactCodeView source={resolved.source} language={resolved.language} />;
  }
}
