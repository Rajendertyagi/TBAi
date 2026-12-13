/**
 * The GenUI fence block.
 *
 * Owner: `web/src/features/genui/`. Loaded lazily by `streamdownGenUI.tsx`;
 * never imported eagerly by the chat surface.
 *
 * Owns: parsing through `parseSpec`, the last-good spec, progressive rendering
 * through `JSONUIProvider` + `Renderer`, per-frame patch batching, the
 * per-block state LRU (`spec.state` seeded late through `seededPaths`), the
 * compact toolbar (UI/Raw, Copy Spec, Reset State), TBAi's own error boundary,
 * the "Building UI..." affordance while streaming, the raw view on parse
 * failure or cap breach, and the reasoning plain-code gate.
 */

import {
  Component,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { useAuiState } from "@assistant-ui/react";
import { autoFixSpec, type Spec, validateSpec } from "@json-render/core";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { genUiCatalog, genUiComponentPropNames } from "@shared/genui/catalog";
import {
  GENUI_MAX_ELEMENTS,
  GENUI_MAX_SOURCE_CHARS,
  GENUI_STATE_LRU_SIZE,
} from "@/config/markdown";
import { boundCodeFence } from "@/components/assistant-ui/elements/codeFenceBudget";
import { logger } from "@/lib/logger";
import { GenUIFallback, registry } from "./registry";
import { GenUIReasoningContext } from "./context";
import { createSpecParser } from "./parseSpec";
import { blockStateKey, createGenUIStateCache } from "./stateStore";

export interface GenUIFenceProps {
  readonly code: string;
  readonly isIncomplete: boolean;
  /** Block identity from `resolveFenceIdentity`, or null when ambiguous. */
  readonly identity: string | null;
}

const CAPS = { maxChars: GENUI_MAX_SOURCE_CHARS, maxElements: GENUI_MAX_ELEMENTS } as const;

/** The catalog component names: the claim rule's "known received type" set. */
const KNOWN_TYPES: ReadonlySet<string> = new Set(Object.keys(genUiComponentPropNames));

/** Process-wide bounded per-block state. UI state only, never persisted. */
const stateCache = createGenUIStateCache(GENUI_STATE_LRU_SIZE);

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

/**
 * Empty Card/Stack/Grid shells hidden while streaming.
 *
 * A hole in a streamed spec renders as a stray bordered box; the shells come
 * back as soon as their children arrive. The Raw view keeps the original spec.
 */
export function pruneEmptyShells(spec: Spec): Spec {
  const shells = new Set(["Card", "Stack", "Grid"]);
  const elements = { ...spec.elements };
  for (const [key, element] of Object.entries(elements)) {
    if (key === spec.root || !shells.has(element.type)) continue;
    const props = element.props as Record<string, unknown>;
    const hasContent =
      (element.children?.length ?? 0) > 0 || props.title !== undefined || props.text !== undefined;
    if (!hasContent) delete elements[key];
  }
  return { ...spec, elements };
}

interface BoundaryProps {
  readonly source: string;
  readonly children: ReactNode;
}

/** TBAi's own boundary: the library's is quiet and per element. */
class GenUIErrorBoundary extends Component<BoundaryProps, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    logger.error("chat", "genui_render_failed", {
      errorType: error.name,
      componentStack: info.componentStack?.slice(0, 500) ?? "",
    });
  }

  componentDidUpdate(previous: BoundaryProps): void {
    // A repaired spec (new raw source) gets a fresh chance.
    if (this.state.error !== null && previous.source !== this.props.source) {
      this.setState({ error: null });
    }
  }

  render(): ReactNode {
    if (this.state.error !== null) {
      return (
        <div
          data-genui-error
          className="border-destructive/40 text-destructive rounded-md border p-3 text-xs"
        >
          Generated UI failed to render: {this.state.error.message}
        </div>
      );
    }
    return this.props.children;
  }
}

export function GenUIFence({ code, isIncomplete, identity }: GenUIFenceProps) {
  const inReasoning = useContext(GenUIReasoningContext);
  const throttledCode = useFrameThrottled(code);
  const parser = useMemo(() => createSpecParser({ caps: CAPS, knownTypes: KNOWN_TYPES }), []);
  const parsed = useMemo(() => parser.push(throttledCode), [parser, throttledCode]);
  const spec =
    parsed.status === "ready" ? parsed.spec : parsed.status === "invalid" ? parsed.lastGood : null;

  // The fence identity is only unique within a message, and the LRU is
  // process-wide: namespace it with the message id so two conversations (or
  // two messages) can never share form state. A virtualized remount keeps the
  // same key, which is what restores state.
  const messageId = useAuiState((s) => s.message.id);
  const stateKey =
    identity === null ? null : messageId ? blockStateKey(messageId, identity) : identity;

  const [view, setView] = useState<"ui" | "raw">("ui");
  const [resetKey, setResetKey] = useState(0);
  const [copied, setCopied] = useState(false);
  const [settleWarnings, setSettleWarnings] = useState<readonly string[]>([]);
  /** The last source the settle pass ran for (it must not run per delta). */
  const settledSource = useRef<string | null>(null);

  // Late /state paths merge into this block's store; seeded or edited paths
  // never move again.
  useEffect(() => {
    if (stateKey !== null && spec?.state !== undefined) stateCache.seed(stateKey, spec.state);
  }, [stateKey, spec?.state]);

  // Non-blocking settle pass: warnings only, never a render block. Runs once
  // per settled source - not on a running->complete ref transition, because
  // Streamdown may REMOUNT the fence when it completes; the source identity is
  // what makes it run exactly once either way.
  useEffect(() => {
    if (isIncomplete || spec === null) return;
    if (settledSource.current === code) return;
    settledSource.current = code;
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
  }, [isIncomplete, code, spec]);

  // No memo: `ensure` is an idempotent LRU touch, and a reset just cleared the
  // entry so this recreates it. `resetKey` remounts the provider below.
  const storeEntry = stateKey === null ? null : stateCache.ensure(stateKey);

  const bounded = useMemo(() => boundCodeFence(code), [code]);
  const capped =
    parsed.status === "invalid" &&
    parsed.errors.some(
      (error) => error.code === "oversized-source" || error.code === "too-many-elements",
    );

  const copySpec = (): void => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const resetState = (): void => {
    if (stateKey !== null) stateCache.clear(stateKey);
    setResetKey((value) => value + 1);
  };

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
    <div data-genui-raw className="border-border/50 rounded-b-lg border p-2">
      <pre className="overflow-x-auto text-xs">{bounded.code}</pre>
      {bounded.truncated ? (
        <p className="text-muted-foreground mt-1 text-2xs">
          Bounded preview; Copy Spec keeps the whole fence.
        </p>
      ) : null}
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
    // The same fence text appears twice: raw code beats sharing state.
    return <div className="min-w-0">{rawView}</div>;
  }

  const toolbar = (
    <div className="border-border/50 bg-muted/30 text-muted-foreground flex items-center justify-between gap-2 rounded-t-lg border border-b-0 px-3 py-1 text-2xs">
      <span className="font-mono lowercase">genui</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-pressed={view === "ui"}
          onClick={() => setView(view === "ui" ? "raw" : "ui")}
        >
          {view === "ui" ? "Raw" : "UI"}
        </button>
        <button type="button" onClick={copySpec}>
          {copied ? "Copied" : "Copy Spec"}
        </button>
        <button type="button" onClick={resetState}>
          Reset State
        </button>
      </div>
    </div>
  );

  const showRaw = view === "raw" || spec === null || storeEntry === null || capped;

  return (
    <div className="genui-surface @container min-w-0" data-genui-surface>
      {toolbar}
      {showRaw ? (
        rawView
      ) : (
        <div className="border-border/50 min-w-0 rounded-b-lg border p-3">
          <GenUIErrorBoundary source={code}>
            <JSONUIProvider
              key={`${identity}:${resetKey}`}
              store={storeEntry.store}
              registry={registry}
            >
              <Renderer
                spec={isIncomplete ? pruneEmptyShells(spec) : spec}
                registry={registry}
                loading={isIncomplete}
                fallback={GenUIFallback}
              />
            </JSONUIProvider>
          </GenUIErrorBoundary>
        </div>
      )}
      {isIncomplete ? (
        <p aria-busy className="text-muted-foreground px-1 py-0.5 text-2xs">
          Building UI...
        </p>
      ) : null}
    </div>
  );
}
