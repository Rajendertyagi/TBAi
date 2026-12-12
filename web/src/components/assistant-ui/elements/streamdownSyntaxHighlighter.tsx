"use client";

/**
 * Custom `SyntaxHighlighter` for Streamdown adapter wiring (Phase 1).
 *
 * Why this exists: core Streamdown calls `plugins.code.highlight()` only
 * inside its own `HighlightedCodeBlockBody`, which the assistant-ui wrapper
 * adapter bypasses entirely when custom `CodeHeader`/`pre`+`code` are
 * present. Plugin highlighting therefore never runs unless we supply this
 * component (Phase 0 BLOCKER, proven in `docs/phase-0-evidence.md`).
 *
 * Contract: `highlight()` is called from a layout effect (never during
 * render), keyed by code+language+theme+incomplete — never by the fresh
 * `components` object identity. Sync results and async callbacks are both
 * handled; stale callbacks are dropped by a lineage guard. While a
 * streaming fence grows by prefix extension, the previous highlighted
 * result stays on screen until the new one lands (never plain text).
 * The plugin
 * swallows errors and never calls back on failure, so the callback races
 * `HIGHLIGHT_TIMEOUT_MS` → plain fallback; a late callback after timeout
 * is accepted as an upgrade. The fence budget (`boundCodeFence`) applies
 * BEFORE highlighting; `CodeHeader` still receives the full fence from
 * the adapter, so copy fidelity is unchanged.
 */

import { useLayoutEffect, useMemo, useState, type CSSProperties, type FC } from "react";
import type { SyntaxHighlighterProps } from "@assistant-ui/react-streamdown";
import type { CodeHighlighterPlugin, HighlightResult } from "@streamdown/code";
import { useIsCodeFenceIncomplete } from "streamdown";
import { toolsConfig } from "@/config/tools";
import { boundCodeFence } from "@/components/assistant-ui/elements/codeFenceBudget";
import { SHIKI_THEME, useCodePlugin } from "@/components/assistant-ui/elements/streamdownEngines";

/**
 * How long to wait for the async highlight callback before falling back to
 * plain text. Chosen at Phase 1 implementation (3s): Phase 0 had no
 * production highlighter to tune against (its spike resolved warm in
 * under a second). Cold-grammar first fences can exceed a second; 3s
 * keeps the fallback rare without leaving a broken fence unstyled
 * forever. Revisit from Phase 6 CPU profiles if first-fence latency
 * shows up hot.
 */
const HIGHLIGHT_TIMEOUT_MS = 3000;

/** kebab-case style key -> camelCase; `--*` custom properties pass through. */
function toCamelStyle(htmlStyle: Record<string, string>): CSSProperties {
  const style: Record<string, string> = {};
  for (const [key, value] of Object.entries(htmlStyle)) {
    if (key.startsWith("--")) {
      style[key] = value;
    } else {
      style[key.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())] = value;
    }
  }
  return style as CSSProperties;
}

interface TokenStyle {
  readonly content: string;
  readonly style: CSSProperties;
  readonly key: string;
  /** Cumulative char offset within the line (stable React key). */
  readonly offset: number;
}

/** Merges adjacent same-style tokens (fewer DOM nodes, same rendering). */
function mergeLineTokens(line: HighlightResult["tokens"][number]): TokenStyle[] {
  const merged: TokenStyle[] = [];
  let offset = 0;
  for (const token of line) {
    const style: CSSProperties = token.htmlStyle
      ? toCamelStyle(token.htmlStyle)
      : token.color
        ? { color: token.color }
        : {};
    const key = JSON.stringify([
      token.color ?? "",
      token.bgColor ?? "",
      token.fontStyle ?? 0,
      token.htmlStyle ?? null,
    ]);
    const last = merged[merged.length - 1];
    if (last && last.key === key) {
      merged[merged.length - 1] = { ...last, content: last.content + token.content };
    } else {
      merged.push({ content: token.content, style, key, offset });
    }
    offset += token.content.length;
  }
  return merged;
}

interface HighlighterInnerProps extends SyntaxHighlighterProps {
  /** Test seam: inject a fake plugin / shorten the timeout. */
  readonly pluginOverride?: CodeHighlighterPlugin | null;
  readonly highlightTimeoutMs?: number;
}

/**
 * The highlighter with an injectable plugin (tests). Production rendering
 * goes through `StreamdownSyntaxHighlighter`, which reads the loader's
 * singleton via `useCodePlugin`.
 */
export const SyntaxHighlighterWithPlugin: FC<HighlighterInnerProps> = ({
  code,
  language,
  components: { Pre, Code },
  pluginOverride,
  highlightTimeoutMs = HIGHLIGHT_TIMEOUT_MS,
}) => {
  const isIncomplete = useIsCodeFenceIncomplete();
  const loaderPlugin = useCodePlugin();
  const plugin = pluginOverride !== undefined ? pluginOverride : loaderPlugin;

  const bounded = useMemo(() => boundCodeFence(code), [code]);
  // One trailing newline is fence syntax, not a row: tokenizing it would
  // add a phantom empty line (the legacy highlighter trimmed likewise).
  const displayCode = useMemo(() => bounded.code.replace(/\r?\n$/, ""), [bounded.code]);
  const key = `${language}\n${bounded.code}\n${isIncomplete ? "1" : "0"}`;

  const [highlighted, setHighlighted] = useState<{
    key: string;
    code: string;
    language: string;
    result: HighlightResult;
  } | null>(null);
  const [timedOutKey, setTimedOutKey] = useState<string | null>(null);

  // Layout effect (not passive): warm microtask callbacks land before
  // paint, so a settled fence never flashes plain text for a frame.
  useLayoutEffect(() => {
    if (!plugin) return;
    let alive = true;
    let settled = false;
    const timer = setTimeout(() => {
      if (alive && !settled) setTimedOutKey(key);
    }, highlightTimeoutMs);

    const accept = (result: HighlightResult) => {
      if (!alive) return;
      settled = true;
      clearTimeout(timer);
      setTimedOutKey((current) => (current === key ? null : current));
      setHighlighted({ key, code: displayCode, language, result });
    };

    const sync = plugin.highlight(
      {
        code: displayCode,
        // The plugin normalizes unknown languages to plain text itself.
        language: language as Parameters<CodeHighlighterPlugin["highlight"]>[0]["language"],
        themes: [...SHIKI_THEME],
        isIncomplete,
      },
      accept,
    );
    if (sync) accept(sync);

    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // `components` (Pre/Code) identity is deliberately NOT a dependency:
    // the adapter hands a fresh object per render and re-highlighting on
    // identity change would re-tokenize every fence per token.
  }, [plugin, displayCode, language, isIncomplete, key, highlightTimeoutMs]);

  const exactResult = highlighted && highlighted.key === key ? highlighted.result : null;
  // Streaming append: while the new highlight is in flight, keep showing
  // the previous result when the new code extends it (prefix growth) —
  // never regress a coloured fence to plain text on every delta.
  const prefixKeptResult =
    !exactResult &&
    highlighted &&
    highlighted.language === language &&
    highlighted.code.length > 0 &&
    displayCode.startsWith(highlighted.code)
      ? highlighted.result
      : null;
  // Timeout wins over prefix retention: if the new highlight never lands
  // (plugin swallows errors), drop the retained result so the CURRENT
  // code shows plainly instead of freezing on older shorter code as
  // "ready". A late callback still upgrades (accept clears the timeout).
  const timedOut = timedOutKey === key;
  const activeResult = timedOut ? null : (exactResult ?? prefixKeptResult);
  const showPlain = activeResult === null;
  const highlightState = timedOut ? "timeout" : activeResult ? "ready" : "pending";

  const mergedLines = activeResult ? activeResult.tokens.map(mergeLineTokens) : [];
  const lineKeys: string[] = [];
  let lineOffset = 0;
  for (const line of mergedLines) {
    lineKeys.push(String(lineOffset));
    lineOffset += line.reduce((total, token) => total + token.content.length, 0) + 1;
  }

  return (
    <div className="aui-code-block" data-highlight-state={highlightState}>
      <Pre>
        <Code>
          {showPlain || !activeResult
            ? displayCode
            : mergedLines.map((line, lineIndex) => (
                <span key={lineKeys[lineIndex]} className="line">
                  {line.map((token) => (
                    <span
                      key={token.offset}
                      className="dark:text-[var(--shiki-dark)]! dark:bg-[var(--shiki-dark-bg)]!"
                      style={token.style}
                    >
                      {token.content}
                    </span>
                  ))}
                  {lineIndex < mergedLines.length - 1 ? "\n" : null}
                </span>
              ))}
        </Code>
      </Pre>
      {bounded.truncated && (
        <p
          role="status"
          className="aui-code-truncated border-border/50 text-muted-foreground border-t px-3.5 py-1.5 text-2xs"
        >
          {toolsConfig.copy.status.codeFenceTruncated(bounded.omitted)}
        </p>
      )}
    </div>
  );
};

/** Production highlighter: loader singleton plugin, plain fallback until ready. */
export const StreamdownSyntaxHighlighter: FC<SyntaxHighlighterProps> = (props) => (
  <SyntaxHighlighterWithPlugin {...props} />
);

StreamdownSyntaxHighlighter.displayName = "StreamdownSyntaxHighlighter";
