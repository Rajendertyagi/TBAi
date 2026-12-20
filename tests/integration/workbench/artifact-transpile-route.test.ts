/**
 * `POST /api/workbench/artifacts/transpile`: the HTTP boundary over the
 * artifact transpiler service.
 *
 * Proven here:
 * - the body is strict Zod (`code` required and bounded, optional fence
 *   language, no extra keys);
 * - a successful answer carries the compiled module plus exact export/import
 *   metadata (the frontend's auto-mount and error copy read it);
 * - failures are STRUCTURED compile errors, never a generic 500:
 *   `unsupported-import` (with the offending specifier), `size` (413) and
 *   `syntax`;
 * - the endpoint is REQUEST-SCOPED: it compiles one complete source and never
 *   interprets a streaming fence - a partial fence is just invalid source, and
 *   the next complete request is unaffected;
 * - cancellation is caller-scoped: an aborted request answers 409
 *   `transpile_superseded` while an overlapping unrelated request succeeds;
 * - it keeps the global CORS policy: the sandbox's opaque origin is refused,
 *   the packaged app origin is echoed (unlike the preview-libs GET exception).
 */
import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS } from "@/lib/validation.ts";
import composedApp from "@/routes/index.ts";
import workbenchApp, { createWorkbenchApp } from "@/routes/workbench.ts";
import { createArtifactTranspiler } from "@/services/workbench/artifactTranspile.ts";

const app = new Hono();
app.route("/api/workbench", workbenchApp);

const TRANSPILE_PATH = "/api/workbench/artifacts/transpile";

async function post(body: unknown) {
  const response = await app.request(TRANSPILE_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { response, text, json: () => JSON.parse(text) as Record<string, unknown> };
}

describe("POST /api/workbench/artifacts/transpile", () => {
  it("rejects a missing, empty, mistyped or extra-key body with 400", async () => {
    for (const body of [
      {},
      { code: "" },
      { code: 1 },
      { code: "export const App = () => null;", language: "ts" },
      { code: "export const App = () => null;", extra: true },
    ]) {
      const { response, json } = await post(body);
      expect(response.status).toBe(400);
      expect(json().error).toBe("Invalid request");
    }
  });

  it("compiles TSX and returns the module with exact metadata", async () => {
    const code = [
      'import { clsx } from "clsx";',
      "export function App() { return <div className={clsx('a')}>hi</div>; }",
    ].join("\n");
    const { response, json } = await post({ code });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type") ?? "").toContain("application/json");
    const body = json();
    expect(String(body.code)).toContain('from "react/jsx-runtime"');
    expect(body.exports).toEqual(["App"]);
    expect(body.imports).toEqual([{ kind: "import-statement", path: "clsx" }]);
  });

  it("returns a structured unsupported-import error for a non-import-map specifier", async () => {
    const { response, json } = await post({
      code: 'import "./theme.css";\nexport const App = () => <div/>;',
    });
    expect(response.status).toBe(400);
    const body = json();
    expect(body.kind).toBe("unsupported-import");
    expect(body.specifier).toBe("./theme.css");
    expect(body.code).toBeUndefined();
  });

  it("returns a structured size error with 413 over the cap", async () => {
    const { response, json } = await post({
      code: "x".repeat(ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS + 1),
    });
    expect(response.status).toBe(413);
    expect(json().kind).toBe("size");
  });

  it("returns a structured syntax error with a position", async () => {
    const { response, json } = await post({
      code: "export const App = () => <div>{</div>;",
    });
    expect(response.status).toBe(400);
    const body = json();
    expect(body.kind).toBe("syntax");
    expect(typeof body.message).toBe("string");
    expect(body.line).toBe(1);
    expect(typeof body.column).toBe("number");
  });

  it("is request-scoped: a partial streaming fence is never compiled as a fence", async () => {
    // The frontend only asks once a fence has finished; this text is not a
    // fence protocol, so the endpoint treats it as (invalid) source.
    const partial = await post({ code: "```tsx\nconst x = <div>" });
    expect(partial.response.status).toBe(400);
    expect(partial.json().kind).toBe("syntax");
    expect(partial.response.headers.get("content-type") ?? "").not.toContain("text/event-stream");

    const complete = await post({ code: "export const App = () => <div/>;" });
    expect(complete.response.status).toBe(200);
    expect(complete.json().exports).toEqual(["App"]);
  });

  it("answers identical bodies identically (content-hash cache)", async () => {
    const code = "export const App = () => <span>cached</span>;";
    const first = await post({ code });
    const second = await post({ code });
    expect(first.response.status).toBe(200);
    expect(second.text).toBe(first.text);
  });
});

describe("POST /api/workbench/artifacts/transpile - caller cancellation", () => {
  /** Poll until `predicate` holds; the route's body read is async. */
  async function waitFor(predicate: () => boolean, budgetMs = 5_000): Promise<void> {
    const deadline = Date.now() + budgetMs;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error("condition not met in time");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  it("answers 409 for an aborted request while an overlapping one succeeds", async () => {
    // The real service with a held compiler: the two requests really overlap,
    // and the older one is aborted by its own caller (the browser's signal),
    // never by the newer request.
    const releases: Array<() => void> = [];
    const transpiler = createArtifactTranspiler({
      compile: () => new Promise<string>((resolve) => releases.push(() => resolve("// compiled"))),
    });
    const app = new Hono();
    app.route("/api/workbench", createWorkbenchApp({ artifactTranspiler: transpiler }));

    const post = (body: unknown, signal?: AbortSignal) =>
      app.request(TRANSPILE_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      });

    const controller = new AbortController();
    const older = post({ code: "const older = 1;" }, controller.signal);
    const newer = post({ code: "const newer = 1;" });
    await waitFor(() => releases.length === 2);

    controller.abort();
    releases[0]?.();
    releases[1]?.();

    const [olderResponse, newerResponse] = await Promise.all([older, newer]);
    expect(olderResponse.status).toBe(409);
    expect((await olderResponse.json()) as Record<string, unknown>).toEqual({
      error: "transpile_superseded",
    });
    expect(newerResponse.status).toBe(200);
    expect(((await newerResponse.json()) as Record<string, unknown>).code).toBe("// compiled");
  });
});

describe("transpile keeps the global CORS policy", () => {
  it("refuses the sandbox's opaque origin", async () => {
    const response = await composedApp.request(`http://localhost${TRANSPILE_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "null" },
      body: JSON.stringify({ code: "export const App = () => <div/>;" }),
    });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("echoes the packaged app origin", async () => {
    const response = await composedApp.request(`http://localhost${TRANSPILE_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://app.localhost" },
      body: JSON.stringify({ code: "export const App = () => <div/>;" }),
    });
    expect(response.headers.get("access-control-allow-origin")).toBe("http://app.localhost");
  });
});
