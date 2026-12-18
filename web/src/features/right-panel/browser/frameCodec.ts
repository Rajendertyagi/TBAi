/**
 * Frame image decoding for the live Browser viewport.
 *
 * A `frame` message carries base64 image bytes and NO format field: the live
 * stream requests JPEG today, but an explicit screencast configuration can
 * change the format mid-stream. The format is therefore sniffed from the
 * decoded bytes' signature - never hardcoded - so a PNG or WebP frame still
 * decodes.
 *
 * Painting is the ack boundary: the relay client acks a frame only after
 * {@link paintFrameToCanvas} resolved, which is what keeps ack pacing honest.
 */
import type { FrameMessage } from "./relayProtocol";

/** MIME of a frame image, decided by its magic bytes. */
export type FrameMime = "image/jpeg" | "image/png" | "image/webp";

/**
 * Base64 prefixes of the supported signatures:
 * JPEG `FF D8 FF` -> `/9j/`, PNG `89 50 4E 47` -> `iVBOR`, WebP (RIFF) -> `UklGR`.
 */
const FRAME_SIGNATURES: readonly { prefix: string; mime: FrameMime }[] = [
  { prefix: "/9j/", mime: "image/jpeg" },
  { prefix: "iVBOR", mime: "image/png" },
  { prefix: "UklGR", mime: "image/webp" },
];

/**
 * Sniff the image format from a base64 payload's leading signature.
 *
 * @returns The matching MIME, or null for an empty/unknown payload.
 */
export function sniffFrameMime(data: string): FrameMime | null {
  const trimmed = data.trimStart();
  for (const signature of FRAME_SIGNATURES) {
    if (trimmed.startsWith(signature.prefix)) return signature.mime;
  }
  return null;
}

/** Decode base64 to bytes; null when the payload is not valid base64. */
export function base64ToBytes(data: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(data);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

/** Decodes image bytes into a bitmap; injectable so tests never need a real codec. */
export type FrameBitmapDecoder = (
  bytes: Uint8Array<ArrayBuffer>,
  mime: FrameMime,
) => Promise<ImageBitmap | null>;

/** Real decoder: a typed Blob handed to the platform's `createImageBitmap`. */
export const decodeFrameBitmap: FrameBitmapDecoder = async (bytes, mime) => {
  if (typeof createImageBitmap !== "function") return null;
  return await createImageBitmap(new Blob([bytes], { type: mime }));
};

/** The canvas surface painting needs - `HTMLCanvasElement` satisfies it. */
export interface PaintableCanvas {
  width: number;
  height: number;
  getContext(contextId: "2d"): FrameCanvasContext | null;
}

/** The one 2D context capability painting uses. */
export interface FrameCanvasContext {
  drawImage(image: ImageBitmap, dx: number, dy: number): void;
}

export interface PaintFrameDeps {
  /** Bitmap decoder override (tests). */
  decode?: FrameBitmapDecoder;
}

/**
 * Paint one frame onto the canvas.
 *
 * The canvas backing store is sized to the frame's own pixel dimensions; CSS
 * (`max-w-full max-h-full object-contain`) scales it proportionally, so
 * `getBoundingClientRect()` is exactly the drawn area the pointer maps from.
 * Any decode/paint failure resolves false - the caller still acks, because a
 * permanently un-acked frame would stall the whole ack-paced stream.
 *
 * @returns true when a bitmap was drawn.
 */
export async function paintFrameToCanvas(
  canvas: PaintableCanvas,
  frame: FrameMessage,
  deps: PaintFrameDeps = {},
): Promise<boolean> {
  const mime = sniffFrameMime(frame.data);
  if (!mime) return false;
  const bytes = base64ToBytes(frame.data);
  if (!bytes) return false;

  const decode = deps.decode ?? decodeFrameBitmap;
  let bitmap: ImageBitmap | null;
  try {
    bitmap = await decode(bytes, mime);
  } catch {
    return false;
  }
  if (!bitmap) return false;

  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) return false;
    context.drawImage(bitmap, 0, 0);
    return true;
  } finally {
    bitmap.close();
  }
}
