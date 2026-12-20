/**
 * The React preview runtime, parent side (P4b-2): manifest cache and the
 * transpile exchange.
 *
 * Pure-ish unit tests: `fetch` is stubbed, so this proves the request shapes,
 * the one-fetch cache, the structured-error mapping and the abort contract -
 * not the backend (its own suite covers compilation).
 */
import { afterEach, describe, expect, it } from "bun:test";
import {
  ARTIFACT_TRANSPILE_PATH,
  PREVIEW_LIBS_MANIFEST_PATH,
  describeArtifactCompileError,
  loadPreviewLibsManifest,
  parseArtifactCompileError,
  parsePreviewLibsManifest,
  parseTranspiledModule,
  resetPreviewLibsManifestForTests,
  transpileArtifact,
  type PreviewLibsManifest,
} from "@web/features/right-panel/artifact/previewRuntime";

const MANIFEST: PreviewLibsManifest = {
  version: 1,
  modules: { react: "react-abc.js" },
  globals: { "@tailwindcss/browser": "tailwindcss-browser-jkl.js" },
  files: ["react-abc.js", "tailwindcss-browser-jkl.js"],
};

/** One captured fetch call. */
interface Call {
  url: string;
  init: RequestInit | undefined;
}

let calls: Call[] = [];
const restores: Array<() => void> = [];

/** Route fetch through `handler` for the duration of one test. */
function stubFetch(handler: (call: Call) => Response | Promise<Response>): void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  restores.push(() => {
    globalThis.fetch = original;
  });
}

afterEach(() => {
  resetPreviewLibsManifestForTests();
  calls = [];
  while (restores.length > 0) restores.pop()!();
});

describe("loadPreviewLibsManifest", () => {
  it("fetches the manifest once, sharing the request between callers", async () => {
    stubFetch(() => new Response(JSON.stringify(MANIFEST), { status: 200 }));

    const [first, second] = await Promise.all([
      loadPreviewLibsManifest(),
      loadPreviewLibsManifest(),
    ]);
    const third = await loadPreviewLibsManifest();

    expect(first).toEqual(MANIFEST);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(calls.map((call) => call.url)).toEqual([PREVIEW_LIBS_MANIFEST_PATH]);
  });

  it("does not cache a failure: the next caller retries", async () => {
    let answer = new Response("unavailable", { status: 503 });
    stubFetch(() => answer);

    expect(await loadPreviewLibsManifest()).toBeNull();
    answer = new Response(JSON.stringify(MANIFEST), { status: 200 });
    expect(await loadPreviewLibsManifest()).toEqual(MANIFEST);
    expect(calls).toHaveLength(2);
  });

  it("treats a malformed manifest or a network failure as unavailable", async () => {
    stubFetch(() => new Response(JSON.stringify({ version: 2 }), { status: 200 }));
    expect(await loadPreviewLibsManifest()).toBeNull();

    stubFetch(() => {
      throw new Error("network down");
    });
    expect(await loadPreviewLibsManifest()).toBeNull();
  });
});

describe("parsePreviewLibsManifest", () => {
  it("accepts the documented shape and defaults missing globals", () => {
    expect(
      parsePreviewLibsManifest({ version: 1, modules: { react: "r.js" }, files: ["r.js"] }),
    ).toEqual({ version: 1, modules: { react: "r.js" }, globals: {}, files: ["r.js"] });
  });

  it("rejects a wrong version or a widened shape", () => {
    for (const bad of [
      null,
      { version: 2, modules: {}, files: [] },
      { version: 1, modules: { react: 1 }, files: [] },
      { version: 1, modules: {}, globals: { x: 1 }, files: [] },
      { version: 1, modules: {}, files: "react.js" },
      { version: 1, modules: {}, files: [1] },
    ]) {
      expect(parsePreviewLibsManifest(bad)).toBeNull();
    }
  });
});

describe("transpileArtifact", () => {
  const controller = new AbortController();

  it("posts the source and language and returns the module", async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ code: "export default 1;", exports: ["default"] }), {
          status: 200,
        }),
    );

    const outcome = await transpileArtifact({
      code: "const App = () => <p>x</p>;",
      language: "tsx",
      signal: controller.signal,
    });

    expect(outcome).toEqual({
      status: "ok",
      module: { code: "export default 1;", exports: ["default"] },
    });
    expect(calls[0]!.url).toBe(ARTIFACT_TRANSPILE_PATH);
    expect(calls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      code: "const App = () => <p>x</p>;",
      language: "tsx",
    });
    // The caller's signal is forwarded to fetch (cancellable request).
    expect(calls[0]!.init?.signal).toBe(controller.signal);
  });

  it("returns the backend's structured compile error", async () => {
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            kind: "unsupported-import",
            message: '"lodash" is not available',
            specifier: "lodash",
          }),
          { status: 400 },
        ),
    );
    const outcome = await transpileArtifact({
      code: "import _ from 'lodash';",
      language: "tsx",
      signal: controller.signal,
    });
    expect(outcome).toEqual({
      status: "error",
      error: {
        kind: "unsupported-import",
        message: '"lodash" is not available',
        specifier: "lodash",
      },
    });
  });

  it("maps a superseded answer (409) to aborted", async () => {
    stubFetch(
      () => new Response(JSON.stringify({ error: "transpile_superseded" }), { status: 409 }),
    );
    expect(
      await transpileArtifact({ code: "x", language: "tsx", signal: controller.signal }),
    ).toEqual({ status: "aborted" });
  });

  it("names a network failure and an unreadable answer", async () => {
    stubFetch(() => {
      throw new Error("down");
    });
    const network = await transpileArtifact({
      code: "x",
      language: "tsx",
      signal: controller.signal,
    });
    expect(network.status).toBe("error");
    if (network.status === "error") expect(network.error.kind).toBe("network");

    stubFetch(() => new Response(JSON.stringify({ nonsense: true }), { status: 200 }));
    const invalid = await transpileArtifact({
      code: "x",
      language: "tsx",
      signal: controller.signal,
    });
    expect(invalid.status).toBe("error");
    if (invalid.status === "error") expect(invalid.error.kind).toBe("network");
  });

  it("reports aborted (never an error) when the signal fired", async () => {
    const aborted = new AbortController();
    aborted.abort();
    stubFetch(() => {
      throw new DOMException("Aborted", "AbortError");
    });
    expect(await transpileArtifact({ code: "x", language: "tsx", signal: aborted.signal })).toEqual(
      { status: "aborted" },
    );
  });
});

describe("parsing helpers", () => {
  it("keeps only a well-formed transpiled module", () => {
    expect(parseTranspiledModule({ code: "x", exports: ["default", 2] })).toEqual({
      code: "x",
      exports: ["default"],
    });
    expect(parseTranspiledModule({ code: "" })).toBeNull();
    expect(parseTranspiledModule({ exports: [] })).toBeNull();
    expect(parseTranspiledModule(null)).toBeNull();
  });

  it("keeps only the backend's structured compile error kinds", () => {
    expect(parseArtifactCompileError({ kind: "syntax", message: "m", line: 2 })).toEqual({
      kind: "syntax",
      message: "m",
      line: 2,
    });
    for (const bad of [
      { kind: "boom", message: "m" },
      { kind: "syntax" },
      { kind: "syntax", message: 1 },
      null,
    ]) {
      expect(parseArtifactCompileError(bad)).toBeNull();
    }
  });

  it("describes an error as the drawer and Fix with AI quote it", () => {
    expect(
      describeArtifactCompileError({
        kind: "syntax",
        message: "Unexpected token",
        line: 3,
        column: 7,
      }),
    ).toBe("syntax: Unexpected token (line 3, column 7)");
    expect(
      describeArtifactCompileError({
        kind: "unsupported-import",
        message: "not available",
        specifier: "lodash",
      }),
    ).toBe("unsupported-import: not available [lodash]");
  });
});
