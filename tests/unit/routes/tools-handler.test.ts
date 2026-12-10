import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import { toolHandler } from "@/routes/tools";

const json = { "Content-Type": "application/json" };

function appWith(fn: () => unknown | Promise<unknown>): Hono {
  const app = new Hono();
  app.post("/t", toolHandler(z.object({}), fn));
  return app;
}

async function post(app: Hono): Promise<Response> {
  return app.request("/t", {
    method: "POST",
    headers: json,
    body: JSON.stringify({}),
  });
}

describe("toolHandler undefined output (Hono 5)", () => {
  it("returns 200 JSON null when the tool returns undefined", async () => {
    const res = await post(appWith(async () => undefined));
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });

  it("passes falsy-but-valid outputs through unchanged", async () => {
    for (const value of [0, false, ""] as const) {
      const res = await post(appWith(async () => value));
      expect(res.status).toBe(200);
      expect(await res.json()).toBe(value);
    }
  });
});
