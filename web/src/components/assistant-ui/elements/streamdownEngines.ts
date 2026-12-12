"use client";

/**
 * Lazy Streamdown engine loader (Phase 1).
 *
 * Owner: `web/src/components/assistant-ui/elements/` — chat-rendering
 * infrastructure used only by `markdown-text.tsx` (and its highlighter /
 * mermaid renderer siblings). Heavy engines (Shiki code, KaTeX math,
 * Mermaid) are dynamically imported only when a trigger appears in the
 * revealed text; CJK is lightweight and eager. Plugin instances are
 * module singletons behind a boolean-keyed stable plugins object, so the
 * primitive's memoization sees a new identity only when an engine becomes
 * ready — never per render.
 *
 * Per-engine state machine: `idle → loading → ready | error`. A failed
 * import lands in `error` (an error state, never empty success): the
 * plain-text fallback stays while `loading`/`error`, and the next trigger
 * gets exactly one retry. Fallback clears on `ready`.
 */

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { CodeHighlighterPlugin } from "@streamdown/code";
import type { MathPlugin } from "@streamdown/math";
import type { DiagramPlugin } from "@streamdown/mermaid";
import { cjk } from "@streamdown/cjk";

/** The one Shiki theme pair: feeds both the code plugin and `shikiTheme`. */
export const SHIKI_THEME = ["github-light", "github-dark"] as const;

type EngineName = "code" | "math" | "mermaid";
type EngineState = "idle" | "loading" | "ready" | "error";

/** Idle budget for warmup/preload scheduling (ms). */
const IDLE_TIMEOUT_MS = 3000;

/** Plugins object handed to the primitive. Keys appear only when ready. */
export interface StreamdownPlugins {
  code?: CodeHighlighterPlugin | undefined;
  math?: MathPlugin | undefined;
  cjk?: typeof cjk | undefined;
}

type LoadedPlugin = CodeHighlighterPlugin | MathPlugin | DiagramPlugin;

interface EngineRecord {
  state: EngineState;
  plugin: LoadedPlugin | null;
  attempts: number;
}

const engines: Record<EngineName, EngineRecord> = {
  code: { state: "idle", plugin: null, attempts: 0 },
  math: { state: "idle", plugin: null, attempts: 0 },
  mermaid: { state: "idle", plugin: null, attempts: 0 },
};

/** CJK is eager (lightweight, no heavy deps); code/math join on ready. */
let stablePlugins: StreamdownPlugins = { cjk };

let engineVersion = 0;
const engineListeners = new Set<() => void>();

function subscribeEngines(listener: () => void): () => void {
  engineListeners.add(listener);
  return () => {
    engineListeners.delete(listener);
  };
}

function getEngineVersion(): number {
  return engineVersion;
}

function getServerEngineVersion(): number {
  return 0;
}

function bumpEngineVersion(): void {
  engineVersion += 1;
  for (const listener of [...engineListeners]) listener();
}

/** Re-renders when any engine settles (ready/error). */
function useEngineVersion(): number {
  return useSyncExternalStore(subscribeEngines, getEngineVersion, getServerEngineVersion);
}

async function loadCodePlugin(): Promise<CodeHighlighterPlugin> {
  const mod = await import("@streamdown/code");
  return mod.createCodePlugin({ themes: [...SHIKI_THEME] });
}

async function loadMathPlugin(): Promise<MathPlugin> {
  // KaTeX CSS travels with the math engine, never eagerly in globals.css.
  const [mod] = await Promise.all([import("@streamdown/math"), import("katex/dist/katex.min.css")]);
  return mod.createMathPlugin({ singleDollarTextMath: false });
}

const loaders: Record<EngineName, () => Promise<LoadedPlugin>> = {
  code: loadCodePlugin,
  math: loadMathPlugin,
  // Mermaid has no plugins-object entry (the custom renderer owns it via
  // `loadMermaidPlugin`); its record only tracks load attempts for parity.
  mermaid: loadMermaidPlugin,
};

/**
 * Common grammars preloaded on engine-ready (Phase 6, measured): a cold
 * first fence costs ~235ms (grammar load + compile) vs ~65ms warm in the
 * Phase 6 bench. Warmup loads the module on idle/interaction; this moves
 * grammar compilation off the first-fence path too. Fire-and-forget —
 * failures are irrelevant (the real fence retries on demand).
 */
const COMMON_GRAMMAR_SNIPPETS: ReadonlyArray<
  readonly [Parameters<CodeHighlighterPlugin["highlight"]>[0]["language"], string]
> = [
  ["ts", "const x: number = 1;"],
  ["tsx", "export const A = () => <div/>;"],
  ["js", "const x = 1;"],
  ["json", '{"a":1}'],
  ["bash", "echo hi"],
];

let grammarsPreloaded = false;

/**
 * Schedules the preload on idle (requestIdleCallback → setTimeout
 * fallback): engine-ready often happens mid-stream on the triggering
 * fence's path, and synchronous grammar compilation there would compete
 * with the very render it warms up for.
 */
function scheduleGrammarPreload(plugin: CodeHighlighterPlugin): void {
  const run = () => preloadCommonGrammars(plugin);
  if (typeof window !== "undefined") {
    const idleWindow = window as Window & IdleWindow;
    if (typeof idleWindow.requestIdleCallback === "function") {
      idleWindow.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
      return;
    }
  }
  setTimeout(run, 0);
}

function preloadCommonGrammars(plugin: CodeHighlighterPlugin): void {
  if (grammarsPreloaded) return;
  grammarsPreloaded = true;
  for (const [language, snippet] of COMMON_GRAMMAR_SNIPPETS) {
    try {
      plugin.highlight({ code: snippet, language, themes: [...SHIKI_THEME] }, () => {});
    } catch {
      // Best-effort warmup only.
    }
  }
}

/** Starts (or dedupes) an engine load. One retry after an error. */
function ensureEngine(name: EngineName): void {
  const record = engines[name];
  if (record.state === "ready" || record.state === "loading") return;
  if (record.state === "error" && record.attempts >= 2) return;
  record.state = "loading";
  record.attempts += 1;
  loaders[name]()
    .then((plugin) => {
      record.state = "ready";
      record.plugin = plugin;
      if (name === "code") {
        stablePlugins = { ...stablePlugins, code: plugin as CodeHighlighterPlugin };
        scheduleGrammarPreload(plugin as CodeHighlighterPlugin);
      } else if (name === "math") {
        stablePlugins = { ...stablePlugins, math: plugin as MathPlugin };
      }
      bumpEngineVersion();
    })
    .catch(() => {
      record.state = "error";
      bumpEngineVersion();
    });
}

let mermaidPluginPromise: Promise<DiagramPlugin> | null = null;

/**
 * Lazily imports the `@streamdown/mermaid` singleton module (once,
 * process-wide). Callers invoke `getMermaid()` inside their render task —
 * the plugin re-initializes on config change, so the instance must not be
 * captured across renders.
 */
export function loadMermaidPlugin(): Promise<DiagramPlugin> {
  mermaidPluginPromise ??= import("@streamdown/mermaid")
    .then((mod) => mod.mermaid)
    .catch((cause: unknown) => {
      // Clear the cached rejection so the loader's one retry (and the
      // renderer's Retry button) can re-import instead of replaying it.
      mermaidPluginPromise = null;
      throw cause;
    });
  return mermaidPluginPromise;
}

/**
 * Cheap trigger scan over revealed text. Fence/indented → code;
 * `$$`/`\(`/`\[`/single `$`/math fence → math; mermaid fence → mermaid.
 * Pure (exported for tests); the cursor wrapper below keeps it O(delta).
 */
export function detectEngineTriggers(text: string): EngineName[] {
  const found: EngineName[] = [];
  if (text.includes("```") || text.includes("~~~") || /(^|\n)[ \t]{4,}\S/.test(text)) {
    found.push("code");
  }
  if (/```\s*mermaid\b/.test(text)) {
    found.push("mermaid");
  }
  if (
    text.includes("$") ||
    text.includes("\\(") ||
    text.includes("\\[") ||
    /```\s*math\b/.test(text)
  ) {
    found.push("math");
  }
  return found;
}

interface TriggerCursor {
  prev: string;
  seen: Set<EngineName>;
}

/** Overlap window so a fence header split across deltas still triggers. */
const TRIGGER_OVERLAP_CHARS = 64;

/**
 * Advances the per-engine prefix cursor. Premise: the raw revealed text is
 * append-only (remend edits rendered output, not this input), so when
 * `next.startsWith(prev)` only the delta (plus overlap) needs scanning;
 * otherwise the cursor resets and a full scan runs (first sight only).
 */
function scanTriggers(text: string, cursor: TriggerCursor): EngineName[] {
  // An engine in `error` must be re-triggerable by the next fence: drop
  // its seen entry so the scan re-reports it (ensureEngine still enforces
  // the one-retry budget).
  for (const name of cursor.seen) {
    if (engines[name].state === "error") cursor.seen.delete(name);
  }
  const fresh: EngineName[] = [];
  const consider = (names: Iterable<EngineName>) => {
    for (const name of names) {
      if (!cursor.seen.has(name)) {
        cursor.seen.add(name);
        fresh.push(name);
      }
    }
  };
  if (cursor.prev.length > 0 && text.startsWith(cursor.prev)) {
    const window = cursor.prev.slice(-TRIGGER_OVERLAP_CHARS) + text.slice(cursor.prev.length);
    consider(detectEngineTriggers(window));
  } else {
    cursor.seen.clear();
    consider(detectEngineTriggers(text));
  }
  cursor.prev = text;
  return fresh;
}

/**
 * Triggers engine loads from the revealed text and returns the stable
 * plugins object. Identity changes only when an engine becomes ready.
 */
export function useStreamdownPlugins(text: string): StreamdownPlugins {
  const cursorRef = useRef<TriggerCursor>({ prev: "", seen: new Set<EngineName>() });
  useEngineVersion();

  useEffect(() => {
    for (const name of scanTriggers(text, cursorRef.current)) {
      ensureEngine(name);
    }
  }, [text]);

  return stablePlugins;
}

/** The ready code plugin, or `null` while loading/error (plain fallback). */
export function useCodePlugin(): CodeHighlighterPlugin | null {
  useEngineVersion();
  const record = engines.code;
  return record.state === "ready" ? (record.plugin as CodeHighlighterPlugin | null) : null;
}

interface IdleWindow {
  requestIdleCallback?:
    | ((callback: () => void, options?: { timeout: number }) => number)
    | undefined;
  cancelIdleCallback?: ((id: number) => void) | undefined;
}

/**
 * Shared warmup listeners: installed once process-wide (every markdown
 * part mounts `useEngineWarmup`), removed on first trigger or when the
 * last consumer unmounts. Module load only — grammar/highlighter creation
 * still happens on first fence. Code only: it is the engine every code
 * reply needs; math/mermaid stay trigger-only.
 */
let warmupInstalled = false;
let warmupDone = false;
let warmupConsumers = 0;
let warmupIdleId: number | undefined;
let warmupTimer: ReturnType<typeof setTimeout> | undefined;

function removeWarmupListeners(): void {
  if (!warmupInstalled) return;
  warmupInstalled = false;
  window.removeEventListener("pointerdown", warmCodeEngine);
  window.removeEventListener("keydown", warmCodeEngine);
  if (warmupIdleId !== undefined) {
    (window as Window & IdleWindow).cancelIdleCallback?.(warmupIdleId);
    warmupIdleId = undefined;
  }
  if (warmupTimer !== undefined) {
    clearTimeout(warmupTimer);
    warmupTimer = undefined;
  }
}

function warmCodeEngine(): void {
  if (warmupDone) return;
  warmupDone = true;
  ensureEngine("code");
  removeWarmupListeners();
}

function installWarmupListeners(): void {
  if (warmupInstalled || warmupDone) return;
  warmupInstalled = true;
  window.addEventListener("pointerdown", warmCodeEngine, { once: true });
  window.addEventListener("keydown", warmCodeEngine, { once: true });
  const idleWindow = window as Window & IdleWindow;
  if (typeof idleWindow.requestIdleCallback === "function") {
    warmupIdleId = idleWindow.requestIdleCallback(warmCodeEngine, { timeout: IDLE_TIMEOUT_MS });
  } else {
    warmupTimer = setTimeout(warmCodeEngine, IDLE_TIMEOUT_MS);
  }
}

export function useEngineWarmup(): void {
  useEffect(() => {
    warmupConsumers += 1;
    installWarmupListeners();
    return () => {
      warmupConsumers -= 1;
      if (warmupConsumers <= 0) removeWarmupListeners();
    };
  }, []);
}
