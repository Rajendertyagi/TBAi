/**
 * The screenshot media store: magic-byte MIME, the strict byte cap, bounded
 * cleanup and the no-host-path contract.
 *
 * These are the properties the media route and the tool result rely on: a
 * wrong MIME would be served with the wrong Content-Type under `nosniff`, an
 * unbounded store would grow with every capture, and a leaked path would undo
 * the whole reason the id exists.
 */
import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  detectScreenshotMime,
  registerScreenshotFile,
  SCREENSHOT_MAX_BYTES,
  SCREENSHOT_MAX_ENTRIES,
  SCREENSHOT_TTL_MS,
  ScreenshotStore,
} from "@/services/browser/screenshots.ts";

const PNG_PREFIX = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** A minimal byte blob with an arbitrary prefix and a total size. */
function blob(prefix: readonly number[], size: number): Uint8Array {
  const data = new Uint8Array(Math.max(size, prefix.length));
  data.set(prefix, 0);
  return data;
}

function riffWebp(size = 16): Uint8Array {
  const data = new Uint8Array(size);
  data.set(
    [..."RIFF"].map((c) => c.charCodeAt(0)),
    0,
  );
  data.set(
    [..."WEBP"].map((c) => c.charCodeAt(0)),
    8,
  );
  return data;
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-shot-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("detectScreenshotMime", () => {
  it("detects png, jpeg and webp from magic bytes", () => {
    expect(detectScreenshotMime(blob(PNG_PREFIX, 16))).toBe("image/png");
    expect(detectScreenshotMime(JPEG)).toBe("image/jpeg");
    expect(detectScreenshotMime(riffWebp())).toBe("image/webp");
  });

  it("refuses anything else, including a truncated signature", () => {
    expect(detectScreenshotMime(new Uint8Array())).toBeNull();
    expect(detectScreenshotMime(new TextEncoder().encode("not an image"))).toBeNull();
    expect(detectScreenshotMime(blob(PNG_PREFIX.slice(0, 4), 16))).toBeNull();
    // RIFF but not WEBP (e.g. a wav file) is not a screenshot.
    const wav = riffWebp();
    wav.set(
      [..."WAVE"].map((c) => c.charCodeAt(0)),
      8,
    );
    expect(detectScreenshotMime(wav)).toBeNull();
  });
});

describe("ScreenshotStore registration", () => {
  it("returns an opaque ref with MIME and byte count", () => {
    let n = 0;
    const store = new ScreenshotStore({ newId: () => `shot-${++n}` });
    const result = store.register(blob(PNG_PREFIX, 32));
    expect(result).toEqual({
      ok: true,
      screenshot: { screenshotId: "shot-1", mimeType: "image/png", bytes: 32 },
    });
  });

  it("keeps its own copy of the bytes", () => {
    const store = new ScreenshotStore({ newId: () => "shot" });
    const data = blob(PNG_PREFIX, 16);
    const result = store.register(data);
    if (!result.ok) throw new Error("expected registration");
    data.fill(0);
    const stored = store.get(result.screenshot.screenshotId);
    expect(stored?.data[0]).toBe(0x89);
  });

  it("refuses unknown MIME and empty input with typed reasons", () => {
    const store = new ScreenshotStore();
    expect(store.register(new Uint8Array())).toEqual({ ok: false, reason: "empty" });
    expect(store.register(new TextEncoder().encode("hello"))).toEqual({
      ok: false,
      reason: "unsupported_mime",
    });
    expect(store.size()).toBe(0);
  });

  it("enforces the strict byte cap, accepting exactly the limit", () => {
    const atLimit = new ScreenshotStore().register(blob(PNG_PREFIX, SCREENSHOT_MAX_BYTES));
    expect(atLimit.ok).toBe(true);
    const overLimit = new ScreenshotStore().register(blob(PNG_PREFIX, SCREENSHOT_MAX_BYTES + 1));
    expect(overLimit).toEqual({ ok: false, reason: "too_large" });
  });

  it("evicts the oldest entry beyond the entry cap", () => {
    let n = 0;
    const store = new ScreenshotStore({ maxEntries: 2, newId: () => `shot-${++n}` });
    store.register(blob(PNG_PREFIX, 8));
    store.register(blob(PNG_PREFIX, 8));
    store.register(blob(PNG_PREFIX, 8));
    expect(store.size()).toBe(2);
    expect(store.get("shot-1")).toBeNull();
    expect(store.get("shot-2")).not.toBeNull();
    expect(store.get("shot-3")).not.toBeNull();
  });

  it("expires entries after the TTL and cleans them up", () => {
    let now = 1_000;
    const store = new ScreenshotStore({ now: () => now, newId: () => "shot" });
    store.register(blob(PNG_PREFIX, 8));

    now += SCREENSHOT_TTL_MS - 1;
    expect(store.get("shot")).not.toBeNull();

    now += 1;
    expect(store.get("shot")).toBeNull();
    expect(store.size()).toBe(0);
  });

  it("cleanup drops only expired entries", () => {
    let now = 0;
    let n = 0;
    const store = new ScreenshotStore({ now: () => now, newId: () => `shot-${++n}` });
    store.register(blob(PNG_PREFIX, 8));
    now += 5;
    store.register(blob(PNG_PREFIX, 8));

    expect(store.cleanup(now + SCREENSHOT_TTL_MS - 6)).toBe(0);
    expect(store.cleanup(now + SCREENSHOT_TTL_MS - 1)).toBe(1);
    expect(store.get("shot-2")).not.toBeNull();
  });

  it("has bounded defaults", () => {
    expect(SCREENSHOT_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(SCREENSHOT_MAX_ENTRIES).toBeGreaterThan(0);
    expect(SCREENSHOT_TTL_MS).toBeGreaterThan(0);
  });
});

describe("registerScreenshotFile", () => {
  it("reads a real file and returns no host path", () => {
    const dir = tempDir();
    const file = path.join(dir, "capture.png");
    fs.writeFileSync(file, blob(PNG_PREFIX, 24));

    const result = registerScreenshotFile(file, new ScreenshotStore({ newId: () => "shot" }));

    expect(result.ok).toBe(true);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(dir);
    expect(serialized).not.toContain("capture.png");
  });

  it("decides MIME from content, not the extension", () => {
    const dir = tempDir();
    const file = path.join(dir, "capture.png");
    fs.writeFileSync(file, "plain text, not an image");

    expect(registerScreenshotFile(file, new ScreenshotStore())).toEqual({
      ok: false,
      reason: "unsupported_mime",
    });
  });

  it("reports a missing file as unreadable", () => {
    const dir = tempDir();
    expect(registerScreenshotFile(path.join(dir, "nope.png"), new ScreenshotStore())).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  it("refuses an oversize file before reading it", () => {
    const dir = tempDir();
    const file = path.join(dir, "big.png");
    fs.writeFileSync(file, blob(PNG_PREFIX, 64));
    expect(registerScreenshotFile(file, new ScreenshotStore({ maxBytes: 32 }))).toEqual({
      ok: false,
      reason: "too_large",
    });
  });
});
