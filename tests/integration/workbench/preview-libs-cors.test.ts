/**
 * The P4b CORS exception, proven on the REAL composed app.
 *
 * A sandboxed `srcDoc` iframe has an opaque origin, so its module fetches carry
 * `Origin: null` - which the global policy refuses. `/api/workbench/preview-libs/*`
 * must answer `Access-Control-Allow-Origin: *` for GET/OPTIONS anyway, while
 * every other `/api/*` route keeps `isAllowedCorsOrigin`.
 *
 * The assertion is on the header the browser actually reads, not on the status:
 * a 200 (or a typed 503 when the build is absent) with no ACAO would still be
 * unreadable to the sandbox, which is the failure this guards.
 */
import { describe, expect, it } from "bun:test";
import app from "@/routes/index.ts";

const PREVIEW_PATH = "/api/workbench/preview-libs/manifest.json";
const PACKAGED_ORIGIN = "http://app.localhost";

interface RequestOptions {
  readonly method?: string;
  readonly origin?: string;
  readonly requestMethod?: string;
}

async function request(path: string, options: RequestOptions = {}): Promise<Response> {
  return app.request(`http://localhost${path}`, {
    method: options.method ?? "GET",
    headers: {
      ...(options.origin === undefined ? {} : { Origin: options.origin }),
      ...(options.requestMethod === undefined
        ? {}
        : { "Access-Control-Request-Method": options.requestMethod }),
    },
  });
}

describe("preview-libs CORS exception", () => {
  it("lets the sandbox's opaque origin read a GET", async () => {
    const response = await request(PREVIEW_PATH, { origin: "null" });
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  });

  it("answers the sandbox's preflight", async () => {
    const response = await request(PREVIEW_PATH, {
      method: "OPTIONS",
      origin: "null",
      requestMethod: "GET",
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(response.headers.get("access-control-allow-methods") ?? "").toContain("GET");
  });

  it("is independent of the global origin allowlist", async () => {
    // A hostile origin is still readable by the sandbox path: the exception is
    // about WHAT this route is (read-only static modules), not about who asks.
    const hostile = await request(PREVIEW_PATH, { origin: "https://evil.example" });
    expect(hostile.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("does not apply the exception to POST", async () => {
    const response = await request(PREVIEW_PATH, { method: "POST", origin: "null" });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("every other /api route keeps the origin allowlist", () => {
  const otherRoutes: Array<{ method?: string; path: string; label: string }> = [
    { path: "/api/health", label: "a plain GET route" },
    { path: "/api/workbench/scope?conversationId=nope", label: "the workbench scope route" },
    // The live transpile route is an ordinary /api/* POST: the sandbox's
    // opaque origin is refused here even though preview-libs allows it.
    { method: "POST", path: "/api/workbench/artifacts/transpile", label: "the transpile route" },
  ];

  for (const route of otherRoutes) {
    it(`refuses Origin: null on ${route.label}`, async () => {
      const response = await request(route.path, { method: route.method, origin: "null" });
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    });
  }

  it("refuses Origin: null on a preflight outside preview-libs", async () => {
    const response = await request("/api/health", {
      method: "OPTIONS",
      origin: "null",
      requestMethod: "GET",
    });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("still echoes an allowed origin", async () => {
    const response = await request("/api/health", { origin: PACKAGED_ORIGIN });
    expect(response.headers.get("access-control-allow-origin")).toBe(PACKAGED_ORIGIN);
  });
});
