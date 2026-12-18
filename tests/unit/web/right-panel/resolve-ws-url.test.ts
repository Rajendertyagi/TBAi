/**
 * resolveWsUrl: the relay URL is always derived from the BACKEND origin.
 *
 * Web mode follows the page origin (same backend). Tauri mode must resolve the
 * verified backend base URL first, because the Tauri page origin
 * (`app.localhost`) is not where the relay listens. The Tauri cases drive the
 * real `ensureApiBaseUrl()` path with an already-verified base, so no
 * `@tauri-apps/*` module is imported.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { resolveWsUrl, setApiBaseUrl } from "@web/lib/platform";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

function installWindow(value: unknown): void {
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value });
}

beforeEach(() => {
  setApiBaseUrl("");
});

afterEach(() => {
  setApiBaseUrl("");
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

describe("resolveWsUrl in web mode", () => {
  it("derives ws from the page host and keeps the path and query", async () => {
    installWindow({ location: { protocol: "http:", host: "localhost:5173" } });
    expect(await resolveWsUrl("/api/browser/ws?scopeKey=project:a")).toBe(
      "ws://localhost:5173/api/browser/ws?scopeKey=project:a",
    );
  });

  it("derives wss for an https page", async () => {
    installWindow({ location: { protocol: "https:", host: "app.example" } });
    expect(await resolveWsUrl("/api/browser/ws")).toBe("wss://app.example/api/browser/ws");
  });

  it("adds the leading slash to a relative path", async () => {
    installWindow({ location: { protocol: "http:", host: "localhost:3000" } });
    expect(await resolveWsUrl("api/browser/ws")).toBe("ws://localhost:3000/api/browser/ws");
  });
});

describe("resolveWsUrl in Tauri mode", () => {
  it("converts the verified http backend base to ws", async () => {
    installWindow({
      __TAURI_INTERNALS__: {},
      location: { protocol: "http:", host: "app.localhost" },
    });
    setApiBaseUrl("http://127.0.0.1:3000");
    expect(await resolveWsUrl("/api/browser/ws?scopeKey=project:a")).toBe(
      "ws://127.0.0.1:3000/api/browser/ws?scopeKey=project:a",
    );
  });

  it("converts an https backend base to wss", async () => {
    installWindow({ __TAURI_INTERNALS__: {} });
    setApiBaseUrl("https://backend.example");
    expect(await resolveWsUrl("/api/browser/ws")).toBe("wss://backend.example/api/browser/ws");
  });

  it("never dials the Tauri page origin on first open", async () => {
    installWindow({
      __TAURI_INTERNALS__: {},
      location: { protocol: "http:", host: "app.localhost" },
    });
    setApiBaseUrl("http://127.0.0.1:4321");
    const url = await resolveWsUrl("/api/browser/ws");
    expect(url).toBe("ws://127.0.0.1:4321/api/browser/ws");
    expect(url).not.toContain("app.localhost");
  });
});
