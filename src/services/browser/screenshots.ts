/**
 * Screenshot media store: bounded, in-memory, path-free.
 *
 * A browser screenshot is bytes the chat UI needs to DISPLAY, not a path it can
 * be trusted with. The agent-browser CLI writes a file and prints where it put
 * it; that host path stops here. The file is read, its MIME is decided from the
 * bytes themselves (a `.png` name proves nothing), and the bytes are kept under
 * an opaque id that `GET /api/workbench/screenshots/:id` serves.
 *
 * Everything is bounded because screenshots accumulate:
 * - one screenshot may be at most {@link SCREENSHOT_MAX_BYTES} (the plan's
 *   strict <= 2 MB cap), refused rather than truncated - a half image renders
 *   as corruption;
 * - at most {@link SCREENSHOT_MAX_ENTRIES} are kept; the oldest is evicted;
 * - an entry expires after {@link SCREENSHOT_TTL_MS}, so a stale chat message
 *   shows the UI's expired fallback instead of holding memory forever.
 *
 * Zero host paths leave this module: `registerScreenshotFile()` is the only
 * function that touches the filesystem, and every public result carries ids,
 * MIME types and byte counts only.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { logger } from "../../lib/logger";

/** Hard ceiling for one stored screenshot (2 MiB - the plan's 2 MB cap). */
export const SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;

/** How many screenshots stay addressable before the oldest is evicted. */
export const SCREENSHOT_MAX_ENTRIES = 16;

/** How long one screenshot stays addressable after it was registered. */
export const SCREENSHOT_TTL_MS = 10 * 60 * 1000;

/** The only MIME types a screenshot may be, decided from magic bytes. */
export type ScreenshotMimeType = "image/png" | "image/jpeg" | "image/webp";

/** What a tool result carries: identity and shape, never the image bytes. */
export interface BrowserScreenshotRef {
  screenshotId: string;
  mimeType: ScreenshotMimeType;
  bytes: number;
}

/** Why a registration was refused; stable codes for logs and tests. */
export type ScreenshotRefusalReason = "empty" | "unsupported_mime" | "too_large" | "unreadable";

/** Typed registration outcome - a refusal is never a silent null. */
export type ScreenshotRegistration =
  | { ok: true; screenshot: BrowserScreenshotRef }
  | { ok: false; reason: ScreenshotRefusalReason };

/** One stored screenshot, as the media route reads it. */
export interface StoredScreenshot {
  mimeType: ScreenshotMimeType;
  /**
   * The image bytes. Held as a plain `ArrayBuffer`-backed view so it is a
   * valid `BodyInit` at the media route without a cast.
   */
  data: Uint8Array<ArrayBuffer>;
  createdAt: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;
/** WebP is a RIFF container: "RIFF" + 4 size bytes + "WEBP". */
const RIFF_MAGIC = "RIFF";
const WEBP_MAGIC = "WEBP";
const WEBP_MIN_BYTES = 12;

function matchesSignature(data: Uint8Array, signature: readonly number[]): boolean {
  if (data.length < signature.length) return false;
  return signature.every((byte, index) => data[index] === byte);
}

function asciiAt(data: Uint8Array, offset: number, length: number): string {
  let text = "";
  for (let i = offset; i < offset + length; i++) text += String.fromCharCode(data[i] ?? 0);
  return text;
}

/**
 * Detect the screenshot MIME from its magic bytes.
 *
 * Content is the only authority: the CLI's file extension is not consulted, so
 * a text file named `shot.png` is refused instead of served as an image.
 *
 * @param data - The candidate bytes.
 * @returns The detected MIME, or null when it is not png/jpeg/webp.
 */
export function detectScreenshotMime(data: Uint8Array): ScreenshotMimeType | null {
  if (matchesSignature(data, PNG_SIGNATURE)) return "image/png";
  if (matchesSignature(data, JPEG_SIGNATURE)) return "image/jpeg";
  if (
    data.length >= WEBP_MIN_BYTES &&
    asciiAt(data, 0, 4) === RIFF_MAGIC &&
    asciiAt(data, 8, 4) === WEBP_MAGIC
  ) {
    return "image/webp";
  }
  return null;
}

export interface ScreenshotStoreOptions {
  /** Clock, injectable so expiry is testable without waiting. */
  now?: () => number;
  /** Per-screenshot byte cap; defaults to {@link SCREENSHOT_MAX_BYTES}. */
  maxBytes?: number;
  /** Entry cap; defaults to {@link SCREENSHOT_MAX_ENTRIES}. */
  maxEntries?: number;
  /** Entry lifetime; defaults to {@link SCREENSHOT_TTL_MS}. */
  ttlMs?: number;
  /** Id generator; defaults to a random UUID. */
  newId?: () => string;
}

/**
 * Bounded in-memory screenshot store.
 *
 * The id is opaque (a random UUID by default): it names nothing on disk and
 * reveals nothing about the page it came from. Entries are dropped on expiry,
 * on the entry cap and on demand, so memory is bounded by
 * `maxEntries * maxBytes` at worst.
 */
export class ScreenshotStore {
  readonly maxBytes: number;
  readonly maxEntries: number;
  readonly ttlMs: number;
  private readonly entries = new Map<string, StoredScreenshot>();
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(options: ScreenshotStoreOptions = {}) {
    // Late-bound: a captured `Date.now` reference would bypass fake clocks.
    this.now = options.now ?? (() => Date.now());
    this.maxBytes = options.maxBytes ?? SCREENSHOT_MAX_BYTES;
    this.maxEntries = options.maxEntries ?? SCREENSHOT_MAX_ENTRIES;
    this.ttlMs = options.ttlMs ?? SCREENSHOT_TTL_MS;
    this.newId = options.newId ?? (() => randomUUID());
  }

  /**
   * Validate and store one screenshot.
   *
   * @param data - The image bytes; copied, so the caller keeps no handle.
   * @returns The opaque ref, or a typed refusal (empty/oversize/unknown MIME).
   */
  register(data: Uint8Array): ScreenshotRegistration {
    if (data.length === 0) return { ok: false, reason: "empty" };
    if (data.length > this.maxBytes) return { ok: false, reason: "too_large" };
    const mimeType = detectScreenshotMime(data);
    if (!mimeType) return { ok: false, reason: "unsupported_mime" };

    const now = this.now();
    this.cleanup(now);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }

    const screenshotId = this.newId();
    this.entries.set(screenshotId, { mimeType, data: data.slice(), createdAt: now });
    logger.debug("browser", "browser.screenshot_registered", {
      mimeType,
      bytes: data.length,
    });
    return { ok: true, screenshot: { screenshotId, mimeType, bytes: data.length } };
  }

  /**
   * Read one screenshot by id.
   *
   * @param screenshotId - The opaque id from a tool result.
   * @returns The stored bytes/MIME, or null when unknown or expired.
   */
  get(screenshotId: string): StoredScreenshot | null {
    const entry = this.entries.get(screenshotId);
    if (!entry) return null;
    if (this.now() - entry.createdAt >= this.ttlMs) {
      this.entries.delete(screenshotId);
      return null;
    }
    return entry;
  }

  /**
   * Drop every expired entry.
   *
   * @param now - Clock value to judge against; defaults to the store clock.
   * @returns How many entries were removed.
   */
  cleanup(now: number = this.now()): number {
    let removed = 0;
    for (const [id, entry] of this.entries) {
      if (now - entry.createdAt >= this.ttlMs) {
        this.entries.delete(id);
        removed++;
      }
    }
    return removed;
  }

  /** Number of entries currently held (expired ones included until read). */
  size(): number {
    return this.entries.size;
  }

  /** Drop every entry; used by tests and by a scope teardown. */
  clear(): void {
    this.entries.clear();
  }
}

/** The process-wide store behind the media route. */
export const screenshotStore = new ScreenshotStore();

/**
 * Read a CLI-written screenshot file and register it.
 *
 * The path is an input only: it is stat'ed for an early size bound, read, and
 * then dropped. Nothing returned from here mentions it.
 *
 * @param filePath - The path the CLI printed.
 * @param store - Store to register into; defaults to the process-wide one.
 * @returns The opaque ref, or a typed refusal.
 */
export function registerScreenshotFile(
  filePath: string,
  store: ScreenshotStore = screenshotStore,
): ScreenshotRegistration {
  let data: Uint8Array;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { ok: false, reason: "unreadable" };
    // Early bound: never read a file the store would refuse anyway.
    if (stat.size > store.maxBytes) return { ok: false, reason: "too_large" };
    data = new Uint8Array(fs.readFileSync(filePath));
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  return store.register(data);
}
