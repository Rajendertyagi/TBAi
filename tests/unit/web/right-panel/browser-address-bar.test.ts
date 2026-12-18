/**
 * Smart address bar: typed text is normalized to strict http(s) (bare hosts
 * get a scheme, host:port is not mistaken for a scheme, an uppercase scheme
 * works, other schemes are refused), the display split highlights the host and
 * dims the path, and a blank tab has no address at all (never `about:blank`).
 */
import { describe, expect, it } from "bun:test";
import {
  displayAddress,
  isLocalDevUrl,
  isSamePage,
  moveSuggestionIndex,
  normalizeAddressInput,
  splitAddress,
} from "@web/features/right-panel/browser/addressBar";

describe("normalizeAddressInput", () => {
  it("prepends http:// to a bare host", () => {
    expect(normalizeAddressInput("example.com")).toBe("http://example.com/");
    expect(normalizeAddressInput("  example.com/path  ")).toBe("http://example.com/path");
  });

  it("treats localhost:5173 as host:port, not as a scheme", () => {
    expect(normalizeAddressInput("localhost:5173")).toBe("http://localhost:5173/");
    expect(normalizeAddressInput("127.0.0.1:3000/app")).toBe("http://127.0.0.1:3000/app");
  });

  it("accepts an uppercase scheme and normalizes it", () => {
    expect(normalizeAddressInput("HTTPS://Example.com/Path")).toBe("https://example.com/Path");
    expect(normalizeAddressInput("HTTP://example.com")).toBe("http://example.com/");
  });

  it("keeps an explicit http(s) URL", () => {
    expect(normalizeAddressInput("https://a.example/x?q=1#f")).toBe("https://a.example/x?q=1#f");
  });

  it("refuses non-http(s) schemes and unparseable input", () => {
    expect(normalizeAddressInput("file:///etc/passwd")).toBeNull();
    expect(normalizeAddressInput("javascript:alert(1)")).toBeNull();
    expect(normalizeAddressInput("mailto:a@b.example")).toBeNull();
    expect(normalizeAddressInput("about:blank")).toBeNull();
    expect(normalizeAddressInput("data:text/html,hi")).toBeNull();
    expect(normalizeAddressInput("http://bad:port:extra")).toBeNull();
    expect(normalizeAddressInput("")).toBeNull();
    expect(normalizeAddressInput("   ")).toBeNull();
  });
});

describe("splitAddress", () => {
  it("splits host (highlighted) from path/query/hash (dimmed)", () => {
    expect(splitAddress("https://a.example:8443/app/index.html?x=1#top")).toEqual({
      host: "a.example:8443",
      path: "/app/index.html?x=1#top",
    });
  });

  it("drops the site-root slash and rejects non-http(s)", () => {
    expect(splitAddress("https://a.example/")).toEqual({ host: "a.example", path: "" });
    expect(splitAddress("file:///etc/passwd")).toBeNull();
    expect(splitAddress("")).toBeNull();
  });
});

describe("displayAddress", () => {
  it("is empty for a blank tab and never shows about:blank", () => {
    expect(displayAddress(null)).toBe("");
    expect(displayAddress("")).toBe("");
    expect(displayAddress("about:blank")).toBe("");
  });

  it("shows a normalized page URL", () => {
    expect(displayAddress("https://a.example/x")).toBe("https://a.example/x");
  });
});

describe("isLocalDevUrl", () => {
  it("accepts loopback hosts and *.localhost", () => {
    expect(isLocalDevUrl("http://localhost:5173/")).toBe(true);
    expect(isLocalDevUrl("http://127.0.0.1:3000/")).toBe(true);
    expect(isLocalDevUrl("http://[::1]:8080/")).toBe(true);
    expect(isLocalDevUrl("http://app.localhost/")).toBe(true);
  });

  it("rejects a public host and a non-http(s) URL", () => {
    expect(isLocalDevUrl("https://example.com/")).toBe(false);
    expect(isLocalDevUrl("file:///c:/tmp/")).toBe(false);
    expect(isLocalDevUrl("")).toBe(false);
  });
});

describe("moveSuggestionIndex", () => {
  it("enters from either end and wraps around", () => {
    expect(moveSuggestionIndex(-1, 3, 1)).toBe(0);
    expect(moveSuggestionIndex(-1, 3, -1)).toBe(2);
    expect(moveSuggestionIndex(2, 3, 1)).toBe(0);
    expect(moveSuggestionIndex(0, 3, -1)).toBe(2);
    expect(moveSuggestionIndex(-1, 0, 1)).toBe(-1);
  });
});

describe("isSamePage", () => {
  it("compares normalized URLs and never matches a blank", () => {
    expect(isSamePage("http://Example.com", "http://example.com/")).toBe(true);
    expect(isSamePage("https://a.example/x", "https://a.example/y")).toBe(false);
    expect(isSamePage("", "")).toBe(false);
    expect(isSamePage(null, "https://a.example/")).toBe(false);
  });
});
