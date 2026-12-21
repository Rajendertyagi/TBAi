"use client";

/**
 * Custom mermaid renderer for Streamdown adapter wiring (Phase 4, full).
 *
 * The wrapper adapter bypasses core's mermaid rendering, so a ```mermaid
 * fence needs this `componentsByLanguage.mermaid` renderer. The engine is
 * the lazily imported `@streamdown/mermaid` singleton — never a
 * `plugins.mermaid` entry, never a second direct `mermaid` dependency.
 *
 * Behaviour:
 *  - renders are serialized through a promise queue with the config
 *    captured per render; `getMermaid(config)` is called inside the
 *    queued task; a rejected render resumes the queue (never poisons
 *    it); stale results are dropped by lineage guard, and queued tasks of
 *    unmounted diagrams are skipped before touching the engine;
 *  - one render is bounded by MERMAID_RENDER_TIMEOUT_MS: the timeout never
 *    preempts the engine call (mermaid has no abort), it only rejects the
 *    queue task so a hung render cannot wedge every later diagram;
 *  - a bounded LRU of rendered SVGs (theme snapshot + source) paints a
 *    remounted diagram on the first frame without re-entering the queue;
 *  - near-viewport gating (IntersectionObserver rooted at the nearest
 *    scroll container, `MERMAID_VIEWPORT_MARGIN_PX`) so off-screen diagrams
 *    cost nothing until approached;
 *  - skeleton while the fence is incomplete (streaming) or loading;
 *    stale SVG retained when a theme-switch re-render fails;
 *  - theme/font via subscription (`.dark` class + palette attribute
 *    observer, interface-font store); pinned engine defaults
 *    (`securityLevel: "strict"`, `suppressErrorRendering: true`,
 *    `startOnLoad: false`, `fontFamily` from computed `--font-sans`);
 *  - width-based zoom (content width scales — never
 *    `transform: scale()` on the SVG, which rasterizes blurry): an
 *    always-visible inline toolbar (zoom out / percent / zoom in /
 *    reset / download SVG / copy source / expand) plus the fullscreen
 *    overlay with wheel zoom around the pointer (non-passive listener)
 *    and drag pan. The SVG download serializes the engine output as an
 *    `image/svg+xml` blob;
 *  - STRICT invalid-syntax policy: the engine sees the source exactly as
 *    authored (no silent regex rewriting, ever); the error card shows a
 *    hint + the raw error, Retry, and a user-initiated "Fix with AI" that
 *    sends the broken source to the model as a new message and never
 *    mutates this fence's source.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type FC,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { CheckIcon, CopyIcon, Download, Maximize2, Minus, Plus, RotateCcw, X } from "lucide-react";
import { useAui, useAuiState, type RunConfig } from "@assistant-ui/react";
import type { DiagramPlugin, MermaidConfig } from "@streamdown/mermaid";
import {
  defaultComponents as streamdownDefaultComponents,
  type CustomRendererProps,
} from "streamdown";
import { loadMermaidPlugin } from "@/components/assistant-ui/elements/streamdownPlugins";
import { MERMAID_MAX_CHARS, MERMAID_MAX_EDGES } from "@/config/markdown";
import {
  centeredScrollLeft,
  clampPanOffset,
  clampScale,
  contentWidthForScale,
  panBy,
  zoomAroundPoint,
  type ViewportSize,
  type ZoomState,
} from "@/components/assistant-ui/elements/mermaidZoomMath";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { ArtifactFenceActions } from "@/features/right-panel/artifact/ArtifactFenceActions";
import {
  artifactIdentityAttrs,
  useArtifactFence,
  type ArtifactFenceIdentity,
} from "@/features/right-panel/state/artifactIdentity";
import { useAvailabilityStore } from "@/features/availability/availabilityStore";
import { logger } from "@/lib/logger";
import { readTypography, subscribeInterfaceFont } from "@/features/appearance/typography";
import { THEME_ATTRIBUTE } from "@/features/appearance/theme-dom";

/** How far ahead of the viewport a diagram may start rendering (px). */
const MERMAID_VIEWPORT_MARGIN_PX = 600;

/**
 * Ceiling for one engine render. The queue is serial, so a hung render would
 * otherwise wedge every later diagram forever. The timeout never preempts the
 * engine call itself (mermaid has no abort) - it only rejects the queue task,
 * releasing the next diagram and showing the error + Retry state.
 */
export const MERMAID_RENDER_TIMEOUT_MS = 15_000;

/** How many rendered SVGs the module keeps for instant remounts. */
const MERMAID_SVG_CACHE_MAX = 50;

/**
 * Pinned Gantt drawing width (px). Without it the Gantt renderer measures
 * `document.body.offsetWidth` and overflows narrow chat columns; with it the
 * SVG keeps a stable natural width and the host scroller handles overflow.
 */
export const MERMAID_GANTT_USE_WIDTH_PX = 800;

/**
 * LRU of rendered SVGs, keyed by theme snapshot + source.
 *
 * The key mirrors the inputs that shape a diagram - the same ones
 * `subscribeThemeAndFont` observes and `buildMermaidConfig` reads (dark class,
 * palette attribute, interface font id) plus the mermaid source - so a
 * virtualized remount paints on frame 1 instead of flashing the skeleton and
 * re-entering the shared queue.
 */
const svgCache = new Map<string, string>();

function svgCacheKey(snapshot: string, code: string): string {
  return `${snapshot}\0${code}`;
}

/** Pure read, for render-phase callers (an LRU promotion is a mutation). */
function svgCachePeek(key: string): string | undefined {
  return svgCache.get(key);
}

function svgCacheGet(key: string): string | undefined {
  const hit = svgCache.get(key);
  if (hit !== undefined) {
    svgCache.delete(key);
    svgCache.set(key, hit);
  }
  return hit;
}

function svgCacheSet(key: string, svg: string): void {
  svgCache.delete(key);
  svgCache.set(key, svg);
  while (svgCache.size > MERMAID_SVG_CACHE_MAX) {
    const oldest = svgCache.keys().next().value;
    if (oldest === undefined) break;
    svgCache.delete(oldest);
  }
}

/** @internal Test-only: drops every cached SVG (module state outlives tests). */
export function clearMermaidSvgCache(): void {
  svgCache.clear();
}

/**
 * The font size Mermaid lays a diagram out at. Mermaid measures labels at a
 * fixed 16px and emits px geometry, regardless of the host page's root size.
 */
const MERMAID_LAYOUT_FONT_PX = 16;

/**
 * Rewrites an inline SVG's root width to rem so it follows the root font size.
 *
 * The app's Interface Size is a root font-size (V7), and Mermaid's output is
 * px-based: `width="100%"` plus a px `max-width`, or an explicit px width for
 * natural-width diagrams. Left alone, a 24px interface still paints diagram
 * text at 16px - the diagram ignores the setting. Expressing the viewBox width
 * as `viewBoxWidth / 16` rem makes the whole SVG scale with the root font, the
 * same contract the pre-streamdown renderer implemented. `max-width` is
 * cleared because it carries the old px width and would clamp the rem width
 * back; the host scroller handles overflow, as it already does for wide
 * diagrams.
 *
 * Returns the input unchanged when it is not a parseable SVG with a usable
 * viewBox - the engine's output is always one, so this is a guard, not a path.
 */
export function sizeMermaidSvgForRem(svg: string): string {
  if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") return svg;
  const document_ = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = document_.documentElement;
  if (root === null || root.tagName.toLowerCase() !== "svg") return svg;
  const viewBox = root.getAttribute("viewBox");
  if (viewBox === null) return svg;
  const width = Number.parseFloat(viewBox.trim().split(/[\s,]+/)[2] ?? "");
  if (!Number.isFinite(width) || width <= 0) return svg;
  const style = [
    root.getAttribute("style")?.trim().replace(/;$/, ""),
    `width:${(width / MERMAID_LAYOUT_FONT_PX).toFixed(4)}rem`,
    "max-width:none",
    "height:auto",
  ].filter((part): part is string => part !== undefined && part.length > 0);
  root.setAttribute("style", style.join(";"));
  return new XMLSerializer().serializeToString(root);
}

/**
 * Nearest vertically scrollable ancestor of `host`, or null (viewport root).
 *
 * The observer must root at the scroll container, not the viewport: inside
 * the full-height transcript scroller, ancestor clipping empties the
 * intersection for any diagram scrolled out of the visible box, so a
 * viewport root's `rootMargin` never applies and such a diagram stays in
 * the loading skeleton until actually visible. Rooting at the scroller
 * makes the margin mean "within 600px of the visible area" as intended.
 */
export function scrollAncestorOf(host: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = host.parentElement;
  // Stop before the document's own boxes: `<body>`/`<html>` are not the
  // "nearest scroll container" even when they scroll, and passing them as an
  // IntersectionObserver root is inconsistent across document-scrolling
  // modes. `null` means the viewport root, which is the intended fallback.
  while (node && node !== document.body && node !== document.documentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return node;
    node = node.parentElement;
  }
  return null;
}

/** Wheel zoom sensitivity: scale factor per deltaY unit (exponential). */
const WHEEL_ZOOM_SENSITIVITY = 0.0015;

/** Toolbar zoom step factors (multiplicative, around the anchor point). */
const ZOOM_IN_FACTOR = 1.25;
const ZOOM_OUT_FACTOR = 0.8;

/** Filename for the SVG download control. */
const DIAGRAM_DOWNLOAD_FILENAME = "diagram.svg";

/**
 * Turns an opaque `#rrggbb` into `rgba(r, g, b, alpha)`; null for anything
 * else (translucent input is left as it came).
 */
function tintColor(hex: string, alpha: number): string | null {
  const match = /^#([0-9a-f]{6})$/.exec(hex);
  if (!match) return null;
  const value = Number.parseInt(match[1] ?? "", 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/**
 * Whether the mermaid source's first meaningful line starts with `gantt`,
 * skipping YAML frontmatter and leading `%%` comment/init lines.
 */
function leadsWithGantt(source: string): boolean {
  const lines = source.split("\n").map((line) => line.trim());
  let index = lines.findIndex((line) => line !== "");
  if (index >= 0 && lines[index] === "---") {
    // The closing delimiter is a line that is EXACTLY `---`: a `---` inside a
    // YAML value, or at the start of a longer line, is not one.
    const end = lines.indexOf("---", index + 1);
    index = end >= 0 ? end + 1 : lines.length;
  }
  for (; index >= 0 && index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line === "" || line.startsWith("%%")) continue;
    return /^gantt\b/.test(line);
  }
  return false;
}

/**
 * One-line summary for a deterministic engine failure, or null when the raw
 * message is all we have. The Gantt crash (mermaid#8123/#8188) is a mermaid
 * bug on metadata-shifted task lines - the hint names the two real triggers.
 * Both engine wordings of the same crash are recognized (V8 and JSC/WebKit).
 */
export function mermaidErrorHint(message: string, source: string): string | null {
  if (/(?:reading 'type'|startTime\.type)/i.test(message) && leadsWithGantt(source)) {
    return "This Gantt chart uses unsupported Mermaid syntax. Task names cannot contain ':', and extra comma fields such as '%' are not supported.";
  }
  if (/parse|syntax|expecting|invalid/i.test(message)) {
    return "This diagram uses invalid Mermaid syntax.";
  }
  return null;
}

/**
 * Builds the user prompt behind the error card's "Fix with AI" action.
 *
 * Pure and STRICT: the broken source is embedded VERBATIM in a mermaid fence
 * (never escaped, trimmed or regex-rewritten) together with the exact engine
 * error and, when one was classified, the human hint. The model is asked for
 * one corrected fenced block; it arrives as a separate message, so this
 * fence's source is never mutated.
 */
export function buildMermaidFixPrompt(code: string, error: string, hint: string | null): string {
  // The closing fence goes on its own line without adding a blank line to a
  // source that already ends with a newline - the fence body stays verbatim.
  const fenced = `\`\`\`mermaid\n${code}${code.endsWith("\n") ? "" : "\n"}\`\`\``;
  const lines = ["This Mermaid diagram failed to render.", "", `Error: ${error}`];
  if (hint !== null) lines.push(`Hint: ${hint}`);
  lines.push(
    "",
    "Broken source:",
    "",
    fenced,
    "",
    "Return one corrected code block (a single ```mermaid fence) using valid Mermaid syntax. Keep the diagram's intent; fix only what is invalid.",
  );
  return lines.join("\n");
}

/**
 * The append payload for the fix action: one ordinary user text message that
 * starts a run with the composer's current run config (the same shape GenUI's
 * form submit uses). Pure, so the exact payload - including `startRun` and
 * `runConfig` - is unit-testable.
 */
export function buildMermaidFixAppendInput(prompt: string, runConfig: RunConfig) {
  return {
    role: "user" as const,
    content: [{ type: "text" as const, text: prompt }],
    runConfig,
    startRun: true as const,
  };
}

/** Serializes engine renders; a rejection never poisons the queue. */
let renderQueue: Promise<unknown> = Promise.resolve();

function enqueueRender(task: () => Promise<string>): Promise<string> {
  const run = renderQueue.then(task, task);
  renderQueue = run.catch(() => undefined);
  return run;
}

/** Monotonic render ids (sanitized — no `useId` colons in DOM ids). */
let mermaidCounter = 0;

/** Sentinel: a queued task superseded before it ran (dropped, not an error). */
const STALE_RENDER = Symbol("stale-mermaid-render");

/**
 * Builds the pinned mermaid config for the current effective theme.
 * `readVar` reads a CSS custom property from the document root (computed
 * values, so palette switches are reflected exactly).
 */
let colorProbe: HTMLElement | null = null;

/** A 1x1 canvas used to convert any CSS color to sRGB channels. */
let colorCanvas: HTMLCanvasElement | null = null;

/**
 * Converts any valid CSS color to `rgba(r, g, b, a)` via a canvas pixel
 * readback, or null when the engine rejects the value.
 */
function canvasRgba(computed: string): string | null {
  if (typeof document === "undefined") return null;
  colorCanvas ??= document.createElement("canvas");
  colorCanvas.width = 1;
  colorCanvas.height = 1;
  const context = colorCanvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  // An invalid color leaves fillStyle untouched: start from an improbable
  // sentinel so a rejected value cannot be mistaken for a real color.
  const sentinel = "rgba(1, 2, 3, 0.4)";
  context.fillStyle = sentinel;
  context.fillStyle = computed;
  if (context.fillStyle === sentinel) return null;
  context.clearRect(0, 0, 1, 1);
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  return `rgba(${r ?? 0}, ${g ?? 0}, ${b ?? 0}, ${(a ?? 255) / 255})`;
}

/**
 * Normalizes a CSS color to a form mermaid's d3-color accepts. App tokens
 * are `oklch(...)`, which d3-color rejects ("Unsupported color format");
 * a probe element lets the browser's own computed-style normalization
 * convert to `rgb()`/`rgba()`. The probe stays ATTACHED (hidden): some
 * engines return an empty computed color for detached nodes (possible
 * on WKWebView), which would silently drop every theme variable.
 * Invalid values (CSSOM rejects the assignment) and unconvertible
 * values (still `oklch(`) are dropped by the caller rather than
 * poisoning the whole render.
 */
function normalizeColorValue(value: string): string {
  if (typeof document === "undefined") return "";
  if (!colorProbe?.isConnected) {
    colorProbe = document.createElement("span");
    colorProbe.setAttribute("aria-hidden", "true");
    colorProbe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;";
    (document.body ?? document.documentElement).append(colorProbe);
  }
  colorProbe.style.color = "";
  colorProbe.style.color = value;
  if (!colorProbe.style.color) return "";
  const computed = (getComputedStyle(colorProbe).color || colorProbe.style.color).trim();
  // Chromium keeps oklch() (our tokens' format) in computed style, so when
  // the value is not already rgb()/rgba() a 1x1 canvas readback asks the
  // engine itself for the sRGB channels - no hand-written color math.
  const rgba = /^rgba?\(/.test(computed) ? computed : canvasRgba(computed);
  if (rgba === null) return "";
  // Opaque colors become #rrggbb (mermaid's color derivation is happiest with
  // hex); translucent ones stay rgba() so alpha is never dropped.
  const match = /^rgba?\(([^)]+)\)$/.exec(rgba);
  if (!match) return "";
  const channels = (match[1] ?? "").split(/[,/\s]+/).filter((part) => part !== "");
  const [red, green, blue, alphaText] = channels;
  const alpha = alphaText === undefined ? 1 : Number(alphaText);
  const rgb = [Number(red), Number(green), Number(blue)];
  if (!rgb.every((channel) => Number.isFinite(channel)) || !Number.isFinite(alpha)) return "";
  const [r, g, b] = rgb as [number, number, number];
  if (alpha >= 1) {
    const hex = (channel: number) => Math.round(channel).toString(16).padStart(2, "0");
    return `#${hex(r)}${hex(g)}${hex(b)}`;
  }
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
}

export function buildMermaidConfig(
  effectiveDark: boolean,
  readVar: (name: string) => string,
): MermaidConfig {
  const themeVariables: Record<string, unknown> = {};
  // `base` is the one theme that reliably honors themeVariables; the mapping
  // below therefore drives EVERY diagram, not just Gantt.
  //
  // Gantt bars deliberately use ONE contrast-safe scheme: translucent
  // state-hued fills with foreground text (mermaid's per-state text variables
  // are undocumented, so the readable pairing is fixed rather than guessed),
  // while each state's hue is carried by BOTH its fill tint and its border.
  // The active state uses --link, not --primary: --primary is achromatic on
  // the default dark theme, so active tasks were indistinguishable from
  // default ones.
  // The third tuple value tints an opaque token to a translucent fill
  // (semantic hue over the section band) so the ONE foreground text color
  // stays readable while the states remain visually distinct.
  const mappings: Array<[string, string, number?]> = [
    ["background", "--background"],
    ["mainBkg", "--card"],
    ["primaryColor", "--muted"],
    ["secondaryColor", "--card"],
    ["tertiaryColor", "--muted"],
    ["primaryTextColor", "--foreground"],
    ["textColor", "--foreground"],
    ["primaryBorderColor", "--border"],
    ["lineColor", "--muted-foreground"],
    ["sectionBkgColor", "--muted"],
    ["altSectionBkgColor", "--background"],
    ["sectionBkgColor2", "--card"],
    ["gridColor", "--border"],
    ["todayLineColor", "--link"],
    ["taskBkgColor", "--primary", 0.16],
    ["taskBorderColor", "--border"],
    ["activeTaskBkgColor", "--link", 0.34],
    ["activeTaskBorderColor", "--link"],
    ["doneTaskBkgColor", "--success", 0.34],
    ["doneTaskBorderColor", "--success"],
    ["critBkgColor", "--destructive", 0.34],
    ["critBorderColor", "--destructive"],
    ["taskTextColor", "--foreground"],
    ["taskTextOutsideColor", "--foreground"],
    ["taskTextLightColor", "--foreground"],
    ["taskTextDarkColor", "--foreground"],
  ];
  for (const [key, varName, tintAlpha] of mappings) {
    const raw = readVar(varName).trim();
    if (!raw) continue;
    const normalized = normalizeColorValue(raw).trim();
    if (!normalized) continue;
    themeVariables[key] =
      tintAlpha === undefined ? normalized : (tintColor(normalized, tintAlpha) ?? normalized);
  }
  // Base-theme derivation flag, carried in both places. It must be a real
  // boolean: mermaid checks it for truthiness, so the string "false" would
  // read as dark mode.
  themeVariables.darkMode = effectiveDark;
  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    // Pinned, not inherited: these are Mermaid's own resource caps and an
    // upstream default change must not move them silently. They are in
    // Mermaid's `secure` list, so a diagram cannot raise them either.
    maxTextSize: MERMAID_MAX_CHARS,
    maxEdges: MERMAID_MAX_EDGES,
    theme: "base",
    darkMode: effectiveDark,
    // Readable Gantt defaults. useMaxWidth false keeps the SVG at its natural
    // width so the host scroller (not a hard shrink) handles wide charts.
    gantt: {
      useMaxWidth: false,
      useWidth: MERMAID_GANTT_USE_WIDTH_PX,
      barHeight: 28,
      barGap: 6,
      topPadding: 50,
      leftPadding: 110,
      fontSize: 13,
      sectionFontSize: 13,
      titleTopMargin: 20,
    },
    fontFamily: readVar("--font-sans").trim() || "monospace",
    themeVariables,
  };
}

/**
 * Subscribes to theme-relevant DOM state (`.dark` class, palette
 * attribute) and interface-font changes; returns the current config.
 * Recompute is keyed by a tick + font id so `getMermaid(config)` inside
 * the queued task always sees the config captured for that render.
 */
function subscribeThemeAndFont(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", THEME_ATTRIBUTE],
  });
  const unsubscribeFont = subscribeInterfaceFont(onChange);
  return () => {
    observer.disconnect();
    unsubscribeFont();
  };
}

function themeSnapshot(): string {
  if (typeof document === "undefined") return "light||inter";
  const root = document.documentElement;
  const dark = root.classList.contains("dark") ? "dark" : "light";
  const palette = root.getAttribute(THEME_ATTRIBUTE) ?? "";
  return `${dark}|${palette}|${readTypography().interfaceFontFamily}`;
}

function useMermaidConfig(): { config: MermaidConfig; snapshot: string } {
  const snapshot = useSyncExternalStore(subscribeThemeAndFont, themeSnapshot, () => "light||inter");

  const config = useMemo(() => {
    const readVar = (name: string) =>
      typeof document === "undefined"
        ? ""
        : getComputedStyle(document.documentElement).getPropertyValue(name);
    return buildMermaidConfig(snapshot.startsWith("dark"), readVar);
  }, [snapshot]);
  return { config, snapshot };
}

/**
 * The native code parts the skeleton and the error source render through.
 *
 * A `plugins.renderers` component receives no `components` prop - the native
 * code parts are the same defaults the old dispatcher passed it, read here
 * directly.
 */
type NativeCodeParts = {
  readonly Pre: ComponentType<{ children?: ReactNode }>;
  readonly Code: ComponentType<{ children?: ReactNode }>;
};

const NATIVE_CODE_PARTS: NativeCodeParts = {
  Pre: streamdownDefaultComponents.pre,
  Code: streamdownDefaultComponents.code,
};

interface MermaidInnerProps {
  readonly code: string;
  /** Authoritative incomplete flag (the renderer entry gets it from Streamdown). */
  readonly isIncomplete: boolean;
  readonly components: NativeCodeParts;
  /** Test seam: inject a fake plugin loader. */
  readonly loadPlugin?: (() => Promise<DiagramPlugin>) | undefined;
  /** Test seam: force near-viewport state (undefined = IO-driven). */
  readonly viewportNear?: boolean | undefined;
  /** Test seam: shorten the per-render timeout (defaults to the real one). */
  readonly renderTimeoutMs?: number | undefined;
  /** User-initiated fix action for the error card (omitted outside a runtime). */
  readonly onFixWithAi?: ((prompt: string) => boolean) | undefined;
  /** Disables the fix action while the thread cannot accept a message. */
  readonly fixDisabled?: boolean | undefined;
  /** This fence's claimed identity, when rendered inside chat markdown. */
  readonly artifactFence?: ArtifactFenceIdentity | null;
}

/**
 * Renderer core with injectable incomplete flag + plugin loader (tests).
 * While the fence is incomplete (streaming) or off-screen this NEVER
 * enqueues a render — the skeleton shows plain source.
 */
export const MermaidRendererInner: FC<MermaidInnerProps> = ({
  code,
  components: { Pre, Code },
  isIncomplete,
  loadPlugin = loadMermaidPlugin,
  viewportNear,
  renderTimeoutMs = MERMAID_RENDER_TIMEOUT_MS,
  onFixWithAi,
  fixDisabled = false,
  artifactFence,
}) => {
  const { config, snapshot } = useMermaidConfig();
  // A cached SVG paints on the first frame: no skeleton flash, no height
  // jump, no re-entry into the shared queue on a virtualized remount.
  const [svg, setSvg] = useState<string | null>(
    () => svgCachePeek(svgCacheKey(snapshot, code)) ?? null,
  );
  const [error, setError] = useState<string | null>(null);
  const [staleError, setStaleError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The error a fix click was already dispatched for: keying the flag by the
  // error message resets it whenever the error changes, and it can never leak
  // into a later, different failure (or a retry of this one).
  const [fixSentFor, setFixSentFor] = useState<string | null>(null);
  // Synchronous twin of fixSentFor: a second dispatch in the same tick, before
  // React commits the state update, is stopped by this ref.
  const fixSentRef = useRef<string | null>(null);
  const [nearFromObserver, setNearFromObserver] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  // Seeded from the cache-backed initial state: a cached remount may skip the
  // cache-sync effect entirely (off-screen), and refs that started at null
  // would then neither clear a stale diagram on a code change nor retain it
  // when a theme re-render fails.
  const svgRef = useRef<string | null>(svg);
  const svgSourceRef = useRef<string | null>(svg ? code : null);
  const latestCodeRef = useRef(code);
  // Layout effect (not render): a discarded concurrent render must not
  // poison the lineage guard with source that never committed.
  useLayoutEffect(() => {
    latestCodeRef.current = code;
  }, [code]);

  const near = viewportNear ?? nearFromObserver;
  // Mermaid itself substitutes a placeholder above maxTextSize, so an
  // oversized fence can never become a real diagram. Refuse before the
  // engine (no parse, no render) and show the source instead.
  const oversized = code.length > MERMAID_MAX_CHARS;
  // Shared by every branch: the same identity and streaming state, disabled
  // while the fence is incomplete.
  const artifactActions = (
    <ArtifactFenceActions
      identity={artifactFence ?? null}
      language="mermaid"
      streaming={isIncomplete}
      className="px-3.5 pb-1.5"
    />
  );

  useEffect(() => {
    if (viewportNear !== undefined) return;
    if (typeof IntersectionObserver === "undefined") {
      setNearFromObserver(true);
      return;
    }
    const host = hostRef.current;
    if (!host) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearFromObserver(true);
          observer.disconnect();
        }
      },
      { root: scrollAncestorOf(host), rootMargin: `${MERMAID_VIEWPORT_MARGIN_PX}px` },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [viewportNear]);

  useEffect(() => {
    const cacheKey = svgCacheKey(snapshot, code);
    // A cache hit (same theme + source) paints at once and wins over the
    // source-change clear below - otherwise a remount would flicker through
    // an empty state before showing the cached diagram.
    const cachedSvg = isIncomplete || !near || oversized ? undefined : svgCacheGet(cacheKey);
    if (cachedSvg !== undefined) {
      if (svgRef.current !== cachedSvg) {
        svgRef.current = cachedSvg;
        svgSourceRef.current = code;
        setSvg(cachedSvg);
        setError(null);
        setStaleError(false);
      }
      return;
    }
    // Source changed: the retained SVG depicts the OLD source — clear it
    // immediately so a stale diagram cannot linger for new source.
    // (Theme-switch re-renders keep the same source and retain it.)
    if (svgSourceRef.current !== null && svgSourceRef.current !== code) {
      svgSourceRef.current = null;
      svgRef.current = null;
      setSvg(null);
      setError(null);
      setStaleError(false);
    }
    if (isIncomplete || !near || oversized) {
      return;
    }
    let alive = true;
    const captured = code;
    const capturedConfig = config;
    enqueueRender(async () => {
      // A queued task whose owner already unmounted must NOT render: its
      // result would be dropped anyway, while the (slow) engine call would
      // hold the shared queue and leave every later diagram pending.
      if (!alive || latestCodeRef.current !== captured) throw STALE_RENDER;
      const plugin = await loadPlugin();
      if (!alive || latestCodeRef.current !== captured) throw STALE_RENDER;
      const instance = plugin.getMermaid(capturedConfig);
      const renderPromise = instance.render(
        `tbai-mermaid-${attempt}-${++mermaidCounter}`,
        captured,
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const rendered = await Promise.race([
          renderPromise,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error("Diagram render timed out")),
              renderTimeoutMs,
            );
          }),
        ]);
        return rendered.svg;
      } finally {
        clearTimeout(timer);
        // On timeout the engine call keeps running unobserved; neutralize it
        // so a later rejection cannot surface as an unhandled rejection.
        void renderPromise.catch(() => undefined);
      }
    })
      .then((nextSvg) => {
        if (!alive || latestCodeRef.current !== captured) return;
        svgRef.current = nextSvg;
        svgSourceRef.current = captured;
        svgCacheSet(cacheKey, nextSvg);
        setSvg(nextSvg);
        setError(null);
        setStaleError(false);
      })
      .catch((cause: unknown) => {
        if (!alive || cause === STALE_RENDER || latestCodeRef.current !== captured) return;
        if (svgRef.current) {
          // Theme-switch (or source-change) failure with a good diagram
          // already on screen: retain the stale SVG, note the failure.
          setStaleError(true);
          return;
        }
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, [code, attempt, isIncomplete, near, config, snapshot, loadPlugin, oversized, renderTimeoutMs]);

  if (oversized) {
    // No Retry: retrying cannot change the size. The source is disclosed so
    // the reader can still read or copy the diagram text.
    return (
      <div
        ref={hostRef}
        data-slot="mermaid-too-large"
        {...artifactIdentityAttrs(artifactFence ?? null)}
        className="border-border/50 bg-muted/30 rounded-b-xl border border-t-0 p-3.5"
      >
        <p role="alert" className="text-muted-foreground text-sm">
          Diagram is too large to render ({code.length.toLocaleString()} characters; the limit is{" "}
          {MERMAID_MAX_CHARS.toLocaleString()}).
        </p>
        <details className="mt-2">
          <summary className="text-muted-foreground cursor-pointer text-xs">Source</summary>
          <Pre>
            <Code>{code}</Code>
          </Pre>
        </details>
        {artifactActions}
      </div>
    );
  }

  if (svg) {
    return (
      <div ref={hostRef} {...artifactIdentityAttrs(artifactFence ?? null)}>
        <MermaidZoomOverlay svg={svg} sourceCode={code} />
        {staleError && (
          <p className="text-muted-foreground px-3.5 py-1.5 text-xs">
            Diagram could not be updated.
          </p>
        )}
        {artifactActions}
      </div>
    );
  }

  if (error) {
    // A deterministic engine crash gets a human summary; the raw message stays
    // one line below (and unclassified errors keep the current single line).
    const hint = mermaidErrorHint(error, code);
    // One click per error: the flag belongs to the message it was sent for.
    const fixSent = fixSentFor === error;
    return (
      <div
        ref={hostRef}
        data-slot="mermaid-fallback"
        {...artifactIdentityAttrs(artifactFence ?? null)}
        className="aui-mermaid-error border-border/50 bg-muted/30 rounded-b-xl border border-t-0 p-3.5"
      >
        <p role="alert" className="text-destructive text-sm">
          {hint ?? error}
        </p>
        {hint !== null ? <p className="text-muted-foreground mt-1 text-xs">{error}</p> : null}
        <button
          type="button"
          className="mt-2 text-sm underline underline-offset-2"
          onClick={() => setAttempt((value) => value + 1)}
        >
          Retry
        </button>
        {onFixWithAi ? (
          <button
            type="button"
            className="mt-2 ml-3 text-sm underline underline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={fixDisabled || fixSent}
            onClick={() => {
              // Same-tick guard first: the disabled attribute only applies
              // after the state below commits.
              if (fixSentRef.current === error) return;
              fixSentRef.current = error;
              const sent = onFixWithAi(buildMermaidFixPrompt(code, error, hint));
              if (!sent) {
                // Refused or failed: clear the marker so the user can retry
                // instead of hitting a dead end.
                fixSentRef.current = null;
                setFixSentFor(null);
                return;
              }
              setFixSentFor(error);
            }}
          >
            Fix with AI
          </button>
        ) : null}
        <details className="mt-2">
          <summary className="text-muted-foreground cursor-pointer text-xs">Source</summary>
          <Pre>
            <Code>{code}</Code>
          </Pre>
        </details>
        {artifactActions}
      </div>
    );
  }

  // Loading / incomplete / off-screen skeleton: plain source through the
  // adapter Pre/Code so layout holds. aria-busy is true in ALL of these
  // sub-states (content arriving, off-screen pending, or engine loading);
  // it disappears only when this branch is replaced (ready/error).
  return (
    <div
      ref={hostRef}
      aria-busy={true}
      data-testid="streamdown-mermaid-loading"
      {...artifactIdentityAttrs(artifactFence ?? null)}
    >
      <Pre>
        <Code>{code}</Code>
      </Pre>
      {artifactActions}
    </div>
  );
};

/**
 * Inline diagram + expand trigger + fullscreen zoom overlay.
 * Width-based zoom: the content host width scales (rounded px), pan is a
 * plain translate — no `transform: scale()` on the SVG (blur defect).
 */
const MermaidZoomOverlay: FC<{ svg: string; sourceCode: string }> = ({ svg, sourceCode }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [transform, setTransform] = useState<ZoomState>({ x: 0, y: 0, scale: 1 });
  const [fitWidth, setFitWidth] = useState(0);
  const [contentSize, setContentSize] = useState<ViewportSize>({ width: 0, height: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(
    null,
  );
  const transformRef = useRef(transform);
  transformRef.current = transform;
  const contentSizeRef = useRef(contentSize);
  contentSizeRef.current = contentSize;
  const { isCopied, copyToClipboard } = useCopyToClipboard();

  const handleClose = useCallback(() => {
    setIsOpen(false);
    setTransform({ x: 0, y: 0, scale: 1 });
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        handleClose();
        return;
      }
      if (e.key !== "Tab") return;
      const focusables = overlayRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      const first = focusables?.[0];
      const last = focusables?.[focusables.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, handleClose]);

  useEffect(() => {
    if (!isOpen) return;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) closeRef.current?.focus();
  }, [isOpen]);

  // Measure fit width + content size while open.
  useEffect(() => {
    if (!isOpen) return;
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return;
    const measure = () => {
      const vp: ViewportSize = { width: viewport.clientWidth, height: viewport.clientHeight };
      const cs: ViewportSize = { width: content.offsetWidth, height: content.offsetHeight };
      setFitWidth(vp.width);
      setContentSize(cs);
      // Resize while open: re-clamp the current pan against the new
      // viewport/content sizes so the diagram cannot strand off-screen.
      setTransform((t) => {
        const x = clampPanOffset(t.x, vp.width, cs.width);
        const y = clampPanOffset(t.y, vp.height, cs.height);
        return x === t.x && y === t.y ? t : { ...t, x, y };
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(content);
    return () => observer.disconnect();
  }, [isOpen]);

  const zoomBy = useCallback((factor: number, cx?: number, cy?: number) => {
    const viewport = viewportRef.current;
    const vp: ViewportSize = {
      width: viewport?.clientWidth ?? 0,
      height: viewport?.clientHeight ?? 0,
    };
    setTransform((t) =>
      zoomAroundPoint(
        t,
        factor,
        cx ?? vp.width / 2,
        cy ?? vp.height / 2,
        vp,
        contentSizeRef.current,
      ),
    );
  }, []);

  // Inline zoom changes only the scale: the inline card has no pan state
  // (the horizontal scroller owns overflow), so the width-based scale is
  // enough and the shared `transform.scale` keeps overlay and inline in sync.
  const zoomInline = useCallback((factor: number) => {
    setTransform((t) => ({ ...t, scale: clampScale(t.scale * factor) }));
  }, []);

  const resetZoom = useCallback(() => setTransform({ x: 0, y: 0, scale: 1 }), []);

  const downloadSvg = useCallback(() => {
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = DIAGRAM_DOWNLOAD_FILENAME;
    anchor.click();
    // Revoke on the next task: revoking synchronously can cancel the
    // download in some engines before it starts.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }, [svg]);

  // Non-passive wheel listener: React's synthetic wheel is passive at the
  // root, so page scroll cannot be prevented from there.
  useEffect(() => {
    if (!isOpen) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = viewport.getBoundingClientRect();
      zoomBy(
        Math.exp(-e.deltaY * WHEEL_ZOOM_SENSITIVITY),
        e.clientX - rect.left,
        e.clientY - rect.top,
      );
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [isOpen, zoomBy]);

  const onPointerDown = (e: React.PointerEvent) => {
    // Primary button only: middle/right presses must not start a pan
    // (they belong to autoscroll / context-menu behaviour).
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const t = transformRef.current;
    drag.current = {
      startX: e.clientX,
      startY: e.clientY,
      originX: t.x,
      originY: t.y,
    };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const viewport = viewportRef.current;
    const vp: ViewportSize = {
      width: viewport?.clientWidth ?? 0,
      height: viewport?.clientHeight ?? 0,
    };
    setTransform((t) =>
      panBy(
        t,
        e.clientX - d.startX - (t.x - d.originX),
        e.clientY - d.startY - (t.y - d.originY),
        vp,
        contentSizeRef.current,
      ),
    );
  };

  const onPointerUp = () => {
    drag.current = null;
  };

  const contentWidthPx = fitWidth > 0 ? contentWidthForScale(fitWidth, transform.scale) : undefined;

  // Inline only: the overlay sizes its own content from the measured viewport
  // (`contentWidthPx`), so a rem width there would fight it.
  const inlineSvg = useMemo(() => sizeMermaidSvgForRem(svg), [svg]);

  // The inline card is a horizontal scroller; when the width-based scale
  // changes, keep the visual centre fixed instead of letting the diagram
  // drift left (grow) or right (shrink).
  const scrollRef = useRef<HTMLDivElement>(null);
  // Height pinned while the overlay is open, so swapping the inline svg out
  // does not collapse the card and jump the transcript.
  const [openHeight, setOpenHeight] = useState<number | null>(null);
  // Inline scroll position captured when the overlay opened, with the scale it
  // was measured at (see the restore effect below).
  const savedInlineRef = useRef<{ left: number; scale: number } | null>(null);
  const previousScaleRef = useRef(transform.scale);
  useLayoutEffect(() => {
    const element = scrollRef.current;
    const previous = previousScaleRef.current;
    previousScaleRef.current = transform.scale;
    if (!element || previous === transform.scale) return;
    element.scrollLeft = centeredScrollLeft(
      element.scrollLeft,
      element.clientWidth,
      transform.scale / previous,
    );
  }, [transform.scale]);

  const handleOpen = useCallback(() => {
    const scroller = scrollRef.current;
    savedInlineRef.current = {
      left: scroller?.scrollLeft ?? 0,
      scale: transformRef.current.scale,
    };
    // A non-positive measurement is not a pin: height 0 would collapse the card.
    const height = scroller?.offsetHeight ?? 0;
    setOpenHeight(height > 0 ? height : null);
    setIsOpen(true);
  }, []);

  // Restores the inline scroll position on close, but ONLY when the diagram
  // was at scale 1 when it opened: a zoomed open resets the scale on close,
  // and the centering effect above must own scrollLeft then instead of being
  // overwritten by a position measured at the old scale. Clears either way.
  // Declared AFTER the centering effect so it runs second in the same commit.
  useLayoutEffect(() => {
    if (isOpen) return;
    const saved = savedInlineRef.current;
    if (saved === null) return;
    savedInlineRef.current = null;
    setOpenHeight(null);
    if (saved.scale === 1 && scrollRef.current) scrollRef.current.scrollLeft = saved.left;
  }, [isOpen]);

  return (
    <div
      data-slot="mermaid-zoom-wrap"
      className="aui-mermaid-zoom-wrap group/mermaid relative mt-3"
    >
      <div
        data-slot="mermaid-toolbar"
        className="aui-mermaid-toolbar border-border/50 bg-muted/50 text-muted-foreground flex items-center justify-between gap-1 rounded-t-xl border border-b-0 px-3.5 py-1.5 text-xs"
      >
        <span className="aui-mermaid-language font-medium lowercase">mermaid</span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => zoomInline(ZOOM_OUT_FACTOR)}
            className="hover:text-foreground cursor-pointer rounded-sm p-1.5"
          >
            <Minus className="size-4" />
          </button>
          <span
            data-slot="mermaid-zoom-percent"
            className="min-w-9 text-center text-2xs tabular-nums"
          >
            {Math.round(transform.scale * 100)}%
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => zoomInline(ZOOM_IN_FACTOR)}
            className="hover:text-foreground cursor-pointer rounded-sm p-1.5"
          >
            <Plus className="size-4" />
          </button>
          <button
            type="button"
            aria-label="Reset zoom"
            onClick={resetZoom}
            className="hover:text-foreground cursor-pointer rounded-sm p-1.5"
          >
            <RotateCcw className="size-4" />
          </button>
          <button
            type="button"
            aria-label="Download SVG"
            onClick={downloadSvg}
            className="hover:text-foreground cursor-pointer rounded-sm p-1.5"
          >
            <Download className="size-4" />
          </button>
          <button
            type="button"
            aria-label="Copy source"
            onClick={() => copyToClipboard(sourceCode)}
            className="hover:text-foreground cursor-pointer rounded-sm p-1.5"
          >
            {isCopied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
          </button>
          <button
            ref={triggerRef}
            type="button"
            data-slot="mermaid-zoom-trigger"
            aria-label="Expand diagram"
            onClick={handleOpen}
            className="aui-mermaid-zoom-trigger hover:text-foreground cursor-pointer rounded-sm p-1.5"
          >
            <Maximize2 className="size-4" />
          </button>
        </div>
      </div>
      <div
        ref={scrollRef}
        data-slot="mermaid-diagram"
        className="aui-mermaid-diagram bg-muted/30 border-border/50 overflow-x-auto rounded-b-xl border border-t-0 p-2"
        style={isOpen ? { height: openHeight ?? undefined } : undefined}
      >
        {!isOpen && (
          <div
            data-slot="mermaid-diagram-scale"
            // No max-width clamp: a natural-width SVG (gantt useMaxWidth false)
            // must stay wide and scroll in the host instead of shrinking to an
            // unreadable size. Default diagrams already emit width: 100%.
            className="[&_svg]:mx-auto [&_svg]:h-auto"
            style={{ width: `${transform.scale * 100}%` }}
            // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG comes from the @streamdown/mermaid singleton, which renders with securityLevel "strict" and suppressErrorRendering (plugin defaults); SVG injection is the only way to display engine output, and model-authored source cannot inject markup through the strict engine.
            dangerouslySetInnerHTML={{ __html: inlineSvg }}
          />
        )}
      </div>
      {isOpen &&
        createPortal(
          <div
            ref={overlayRef}
            data-slot="mermaid-zoom-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="Diagram"
            className="aui-mermaid-zoom-overlay fade-in animate-in bg-background fixed inset-0 z-50 duration-200"
          >
            <div
              ref={viewportRef}
              className="aui-mermaid-zoom-viewport h-full w-full cursor-grab touch-none overflow-hidden active:cursor-grabbing"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            >
              <div
                style={{
                  transform: `translate(${transform.x}px, ${transform.y}px)`,
                }}
              >
                <div
                  ref={contentRef}
                  data-slot="mermaid-zoom-content"
                  className="aui-mermaid-zoom-content mx-auto [&_svg]:h-auto [&_svg]:w-full"
                  style={contentWidthPx !== undefined ? { width: contentWidthPx } : undefined}
                  // biome-ignore lint/security/noDangerouslySetInnerHtml: same strict-engine SVG as the inline diagram above, rendered with its original ids so mermaid's own theme CSS keeps matching.
                  dangerouslySetInnerHTML={{ __html: svg }}
                />
              </div>
            </div>
            <div
              data-slot="mermaid-zoom-toolbar"
              className="aui-mermaid-zoom-toolbar absolute top-4 right-4 flex items-center gap-1 rounded-lg border-none p-1 glass-surface shadow-floating"
            >
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => zoomBy(ZOOM_IN_FACTOR)}
                className="text-muted-foreground hover:text-foreground cursor-pointer rounded-sm p-1.5"
              >
                <Plus className="size-4" />
              </button>
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => zoomBy(ZOOM_OUT_FACTOR)}
                className="text-muted-foreground hover:text-foreground cursor-pointer rounded-sm p-1.5"
              >
                <Minus className="size-4" />
              </button>
              <button
                type="button"
                aria-label="Reset zoom"
                onClick={resetZoom}
                className="text-muted-foreground hover:text-foreground cursor-pointer rounded-sm p-1.5"
              >
                <RotateCcw className="size-4" />
              </button>
              <button
                type="button"
                aria-label="Download SVG"
                onClick={downloadSvg}
                className="text-muted-foreground hover:text-foreground cursor-pointer rounded-sm p-1.5"
              >
                <Download className="size-4" />
              </button>
              <button
                type="button"
                aria-label="Copy source"
                onClick={() => copyToClipboard(sourceCode)}
                className="text-muted-foreground hover:text-foreground cursor-pointer rounded-sm p-1.5"
              >
                {isCopied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
              </button>
              <button
                ref={closeRef}
                type="button"
                aria-label="Close"
                onClick={handleClose}
                className="text-muted-foreground hover:text-foreground cursor-pointer rounded-sm p-1.5"
              >
                <X className="size-4" />
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};

/** What the error card needs from the runtime: the action and its disabled state. */
export interface MermaidFixAction {
  readonly onFixWithAi: ((prompt: string) => boolean) | undefined;
  readonly fixDisabled: boolean;
}

/**
 * Wires the error card's "Fix with AI" action to the ACTIVE runtime, so it
 * behaves identically in Direct Chat and OpenCode Chat - no engine-specific
 * branch.
 *
 * `s.optional.thread` is the documented non-throwing seam, so it is safe
 * during render (it resolves to undefined outside a runtime provider, and the
 * action is then omitted). The non-optional accessors - `aui.thread()`,
 * `aui.thread.getState()`, `aui.composer.getState()` - are confined to the
 * click handler, which re-reads the gates LIVE instead of trusting the values
 * captured by its render.
 */
export function useMermaidFixAction(): MermaidFixAction {
  const aui = useAui();
  const hasThread = useAuiState((s) => s.optional.thread !== undefined);
  const threadRunning = useAuiState((s) => s.optional.thread?.isRunning ?? false);
  const threadSendDisabled = useAuiState((s) => s.optional.thread?.isSendDisabled ?? false);
  const offline = useAvailabilityStore((state) => state.status === "offline");

  if (!hasThread) return { onFixWithAi: undefined, fixDisabled: false };

  const onFixWithAi = (prompt: string): boolean => {
    try {
      const liveThread = aui.thread.getState();
      if (liveThread.isRunning || liveThread.isSendDisabled) return false;
      if (useAvailabilityStore.getState().status === "offline") return false;
      aui.thread().append(buildMermaidFixAppendInput(prompt, aui.composer.getState().runConfig));
      return true;
    } catch (cause) {
      // A disposed runtime must never crash the fence; the prompt text is
      // never logged.
      logger.warn("chat", "mermaid_fix_with_ai_failed", {
        errorType: cause instanceof Error ? cause.name : typeof cause,
        errorMessage: cause instanceof Error ? cause.message : String(cause),
      });
      return false;
    }
  };

  return { onFixWithAi, fixDisabled: threadRunning || threadSendDisabled || offline };
}

/**
 * The `plugins.renderers` entry for mermaid.
 *
 * `isIncomplete` comes from `CustomRendererProps`: Streamdown's code component
 * computes it with `useIsCodeFenceIncomplete()` in the same render context and
 * passes it to every renderer (verified in the installed dist: the hook is
 * exported as the same internal `Xe()` the code component calls), so reading
 * the prop is equivalent to calling the hook here - and keeps this module free
 * of a second subscription.
 */
export const StreamdownMermaidRenderer: FC<CustomRendererProps> = ({ code, isIncomplete }) => {
  const { onFixWithAi, fixDisabled } = useMermaidFixAction();
  // Read-only: the enclosing code dispatcher already claimed this fence's
  // ordinal, so the renderer exposes the same identity without claiming again.
  const fence = useArtifactFence();
  return (
    <MermaidRendererInner
      code={code}
      components={NATIVE_CODE_PARTS}
      isIncomplete={isIncomplete}
      onFixWithAi={onFixWithAi}
      fixDisabled={fixDisabled}
      artifactFence={fence}
    />
  );
};

StreamdownMermaidRenderer.displayName = "StreamdownMermaidRenderer";
