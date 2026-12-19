/**
 * JSON preview formatting (P4a-2): pretty-print valid JSON, leave invalid
 * JSON untouched (labeled by the renderer), and bound what is painted.
 */
import { describe, expect, it } from "bun:test";
import { formatArtifactJson } from "@web/features/right-panel/artifact/jsonPreview";
import {
  ARTIFACT_JSON_MAX_CHARS,
  ARTIFACT_JSON_MAX_LINES,
} from "@web/features/right-panel/artifact/limits";

describe("formatArtifactJson", () => {
  it("pretty-prints valid JSON with two-space indentation", () => {
    const formatted = formatArtifactJson('{"b":2,"a":[1,2]}');
    expect(formatted.valid).toBe(true);
    expect(formatted.bounded.truncated).toBe(false);
    expect(formatted.bounded.text).toBe('{\n  "b": 2,\n  "a": [\n    1,\n    2\n  ]\n}');
  });

  it("keeps invalid JSON verbatim and says it did not parse", () => {
    const raw = '{"a": 1,';
    const formatted = formatArtifactJson(raw);
    expect(formatted.valid).toBe(false);
    expect(formatted.bounded.text).toBe(raw);
  });

  it("bounds the painted text by lines and characters", () => {
    const rows = Array.from({ length: ARTIFACT_JSON_MAX_LINES + 10 }, (_, i) => i);
    const byLines = formatArtifactJson(JSON.stringify(rows));
    expect(byLines.valid).toBe(true);
    expect(byLines.bounded.truncated).toBe(true);
    expect(byLines.bounded.text.length).toBeLessThanOrEqual(ARTIFACT_JSON_MAX_CHARS);

    const oneHugeLine = JSON.stringify("x".repeat(ARTIFACT_JSON_MAX_CHARS * 2));
    const byChars = formatArtifactJson(oneHugeLine);
    expect(byChars.valid).toBe(true);
    expect(byChars.bounded.truncated).toBe(true);
    expect(byChars.bounded.text.length).toBeLessThanOrEqual(ARTIFACT_JSON_MAX_CHARS);
  });
});
