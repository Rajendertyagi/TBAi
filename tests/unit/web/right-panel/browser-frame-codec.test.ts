/**
 * Frame decoding: the wire carries base64 image bytes with NO format field, so
 * the format is sniffed from the signature (JPEG/PNG/WebP) and painting is the
 * ack boundary. Decoding is injected here - no real codec in unit tests.
 */
import { describe, expect, it } from "bun:test";
import {
  base64ToBytes,
  type FrameMime,
  paintFrameToCanvas,
  type PaintableCanvas,
  sniffFrameMime,
} from "@web/features/right-panel/browser/frameCodec";
import type { FrameMessage } from "@web/features/right-panel/browser/relayProtocol";

/** Valid base64 payloads carrying each signature. */
const JPEG_PAYLOAD = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0x00));
const PNG_PAYLOAD = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x00));
const WEBP_PAYLOAD = btoa("RIFFxxxx");

function frame(data: string, seq = 1, deviceWidth = 640, deviceHeight = 360): FrameMessage {
  return {
    type: "frame",
    seq,
    data,
    metadata: {
      deviceWidth,
      deviceHeight,
      pageScaleFactor: 1,
      scrollOffsetX: 0,
      scrollOffsetY: 0,
      timestamp: null,
    },
    generation: 1,
  };
}

interface FakeCanvas extends PaintableCanvas {
  draws: number;
}

function fakeCanvas(hasContext = true): FakeCanvas {
  const canvas: FakeCanvas = {
    width: 0,
    height: 0,
    draws: 0,
    getContext: () =>
      hasContext
        ? {
            drawImage: () => {
              canvas.draws += 1;
            },
          }
        : null,
  };
  return canvas;
}

describe("sniffFrameMime", () => {
  it("recognizes JPEG, PNG and WebP signatures", () => {
    expect(sniffFrameMime(`${JPEG_PAYLOAD}AAAA`)).toBe("image/jpeg");
    expect(sniffFrameMime(`${PNG_PAYLOAD}AAAA`)).toBe("image/png");
    expect(sniffFrameMime(`${WEBP_PAYLOAD}AAAA`)).toBe("image/webp");
  });

  it("returns null for an unknown or empty payload - never a default format", () => {
    expect(sniffFrameMime("R0lGODlh")).toBeNull(); // GIF is not a supported frame
    expect(sniffFrameMime("")).toBeNull();
    expect(sniffFrameMime("not-base64!!")).toBeNull();
  });

  it("ignores leading whitespace", () => {
    expect(sniffFrameMime(`  ${JPEG_PAYLOAD}`)).toBe("image/jpeg");
  });
});

describe("base64ToBytes", () => {
  it("round-trips bytes", () => {
    const bytes = base64ToBytes(btoa("hello"));
    expect(bytes).not.toBeNull();
    expect(Array.from(bytes!)).toEqual([104, 101, 108, 108, 111]);
  });

  it("returns null for invalid base64 instead of throwing", () => {
    expect(base64ToBytes("!!!!")).toBeNull();
  });
});

describe("paintFrameToCanvas", () => {
  it("decodes with the sniffed MIME, sizes the canvas and draws", async () => {
    const canvas = fakeCanvas();
    const painted = await paintFrameToCanvas(canvas, frame(JPEG_PAYLOAD), {
      decode: async (bytes, mime) => {
        expect(mime).toBe("image/jpeg");
        expect(bytes.length).toBeGreaterThan(0);
        return { width: 320, height: 200, close: () => {} } as ImageBitmap;
      },
    });
    expect(painted).toBe(true);
    expect(canvas.width).toBe(320);
    expect(canvas.height).toBe(200);
    expect(canvas.draws).toBe(1);
  });

  it("uses the sniffed format for a PNG frame rather than assuming JPEG", async () => {
    const seen: FrameMime[] = [];
    const canvas = fakeCanvas();
    await paintFrameToCanvas(canvas, frame(PNG_PAYLOAD), {
      decode: async (_bytes, mime) => {
        seen.push(mime);
        return { width: 10, height: 10, close: () => {} } as ImageBitmap;
      },
    });
    expect(seen).toEqual(["image/png"]);
    expect(canvas.draws).toBe(1);
  });

  it("resolves false without decoding when the format is unknown", async () => {
    let decoded = false;
    const painted = await paintFrameToCanvas(fakeCanvas(), frame("R0lGODlh"), {
      decode: async () => {
        decoded = true;
        return null;
      },
    });
    expect(painted).toBe(false);
    expect(decoded).toBe(false);
  });

  it("resolves false when the decoder fails or returns nothing", async () => {
    const canvas = fakeCanvas();
    expect(
      await paintFrameToCanvas(canvas, frame(`${JPEG_PAYLOAD}AAAA`), {
        decode: async () => {
          throw new Error("codec unavailable");
        },
      }),
    ).toBe(false);
    expect(
      await paintFrameToCanvas(canvas, frame(`${JPEG_PAYLOAD}AAAA`), { decode: async () => null }),
    ).toBe(false);
  });

  it("resolves false when the canvas has no 2d context", async () => {
    expect(
      await paintFrameToCanvas(fakeCanvas(false), frame(`${JPEG_PAYLOAD}AAAA`), {
        decode: async () => ({ width: 1, height: 1, close: () => {} }) as ImageBitmap,
      }),
    ).toBe(false);
  });
});
