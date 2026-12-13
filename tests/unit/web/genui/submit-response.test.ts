/** submitResponse serialization: predictable, readable, never raw dumps. */
import { describe, expect, it } from "bun:test";
import { serializeResponse } from "@web/features/genui/submitResponse.ts";

describe("serializeResponse", () => {
  it("formats labels and values, including booleans and lists", () => {
    expect(
      serializeResponse({
        title: "My answer",
        fields: {
          Name: " Grace ",
          Agree: true,
          Decline: false,
          Colors: ["red", "", "blue"],
          Count: 3,
        },
      }),
    ).toBe(
      [
        "My answer",
        "- Name: Grace",
        "- Agree: Yes",
        "- Decline: No",
        "- Colors: red, blue",
        "- Count: 3",
      ].join("\n"),
    );
  });

  it("trims empty fields and returns null when nothing is left", () => {
    expect(serializeResponse({ fields: { A: "", B: null, C: [], D: "   " } })).toBeNull();
    expect(serializeResponse(undefined)).toBeNull();
    expect(serializeResponse({ fields: { A: "x", B: "" } })).toBe("- A: x");
  });

  it("serializes object values as JSON rather than [object Object]", () => {
    expect(serializeResponse({ fields: { Meta: { a: 1 } } })).toBe('- Meta: {"a":1}');
  });

  it("rejects a non-object fields payload", () => {
    expect(serializeResponse({ fields: "nope" })).toBeNull();
    expect(serializeResponse({ fields: ["a"] })).toBeNull();
  });
});
