/** URL/origin policy for generated UI (Phase 1 registry wrappers). */
import { describe, expect, it } from "bun:test";
import { genUiLinkOpenTarget, isAllowedGenUiUrl } from "@web/features/genui/urlPolicy.ts";

describe("GenUI URL policy", () => {
  it("allows only https and mailto links", () => {
    expect(isAllowedGenUiUrl("https://example.com/page", "link")).toBe(true);
    expect(isAllowedGenUiUrl("mailto:a@b.com", "link")).toBe(true);
    expect(isAllowedGenUiUrl("http://example.com", "link")).toBe(false);
    expect(isAllowedGenUiUrl("/relative", "link")).toBe(false);
    expect(isAllowedGenUiUrl("javascript:alert(1)", "link")).toBe(false);
    expect(isAllowedGenUiUrl("#fragment", "link")).toBe(false);
  });

  it("normalizes the link once, for the guard AND the click handler", () => {
    const cases: Array<[string, string | null]> = [
      ["HTTPS://EXAMPLE.COM", "https://example.com/"],
      [" https://example.com ", "https://example.com/"],
      ["https:example.com", "https://example.com/"],
      ["MAILTO:a@b.c", "mailto:a@b.c"],
      ["//evil.com/x", null],
      ["http://example.com", null],
      ["https://user:pass@example.com/", null],
      ["javascript:alert(1)", null],
    ];
    for (const [raw, expected] of cases) {
      expect(genUiLinkOpenTarget(raw)).toBe(expected);
      // The guard is exactly the handler's answer.
      expect(isAllowedGenUiUrl(raw, "link")).toBe(expected !== null);
    }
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

  it("matches image hosts exactly: port, IDN and userinfo fail closed", () => {
    const hosts = ["cdn.example"];
    expect(isAllowedGenUiUrl("https://cdn.example:8443/x.png", "image", hosts)).toBe(false);
    expect(isAllowedGenUiUrl("https://user:pass@cdn.example/x.png", "image", hosts)).toBe(false);
    // URL punycodes the IDN host, so a unicode-configured entry never matches.
    expect(isAllowedGenUiUrl("https://münich.example/x.png", "image", ["münich.example"])).toBe(
      false,
    );
    // Configured hosts are normalized before comparison.
    expect(isAllowedGenUiUrl("https://cdn.example/x.png", "image", [" CDN.Example "])).toBe(true);
  });
});
