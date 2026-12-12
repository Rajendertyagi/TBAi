"use client";

/**
 * Lazy Streamdown engine loader (lean form, Phase 4).
 *
 * Owner: `web/src/components/assistant-ui/elements/` - chat-rendering
 * infrastructure used only by `markdown-text.tsx` and the Mermaid renderer.
 *
 * Heavy engines are dynamically imported on first sight: Shiki code, KaTeX
 * math (with its stylesheet), and Mermaid. CJK is lightweight and eager.
 * Each engine has its own version counter and listener set, so a message
 * re-renders only for an engine it actually asked for.
 *
 * Per-engine state: `idle → loading → ready | error`. A failed import is an
 * ERROR state, never empty success: the plain fallback stays, and the next
 * trigger gets exactly one retry.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CodeHighlighterPlugin } from "@streamdown/code";
import type { MathPlugin } from "@streamdown/math";
import type { DiagramPlugin } from "@streamdown/mermaid";
import { cjk } from "@streamdown/cjk";
import { logger } from "@/lib/logger";

/** The one Shiki theme pair: feeds both the code plugin and `shikiTheme`. */
export const SHIKI_THEME = ["github-light", "github-dark"] as const;

type EngineName = "code" | "math";
type EngineState = "idle" | "loading" | "ready" | "error";
type EnginePlugin = CodeHighlighterPlugin | MathPlugin;

interface EngineRecord {
  state: EngineState;
  plugin: EnginePlugin | null;
  attempts: number;
  version: number;
  readonly listeners: Set<() => void>;
}

const engines: Record<EngineName, EngineRecord> = {
  code: { state: "idle", plugin: null, attempts: 0, version: 0, listeners: new Set() },
  math: { state: "idle", plugin: null, attempts: 0, version: 0, listeners: new Set() },
};

/** One retry after a failure; further triggers leave the error state alone. */
const MAX_ENGINE_ATTEMPTS = 2;

const loaders: Record<EngineName, () => Promise<EnginePlugin>> = {
  code: async () =>
    (await import("@streamdown/code")).createCodePlugin({ themes: [...SHIKI_THEME] }),
  math: async () => {
    // KaTeX CSS travels with the math engine, never eagerly in globals.css.
    const [mod] = await Promise.all([
      import("@streamdown/math"),
      import("katex/dist/katex.min.css"),
    ]);
    return mod.createMathPlugin({ singleDollarTextMath: false });
  },
};

function bumpEngine(name: EngineName): void {
  const record = engines[name];
  record.version += 1;
  for (const listener of [...record.listeners]) listener();
}

/** Starts (or dedupes) an engine load. */
function loadEngine(name: EngineName): void {
  const record = engines[name];
  if (record.state === "ready" || record.state === "loading") return;
  if (record.state === "error" && record.attempts >= MAX_ENGINE_ATTEMPTS) return;
  record.state = "loading";
  record.attempts += 1;
  loaders[name]().then(
    (plugin) => {
      record.state = "ready";
      record.plugin = plugin;
      bumpEngine(name);
    },
    (cause: unknown) => {
      // An error state, never empty success: the caller keeps the plain
      // fallback and the next trigger gets the single retry.
      record.state = "error";
      logger.warn("chat", "streamdown_engine_load_failed", {
        engine: name,
        attempt: record.attempts,
        errorType: cause instanceof Error ? cause.name : typeof cause,
        errorMessage: cause instanceof Error ? cause.message : String(cause),
      });
      bumpEngine(name);
    },
  );
}

/** Whether an engine can no longer change (loaded, or out of retries). */
function engineSettled(name: EngineName): boolean {
  const record = engines[name];
  return (
    record.state === "ready" || (record.state === "error" && record.attempts >= MAX_ENGINE_ATTEMPTS)
  );
}

let mermaidPluginPromise: Promise<DiagramPlugin> | null = null;

/**
 * Lazily imports the `@streamdown/mermaid` singleton module (once,
 * process-wide). The Mermaid renderer calls this when a diagram first mounts:
 * it owns the import because its viewport gating decides when the engine is
 * actually needed. A failed import clears the cache so Retry can re-import.
 */
export function loadMermaidPlugin(): Promise<DiagramPlugin> {
  mermaidPluginPromise ??= import("@streamdown/mermaid")
    .then((mod) => mod.mermaid)
    .catch((cause: unknown) => {
      mermaidPluginPromise = null;
      throw cause;
    });
  return mermaidPluginPromise;
}

/**
 * Math openers that are self-delimiting: `$$`, `\(`, `\[`, or a math fence.
 *
 * A tight `$...$` pair is NOT here: it has no fixed length, so it is tracked
 * across chunks by {@link scanDollarMath} instead of by a window scan.
 */
const MATH_OPENER = /\$\$|\\\(|\\\[/;

/**
 * Cheap trigger scan over revealed text: fence/indented → code; a display
 * math opener or math fence → math. Pure (exported for tests).
 *
 * Inline single dollars are deliberately absent - `scanDollarMath` owns that
 * pairing, so there is exactly one rule for `$`.
 */
export function detectEngineTriggers(text: string): EngineName[] {
  const found: EngineName[] = [];
  if (text.includes("```") || text.includes("~~~") || /(^|\n)[ \t]{4,}\S/.test(text)) {
    found.push("code");
  }
  if (MATH_OPENER.test(text) || /```\s*math\b/.test(text)) found.push("math");
  return found;
}

/** Inline-dollar pairing state, carried across a message's text chunks. */
export interface DollarScanState {
  /** An inline `$` opener is unmatched somewhere earlier in the stream. */
  pending: boolean;
  /** The opener was followed by a non-space character (a plausible formula). */
  armed: boolean;
  /** Last scanned character, so a closer at a chunk boundary is judged. */
  lastChar: string;
  /**
   * Consecutive backslashes at the end of the scanned stream.
   *
   * Escape parity is a property of the stream, not of one chunk: a `\` ending
   * one chunk and a `$` starting the next is an escaped dollar.
   */
  trailingBackslashes: number;
}

/** A fresh pairing state (exported for tests). */
export function createDollarScanState(): DollarScanState {
  return { pending: false, armed: false, lastChar: "", trailingBackslashes: 0 };
}

/**
 * Advances the inline-dollar pairing state over a chunk of revealed text.
 *
 * A tight `$...$` formula can be arbitrarily long, so the opener is REMEMBERED
 * across chunks: the closing dollar is recognised from the state, never from a
 * window that may no longer contain the opener. Escaped `\$` is ignored; a run
 * of two or more dollars is display math. A dollar that fails as a closer is
 * reconsidered as an OPENER - `It costs $5 and $x$` has only one real pair,
 * and clearing the middle dollar would lose it. Returns whether math should
 * load now (exported for tests).
 *
 * Fenced code is not excluded: a `$` inside a fence may consume a pairing, but
 * that can only over-trigger (KaTeX loads for text that never renders as math),
 * never miss a real formula - once a trigger fires it stays fired for the
 * message. Skipping fenced spans would need fence state across chunks for no
 * correctness gain.
 */
export function scanDollarMath(chunk: string, state: DollarScanState): boolean {
  let found = false;
  for (let i = 0; i < chunk.length; i += 1) {
    if (chunk[i] !== "$") continue;
    let slashes = 0;
    let j = i - 1;
    for (; j >= 0 && chunk[j] === "\\"; j -= 1) slashes += 1;
    // The run may continue in the previous chunk.
    if (j < 0) slashes += state.trailingBackslashes;
    if (slashes % 2 === 1) continue; // an escaped dollar is literal text
    const at = i;
    let run = 1;
    while (chunk[at + run] === "$") run += 1;
    i = at + run - 1;
    if (run >= 2) {
      // A display opener/closer: always worth KaTeX.
      found = true;
      continue;
    }
    if (state.pending) {
      // The closer is judged against its left neighbour; at a chunk boundary
      // that neighbour is the last character of the previous chunk.
      const before = at > 0 ? chunk[at - 1] : state.lastChar;
      if (state.armed && before !== "" && !/\s/.test(before)) {
        found = true;
        state.pending = false;
        state.armed = false;
        continue;
      }
      // Not a closer after all (currency, a home-directory path): fall through
      // and let the SAME dollar open a pair. Consuming it would drop a later
      // real formula whose opener is this dollar.
      state.pending = false;
      state.armed = false;
    }
    const after = chunk[at + 1] ?? "";
    state.pending = true;
    // Unknown at a chunk boundary: arm optimistically. Over-triggering is
    // harmless; a missed formula would stay literal for the whole stream.
    state.armed = after === "" || !/[\s$]/.test(after);
  }
  if (chunk.length > 0) {
    state.lastChar = chunk[chunk.length - 1];
    let trailing = 0;
    for (let k = chunk.length - 1; k >= 0 && chunk[k] === "\\"; k -= 1) trailing += 1;
    state.trailingBackslashes =
      trailing === chunk.length ? state.trailingBackslashes + trailing : trailing;
  }
  return found;
}

/** Overlap window so a fence header split across deltas still triggers. */
const TRIGGER_OVERLAP_CHARS = 64;

const NO_ENGINES: ReadonlySet<EngineName> = new Set();
const noopSubscribe = () => () => {};

interface StreamdownPlugins {
  code?: CodeHighlighterPlugin | undefined;
  math?: MathPlugin | undefined;
  cjk?: typeof cjk | undefined;
}

/**
 * The ready plugin for one engine.
 *
 * Subscribes only when THIS message needs the engine and the engine can still
 * change: another message's load must not re-render this one, and a settled
 * engine's version never moves again. The snapshot stays at the engine's
 * version after it settles (never flips back to 0), so the ready transition
 * is delivered as one stable update.
 */
function useEnginePlugin<T extends EnginePlugin>(name: EngineName, needed: boolean): T | null {
  const live = needed && !engineSettled(name);
  const subscribe = useMemo(
    () => (live ? (listener: () => void) => subscribeEngine(name, listener) : noopSubscribe),
    [name, live],
  );
  useSyncExternalStore(
    subscribe,
    () => (needed ? engines[name].version : 0),
    () => 0,
  );
  // A settled engine is handed to every message: a fence that appears after
  // the load needs no new trigger scan.
  const record = engines[name];
  return record.state === "ready" ? (record.plugin as T) : null;
}

function subscribeEngine(name: EngineName, listener: () => void): () => void {
  const { listeners } = engines[name];
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Triggers engine loads from the revealed text and returns the stable plugins
 * object. Identity changes only when an engine becomes ready.
 *
 * The needed set is derived from the same windowed scan that decides loads
 * (never a full-text rescan per delta), and the scan stops entirely once every
 * engine is settled.
 */
export function useStreamdownPlugins(text: string): StreamdownPlugins {
  const [needed, setNeeded] = useState<ReadonlySet<EngineName>>(NO_ENGINES);
  const lastScanned = useRef("");
  const dollarState = useRef<DollarScanState>(createDollarScanState());

  useEffect(() => {
    if (engineSettled("code") && engineSettled("math")) return;
    const previous = lastScanned.current;
    lastScanned.current = text;
    // The revealed text is append-only, so only the delta needs the stateful
    // dollar pairing; a non-append edit starts the pairing over.
    const appendOnly = previous.length > 0 && text.startsWith(previous);
    if (!appendOnly) dollarState.current = createDollarScanState();
    const delta = appendOnly ? text.slice(previous.length) : text;

    const found = detectEngineTriggers(
      appendOnly ? previous.slice(-TRIGGER_OVERLAP_CHARS) + delta : text,
    );
    if (scanDollarMath(delta, dollarState.current)) found.push("math");
    for (const name of found) loadEngine(name);
    setNeeded((current) => {
      if (found.every((name) => current.has(name))) return current;
      const next = new Set(current);
      for (const name of found) next.add(name);
      return next;
    });
  }, [text]);

  const code = useEnginePlugin<CodeHighlighterPlugin>("code", needed.has("code"));
  const math = useEnginePlugin<MathPlugin>("math", needed.has("math"));

  return useMemo(
    () => ({
      cjk,
      ...(code ? { code } : {}),
      ...(math ? { math } : {}),
    }),
    [code, math],
  );
}
