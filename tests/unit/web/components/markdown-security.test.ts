import { describe, expect, it } from "bun:test";
import {
  buildRehypePlugins,
  MarkdownImageHostError,
  MarkdownOriginRequiredError,
} from "@web/config/markdown";

/**
 * The pure rehype-chain builder (the allowlist seam).
 *
 * `rehype-harden` requires `defaultOrigin` only when specific image prefixes
 * are configured, and `markdown-text.tsx` is imported by DOM-less unit tests -
 * so the empty-allowlist case must not need an origin at all.
 */
type HardenOptions = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The harden step's options, validated (never cast) out of the plugin list. */
function hardenOptions(plugins: ReturnType<typeof buildRehypePlugins>): HardenOptions {
  const entry = plugins[3];
  if (!Array.isArray(entry)) throw new Error("harden is not a plugin tuple");
  const options = entry[1];
  if (!isRecord(options)) throw new Error("harden options are missing");
  return options;
}

describe("buildRehypePlugins", () => {
  it("denies every remote image by default, without needing an origin", () => {
    const plugins = buildRehypePlugins([], null);
    const options = hardenOptions(plugins);
    expect(options.allowedImagePrefixes).toEqual([]);
    // No origin key at all: this is what keeps DOM-less imports working.
    expect("defaultOrigin" in options).toBe(false);
    expect(options.allowDataImages).toBe(false);
    expect(options.allowedProtocols).toEqual(["http", "https", "mailto"]);
    // The D6 link posture is unchanged (our `a` owns routing; http was added
    // so local dev-server links survive to that router).
    expect(options.allowedLinkPrefixes).toEqual(["*"]);
  });

  it("allows configured hosts with the origin they resolve against", () => {
    const options = hardenOptions(
      buildRehypePlugins(["cdn.example", "images.example"], "http://localhost:1420"),
    );
    expect(options.allowedImagePrefixes).toEqual(["https://cdn.example", "https://images.example"]);
    expect(options.defaultOrigin).toBe("http://localhost:1420");
    expect(options.allowDataImages).toBe(false);
  });

  it("keeps the native rehype steps in the chain", () => {
    const plugins = buildRehypePlugins([], null);
    expect(plugins).toHaveLength(4);
    expect(plugins[0]).toBeDefined();
    expect(plugins[1]).toBeDefined();
    expect(plugins[2]).toBeDefined();
    expect(Array.isArray(plugins[3])).toBe(true);
  });

  it("throws the named error when hosts are configured without an origin", () => {
    expect(() => buildRehypePlugins(["cdn.example"], null)).toThrow(MarkdownOriginRequiredError);
    try {
      buildRehypePlugins(["cdn.example"], null);
    } catch (error) {
      expect(error).toBeInstanceOf(MarkdownOriginRequiredError);
      expect((error as Error).name).toBe("MarkdownOriginRequiredError");
    }
  });

  it("trims hosts and drops empty entries", () => {
    const options = hardenOptions(buildRehypePlugins([" cdn.example ", "", "   "], "http://x"));
    expect(options.allowedImagePrefixes).toEqual(["https://cdn.example"]);
  });

  it("rejects an entry carrying a scheme or a path", () => {
    for (const bad of ["https://cdn.example", "cdn.example/path", "cdn.example\\x"]) {
      expect(() => buildRehypePlugins([bad], "http://x")).toThrow(MarkdownImageHostError);
    }
  });
});
