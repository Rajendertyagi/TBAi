/**
 * URL/origin policy and deterministic fence identity (pure).
 */
import { describe, expect, it } from "bun:test";
import { resolveFenceIdentity } from "@web/features/genui/identity.ts";
import { isAllowedGenUiUrl } from "@web/features/genui/urlPolicy.ts";

describe("GenUI URL policy", () => {
  it("allows only https and mailto links", () => {
    expect(isAllowedGenUiUrl("https://example.com/page", "link")).toBe(true);
    expect(isAllowedGenUiUrl("mailto:a@b.com", "link")).toBe(true);
    expect(isAllowedGenUiUrl("http://example.com", "link")).toBe(false);
    expect(isAllowedGenUiUrl("/relative", "link")).toBe(false);
    expect(isAllowedGenUiUrl("javascript:alert(1)", "link")).toBe(false);
    expect(isAllowedGenUiUrl("#fragment", "link")).toBe(false);
  });

  it("denies every remote image by default", () => {
    expect(isAllowedGenUiUrl("https://cdn.example/x.png", "image")).toBe(false);
    expect(isAllowedGenUiUrl("/local.png", "image")).toBe(false);
    expect(isAllowedGenUiUrl("data:image/png;base64,AAAA", "image")).toBe(false);
    expect(isAllowedGenUiUrl("blob:https://example.com/id", "image")).toBe(false);
    expect(isAllowedGenUiUrl("http://cdn.example/x.png", "image")).toBe(false);
  });

  it("allows an https image only from an allowlisted host", () => {
    const hosts = ["cdn.example"];
    expect(isAllowedGenUiUrl("https://cdn.example/x.png", "image", hosts)).toBe(true);
    expect(isAllowedGenUiUrl("https://other.example/x.png", "image", hosts)).toBe(false);
    // A look-alike host is not the allowlisted one.
    expect(isAllowedGenUiUrl("https://cdn.example.evil/x.png", "image", hosts)).toBe(false);
  });
});

describe("fence identity", () => {
  it("uses the part key and the fence start index", () => {
    expect(resolveFenceIdentity("p1", "before ```spec\n{}``` after", "```spec\n{}```")).toBe(
      "fence:p1:7",
    );
  });

  it("namespaces the same offset in different text parts", () => {
    const text = "```spec\n{}```";
    // Two text parts in ONE message both start a fence at 0.
    expect(resolveFenceIdentity("part:0", text, text)).toBe("fence:part:0:0");
    expect(resolveFenceIdentity("part:1", text, text)).toBe("fence:part:1:0");
    expect(resolveFenceIdentity("part:0", text, text)).not.toBe(
      resolveFenceIdentity("part:1", text, text),
    );
  });

  it("refuses to identify identical fences", () => {
    const code = "```spec\n{}```";
    expect(resolveFenceIdentity("p1", `${code} and ${code}`, code)).toBeNull();
  });

  it("returns null when the fence is not in the text", () => {
    expect(resolveFenceIdentity("p1", "nothing here", "```spec\n{}```")).toBeNull();
  });

  it("tolerates the rendered fence's trailing newline", () => {
    expect(resolveFenceIdentity("p1", "before ```spec\n{}``` after", "```spec\n{}```\n")).toBe(
      "fence:p1:7",
    );
  });
});
