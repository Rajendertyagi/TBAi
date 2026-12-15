/**
 * The `downloadFile` MIME enum unwrap: `enumValuesOf` derives the supported
 * MIME types from the real catalog schema, so the handler cannot drift from
 * the schema with a second literal list. This guard pins the derivation
 * against `GENUI_ACTION_PARAMS.downloadFile` itself: a future zod shape
 * change that the unwrap no longer understands must fail here instead of
 * silently falling back to no values (every MIME then warning).
 */
import { describe, expect, it } from "bun:test";
import { GENUI_ACTION_PARAMS } from "../../../../src/shared/genui/catalog";
import { enumValuesOf } from "@web/features/genui/GenUIFence.tsx";

describe("enumValuesOf", () => {
  it("unwraps the real downloadFile mimeType enum to exactly the three MIME strings", () => {
    const schema = GENUI_ACTION_PARAMS.downloadFile;
    if (schema === undefined) throw new Error("missing params schema: downloadFile");
    const shape = (schema as { readonly shape?: Record<string, unknown> }).shape;
    if (shape === undefined || !("mimeType" in shape)) {
      throw new Error("downloadFile params schema has no mimeType");
    }
    expect(enumValuesOf(shape.mimeType)).toEqual(["text/csv", "application/json", "text/plain"]);
  });
});
