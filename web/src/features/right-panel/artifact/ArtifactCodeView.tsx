/**
 * Code view of one Artifact version: the exact fence body, unhighlighted and
 * untransformed.
 *
 * "Exact" is the contract: no trimming, no re-indentation, no line numbers
 * baked into the text, no truncation. The block scrolls instead of being cut,
 * so what the reader copies is what the conversation stored. Rendering is a
 * plain `<pre>`: no HTML/SVG source is ever interpreted here.
 */

export function ArtifactCodeView({
  source,
  language,
}: {
  /** The fence body exactly as resolved. */
  source: string;
  /** Fence language, shown as a label only. */
  language?: string;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="artifact-code-view">
      {language ? (
        <span className="shrink-0 px-3 pt-2 text-2xs uppercase tracking-wide text-muted-foreground">
          {language}
        </span>
      ) : null}
      <pre
        data-testid="artifact-code"
        className="min-h-0 flex-1 overflow-auto whitespace-pre p-3 font-mono text-xs leading-relaxed text-foreground"
      >
        <code>{source}</code>
      </pre>
    </div>
  );
}
