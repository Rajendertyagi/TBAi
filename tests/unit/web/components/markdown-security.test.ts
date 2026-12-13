import { describe, expect, it } from "bun:test";
import { buildRehypePlugins, MarkdownOriginRequiredError } from "@web/config/markdown";

/**
 * The pure rehype-chain builder (the allowlist seam).
 *
 * `rehype-harden` requires `defaultOrigin` only when specific image prefixes
 * are configured, and `markdown-text.tsx` is imported by DOM-less unit tests -
 * so the empty-allowlist case must not need an origin at all.
 */
type HardenOptions = Record<string, unknown>;

function hardenOptions(plugins: ReturnType<typeof buildRehypePlugins>): HardenOptions {
  const tuple = plugins[3] as unknown as [unknown, HardenOptions];
  return tuple[1];
}

describe("buildRehypePlugins", () => {
  it("denies every remote image by default, without needing an origin", () => {
    const plugins = buildRehypePlugins([], null);
    const options = hardenOptions(plugins);
    expect(options.allowedImagePrefixes).toEqual([]);
    // No origin key at all: this is what keeps DOM-less imports working.
    expect("defaultOrigin" in options).toBe(false);
    expect(options.allowDataImages).toBe(false);
    expect(options.allowedProtocols).toEqual(["https", "mailto"]);
    // The D6 link posture is unchanged (our `a` owns routing).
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
});
