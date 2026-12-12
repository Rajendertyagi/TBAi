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

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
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
 * Math opener: `$$`, `\(`, `\[`, or a closed tight `$...$` pair.
 *
 * Deliberately NOT any `$`: the plugin sets `singleDollarTextMath: false`, but
 * the rewrite plugin still renders tight `$...$`, so a lone dollar (currency,
 * `$HOME`) must not load KaTeX.
 */
const MATH_OPENER = /\$\$|\\\(|\\\[|(^|[^\\$])\$(?:[^\s$]|[^\s$][^$\n]*[^\s$])\$/;

/**
 * Cheap trigger scan over revealed text: fence/indented → code; a math opener
 * or math fence → math. Pure (exported for tests).
 */
export function detectEngineTriggers(text: string): EngineName[] {
  const found: EngineName[] = [];
  if (text.includes("```") || text.includes("~~~") || /(^|\n)[ \t]{4,}\S/.test(text)) {
    found.push("code");
  }
  if (MATH_OPENER.test(text) || /```\s*math\b/.test(text)) found.push("math");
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
 * Subscribes only when THIS message needs the engine: another message's load
 * must not re-render this one. The subscription is kept after the engine
 * settles (its version never changes again), so the hook's snapshot is stable
 * across the ready transition.
 */
function useEnginePlugin<T extends EnginePlugin>(name: EngineName, needed: boolean): T | null {
  const subscribe = useMemo(
    () => (needed ? (listener: () => void) => subscribeEngine(name, listener) : noopSubscribe),
    [name, needed],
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
 */
export function useStreamdownPlugins(text: string): StreamdownPlugins {
  const needed = useMemo<ReadonlySet<EngineName>>(() => {
    // Once every engine is settled, the trigger scan has nothing left to
    // decide: skip it entirely for the rest of the message.
    if (engineSettled("code") && engineSettled("math")) return NO_ENGINES;
    return new Set(detectEngineTriggers(text));
  }, [text]);
  const lastScanned = useRef("");

  useEffect(() => {
    if (engineSettled("code") && engineSettled("math")) return;
    const previous = lastScanned.current;
    lastScanned.current = text;
    // The revealed text is append-only, so only the delta plus an overlap
    // window needs a scan; a non-append edit rescans everything.
    const window =
      previous.length > 0 && text.startsWith(previous)
        ? previous.slice(-TRIGGER_OVERLAP_CHARS) + text.slice(previous.length)
        : text;
    for (const name of detectEngineTriggers(window)) loadEngine(name);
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
