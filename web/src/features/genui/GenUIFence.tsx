/**
 * The GenUI fence block (Phase 2).
 *
 * Owner: `web/src/features/genui/`. Loaded lazily by `streamdownGenUI.tsx`;
 * never imported eagerly by the chat surface.
 *
 * Phase 2 owns: parsing through `parseSpec`, the last-good spec, progressive
 * rendering through `JSONUIProvider` + `Renderer` seeded from `spec.state`,
 * the "Building UI..." affordance while streaming, the raw view on parse
 * failure, and the reasoning plain-code gate. The toolbar, error boundary and
 * per-block LRU are Phase 3.
 */

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { autoFixSpec, validateSpec } from "@json-render/core";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { genUiCatalog } from "@shared/genui/catalog";
import { GENUI_MAX_ELEMENTS, GENUI_MAX_SOURCE_CHARS } from "@/config/markdown";
import { boundCodeFence } from "@/components/assistant-ui/elements/codeFenceBudget";
import { GenUIFallback, registry } from "./registry";
import { GenUIReasoningContext } from "./context";
import { genUiComponentPropNames } from "@shared/genui/catalog";
import { createSpecParser } from "./parseSpec";

export interface GenUIFenceProps {
  readonly code: string;
  readonly isIncomplete: boolean;
  /** Block identity from `resolveFenceIdentity`, or null when ambiguous. */
  readonly identity: string | null;
}

const CAPS = { maxChars: GENUI_MAX_SOURCE_CHARS, maxElements: GENUI_MAX_ELEMENTS } as const;

/**
 * The catalog's component names: the claim rule's "known received type" set.
 * Module scope so the parser's identity is stable across renders.
 */
const KNOWN_TYPES: ReadonlySet<string> = new Set(Object.keys(genUiComponentPropNames));

/** At most one render per animation frame; the final value always lands. */
function useFrameThrottled(value: string): string {
  const [shown, setShown] = useState(value);
  const latest = useRef(value);
  latest.current = value;
  const frame = useRef<number | null>(null);
  useEffect(() => {
    if (value === shown || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      setShown(latest.current);
    });
  }, [value, shown]);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );
  return shown;
}

export function GenUIFence({ code, isIncomplete, identity }: GenUIFenceProps) {
  const inReasoning = useContext(GenUIReasoningContext);
  const throttledCode = useFrameThrottled(code);
  const parser = useMemo(() => createSpecParser({ caps: CAPS, knownTypes: KNOWN_TYPES }), []);
  const parsed = useMemo(() => parser.push(throttledCode), [parser, throttledCode]);
  const spec =
    parsed.status === "ready" ? parsed.spec : parsed.status === "invalid" ? parsed.lastGood : null;

  const wasIncomplete = useRef(isIncomplete);
  const [settleWarnings, setSettleWarnings] = useState<readonly string[]>([]);

  // Non-blocking settle pass: warnings only, never a render block.
  useEffect(() => {
    const settled = wasIncomplete.current && !isIncomplete;
    wasIncomplete.current = isIncomplete;
    if (!settled || spec === null) return;
    const fixed = autoFixSpec(spec, { lossy: false });
    const structural = validateSpec(fixed.spec);
    const catalog = genUiCatalog.validate(fixed.spec);
    setSettleWarnings([
      ...fixed.fixes,
      ...structural.issues.map((issue) => `${issue.severity}: ${issue.message}`),
      ...(catalog.success
        ? []
        : [catalog.error?.message.slice(0, 400) ?? "Catalog validation failed"]),
    ]);
  }, [isIncomplete, spec]);

  const bounded = useMemo(() => boundCodeFence(code), [code]);

  if (inReasoning) {
    // A spec fence inside a reasoning panel is plain code, never an
    // interactive card.
    return (
      <pre data-genui-reasoning-code className="overflow-x-auto text-xs">
        {bounded.code}
      </pre>
    );
  }

  const rawView = (
    <div data-genui-raw className="border-border/50 rounded-lg border p-2">
      <pre className="overflow-x-auto text-xs">{bounded.code}</pre>
      {parsed.status === "invalid" ? (
        <ul className="text-destructive mt-2 list-disc ps-4 text-2xs">
          {parsed.errors.map((error) => (
            <li key={error.message}>{error.message}</li>
          ))}
        </ul>
      ) : null}
      {settleWarnings.length > 0 ? (
        <ul
          data-genui-settle-warnings
          className="text-muted-foreground mt-2 list-disc ps-4 text-2xs"
        >
          {settleWarnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );

  if (identity === null) {
    // Ambiguous fence identity: raw code beats sharing interactive state.
    return <div className="min-w-0">{rawView}</div>;
  }

  if (spec === null) {
    return (
      <div className="min-w-0" data-genui-surface>
        {rawView}
        {isIncomplete ? (
          <p aria-busy className="text-muted-foreground px-1 py-0.5 text-2xs">
            Building UI...
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="min-w-0" data-genui-surface>
      <JSONUIProvider registry={registry} initialState={spec.state}>
        <Renderer spec={spec} registry={registry} loading={isIncomplete} fallback={GenUIFallback} />
      </JSONUIProvider>
      {isIncomplete ? (
        <p aria-busy className="text-muted-foreground px-1 py-0.5 text-2xs">
          Building UI...
        </p>
      ) : null}
    </div>
  );
}
