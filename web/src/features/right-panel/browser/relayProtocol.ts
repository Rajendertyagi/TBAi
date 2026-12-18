/**
 * The TBAi browser relay's wire types, as the renderer sees them.
 *
 * These are STRUCTURAL mirrors of what `src/services/browser/relay.ts` sends
 * downstream: the upstream Agent Browser messages (`status`, `tabs`, `url`,
 * `frame`, `console`) forwarded with the relay's `generation` stamp added,
 * plus the relay's own control messages (`relay_generation`, `relay_status`,
 * `relay_error`). The frontend never imports backend types.
 *
 * Parsing is defensive: every message is untrusted JSON and an unreadable one
 * is dropped, never coerced into a half-valid state.
 */
import type { NativeBrowserTab } from "../state/rightPanelStore";

/** True for a plain JSON object (arrays and null excluded). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A finite positive number, or null. */
function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** A finite non-negative number, or null. */
function nonNegativeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Geometry of the page the frame image shows, in the page's own CSS pixels.
 * `deviceWidth`/`deviceHeight` are the ONLY authority for pointer mapping -
 * they can differ from the configured viewport (observed 1264x569 vs 1280x720).
 */
export interface FrameMetadata {
  deviceWidth: number;
  deviceHeight: number;
  /** Page zoom baked into the frame; 1 when absent. */
  pageScaleFactor: number;
  scrollOffsetX: number;
  scrollOffsetY: number;
  /** Capture time (epoch ms) when the daemon reported one. */
  timestamp: number | null;
}

/** One `frame` message: base64 image bytes plus the geometry they were taken at. */
export interface FrameMessage {
  type: "frame";
  /** Monotonic frame id, echoed back in the ack. */
  seq: number;
  /** Base64 image; the format is sniffed from the bytes, never assumed. */
  data: string;
  metadata: FrameMetadata;
  /** Relay generation the frame belongs to (`null` when absent). */
  generation: number | null;
}

/** Parse a frame's metadata; null when the geometry is missing or invalid. */
function parseFrameMetadata(value: unknown): FrameMetadata | null {
  if (!isRecord(value)) return null;
  const deviceWidth = positiveNumber(value.deviceWidth);
  const deviceHeight = positiveNumber(value.deviceHeight);
  if (deviceWidth === null || deviceHeight === null) return null;
  const pageScaleFactor = positiveNumber(value.pageScaleFactor);
  return {
    deviceWidth,
    deviceHeight,
    pageScaleFactor: pageScaleFactor ?? 1,
    scrollOffsetX: nonNegativeNumber(value.scrollOffsetX) ?? 0,
    scrollOffsetY: nonNegativeNumber(value.scrollOffsetY) ?? 0,
    timestamp: nonNegativeNumber(value.timestamp),
  };
}

/** Parse one downstream `frame` message; null when it is malformed. */
export function parseFrameMessage(value: Record<string, unknown>): FrameMessage | null {
  if (value.type !== "frame") return null;
  const seq = positiveNumber(value.seq);
  if (seq === null || !Number.isInteger(seq)) return null;
  if (typeof value.data !== "string" || value.data.length === 0) return null;
  const metadata = parseFrameMetadata(value.metadata);
  if (!metadata) return null;
  const generation = typeof value.generation === "number" ? value.generation : null;
  return { type: "frame", seq, data: value.data, metadata, generation };
}

/**
 * Upstream lifecycle state of the relay's browser half:
 * - `connecting` - resolving the stream port / opening the upstream socket;
 * - `streaming` - the upstream stream socket is open;
 * - `upstream_closed` - the daemon went away on purpose;
 * - `stream_unavailable` - no stream port could be obtained.
 */
export type RelayStatusState =
  | "connecting"
  | "streaming"
  | "upstream_closed"
  | "stream_unavailable";

const RELAY_STATUS_STATES: readonly RelayStatusState[] = [
  "connecting",
  "streaming",
  "upstream_closed",
  "stream_unavailable",
];

/** Narrow an unknown relay status state. */
export function parseRelayStatusState(value: unknown): RelayStatusState | null {
  return typeof value === "string" && (RELAY_STATUS_STATES as readonly string[]).includes(value)
    ? (value as RelayStatusState)
    : null;
}

/** `status` message: the upstream session's live state. */
export interface BrowserStreamStatus {
  connected: boolean;
  engine: string | null;
  screencasting: boolean;
  viewportWidth: number | null;
  viewportHeight: number | null;
}

/** Parse a `status` message; null when it is not one. */
export function parseStreamStatus(value: Record<string, unknown>): BrowserStreamStatus | null {
  if (value.type !== "status") return null;
  return {
    connected: value.connected === true,
    engine: typeof value.engine === "string" ? value.engine : null,
    screencasting: value.screencasting === true,
    viewportWidth: positiveNumber(value.viewportWidth),
    viewportHeight: positiveNumber(value.viewportHeight),
  };
}

/**
 * Parse a `tabs` message into the store's structural tab shape. Only
 * `targetId` is required - it is the stable identity; a tab without it cannot
 * be mirrored. `owner` is TBAi's own non-authoritative metadata and is kept
 * only when the relay happens to include it.
 */
export function parseNativeTabs(value: unknown): NativeBrowserTab[] | null {
  if (!Array.isArray(value)) return null;
  const tabs: NativeBrowserTab[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.targetId !== "string" || item.targetId === "") continue;
    const url = typeof item.url === "string" && item.url !== "" ? item.url : undefined;
    const title = typeof item.title === "string" && item.title !== "" ? item.title : undefined;
    const owner = item.owner === "user" || item.owner === "agent" ? item.owner : undefined;
    tabs.push({
      targetId: item.targetId,
      active: item.active === true,
      ...(url ? { url } : {}),
      ...(title ? { title } : {}),
      ...(owner ? { owner } : {}),
    });
  }
  return tabs;
}

/** Console levels the page can report. */
export type BrowserConsoleLevel = "log" | "info" | "warn" | "error" | "debug";

const CONSOLE_LEVELS: readonly BrowserConsoleLevel[] = ["log", "info", "warn", "error", "debug"];

/** One page console message, as the relay forwards it. */
export interface BrowserConsoleEntry {
  level: BrowserConsoleLevel;
  text: string;
  /** Page URL the message came from, when the daemon reports one. */
  url: string | null;
  /** Relay generation at receipt; a superseded entry belongs to a gone page. */
  generation: number | null;
}

/**
 * Parse a downstream `console` message.
 *
 * The upstream shape is not pinned, so the known spellings are accepted
 * defensively (`level`/`text` at the top or under a nested `message`), and
 * anything without readable text is dropped rather than coerced. `generation`
 * is stamped by the caller from the relay state at receipt.
 */
export function parseConsoleMessage(
  value: Record<string, unknown>,
  generation: number | null,
): BrowserConsoleEntry | null {
  if (value.type !== "console") return null;
  const nested = isRecord(value.message) ? value.message : null;
  const rawLevel = value.level ?? nested?.level;
  const level = CONSOLE_LEVELS.find((candidate) => candidate === rawLevel) ?? "log";
  const rawText =
    typeof value.text === "string"
      ? value.text
      : typeof nested?.text === "string"
        ? nested.text
        : typeof value.message === "string"
          ? value.message
          : null;
  if (rawText === null || rawText === "") return null;
  const rawUrl = value.url ?? nested?.url;
  return {
    level,
    text: rawText,
    url: typeof rawUrl === "string" && rawUrl !== "" ? rawUrl : null,
    generation,
  };
}

/**
 * The newest error entry of one generation: what "Fix with AI" acts on.
 * Entries from a superseded generation belong to a page that is gone.
 */
export function latestConsoleError(
  entries: readonly BrowserConsoleEntry[],
  generation: number | null,
): BrowserConsoleEntry | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.level !== "error") continue;
    if (generation !== null && entry.generation !== null && entry.generation !== generation) {
      continue;
    }
    return entry;
  }
  return null;
}

/** Parse one downstream text message to a JSON object; null when it is not one. */
export function parseRelayMessage(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
