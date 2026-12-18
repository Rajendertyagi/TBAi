/**
 * `GET /api/workbench/screenshots/:id` - the media route over the bounded
 * screenshot store.
 *
 * Proven here: the bytes come back exactly, the Content-Type is the stored
 * magic-byte MIME (never a hardcoded png), the response is `nosniff`, an
 * unknown id and an expired id are the same 404, and a malformed id is
 * refused before it can address anything.
 *
 * Isolation: `tests/setup.ts` redirects DATA_DIR/WORKSPACE_DIR to a per-file
 * sandbox; the screenshot store is in-memory and cleared between cases.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { Hono } from "hono";
import workbenchApp from "@/routes/workbench.ts";
import { SCREENSHOT_TTL_MS, screenshotStore } from "@/services/browser/screenshots.ts";

const app = new Hono();
app.route("/api/workbench", workbenchApp);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const WEBP = (() => {
  const data = new Uint8Array(16);
  data.set(
    [..."RIFF"].map((c) => c.charCodeAt(0)),
    0,
  );
  data.set(
    [..."WEBP"].map((c) => c.charCodeAt(0)),
    8,
  );
  return data;
})();

beforeEach(() => {
  screenshotStore.clear();
});

afterEach(() => {
  screenshotStore.clear();
});

function registerPng(): string {
  const result = screenshotStore.register(PNG);
  if (!result.ok) throw new Error("expected a registered screenshot");
  return result.screenshot.screenshotId;
}

function get(id: string) {
  return app.request(`/api/workbench/screenshots/${id}`);
}

describe("GET /api/workbench/screenshots/:id", () => {
  it("serves the exact bytes with the detected MIME and nosniff", async () => {
    const id = registerPng();

    const res = await get(id);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
  });

  it("serves jpeg and webp with their own content types, not a hardcoded png", async () => {
    const jpeg = screenshotStore.register(JPEG);
    const webp = screenshotStore.register(WEBP);
    if (!jpeg.ok || !webp.ok) throw new Error("expected registrations");

    const jpegRes = await get(jpeg.screenshot.screenshotId);
    const webpRes = await get(webp.screenshot.screenshotId);

    expect(jpegRes.headers.get("content-type")).toBe("image/jpeg");
    expect(webpRes.headers.get("content-type")).toBe("image/webp");
  });

  it("answers 404 for an unknown id", async () => {
    const res = await get("00000000-0000-0000-0000-000000000000");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error?: string }).error).toBe("screenshot_not_found");
  });

  it("answers 404 for a malformed id, never resolving it", async () => {
    expect((await get("x".repeat(65))).status).toBe(404);
    expect((await get(encodeURIComponent("../secret"))).status).toBe(404);
    expect((await get(encodeURIComponent("a b"))).status).toBe(404);
  });

  it("answers 404 once the entry has expired", async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const id = registerPng();
      expect((await get(id)).status).toBe(200);

      jest.setSystemTime(new Date(Date.now() + SCREENSHOT_TTL_MS));
      expect((await get(id)).status).toBe(404);
    } finally {
      jest.useRealTimers();
    }
  });
});
