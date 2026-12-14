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

  it("allows ordinary https images and denies the unsafe schemes", () => {
    // Maintainer decision 2026-12-14: any absolute https image renders.
    expect(isAllowedGenUiUrl("https://cdn.example/x.png", "image")).toBe(true);
    expect(isAllowedGenUiUrl("https://other.example/deep/x.png", "image")).toBe(true);
    expect(isAllowedGenUiUrl("/local.png", "image")).toBe(false);
    expect(isAllowedGenUiUrl("data:image/png;base64,AAAA", "image")).toBe(false);
    expect(isAllowedGenUiUrl("blob:https://example.com/id", "image")).toBe(false);
    expect(isAllowedGenUiUrl("http://cdn.example/x.png", "image")).toBe(false);
  });

  it("never trusts credentials; port and IDN hosts are ordinary https", () => {
    expect(isAllowedGenUiUrl("https://user:pass@cdn.example/x.png", "image")).toBe(false);
    expect(isAllowedGenUiUrl("https://cdn.example:8443/x.png", "image")).toBe(true);
    expect(isAllowedGenUiUrl("https://münich.example/x.png", "image")).toBe(true);
  });
});
