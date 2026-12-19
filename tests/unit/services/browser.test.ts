import { describe, it, expect } from "bun:test";
import { todoSchema, browserReadSchema, browserActionSchemaFull } from "@/lib/validation.ts";
import {
  BROWSER_MAX_OUTPUT_BYTES,
  browserResultFromCommand,
  buildBrowserActionCommand,
  buildBrowserReadCommand,
  normalizeBrowserUrl,
  runBrowserCommand,
} from "@/services/browser.ts";
import { BROWSER_REDACTED_VALUE, redactBrowserOutput } from "@/services/browser/redaction.ts";

describe("todo schema", () => {
  it("accepts a valid add", () => {
    expect(todoSchema.safeParse({ action: "add", text: "x" }).success).toBe(true);
  });
  it("rejects add without text", () => {
    expect(todoSchema.safeParse({ action: "add" }).success).toBe(false);
  });
  it("rejects toggle without id", () => {
    expect(todoSchema.safeParse({ action: "toggle" }).success).toBe(false);
  });
  it("accepts list with a filter", () => {
    expect(todoSchema.safeParse({ action: "list", filter: "active" }).success).toBe(true);
  });
  it("rejects an unknown action", () => {
    expect(todoSchema.safeParse({ action: "explode" }).success).toBe(false);
  });
});

describe("browser read schema", () => {
  it("requires a url for open", () => {
    expect(browserReadSchema.safeParse({ action: "open" }).success).toBe(false);
    expect(
      browserReadSchema.safeParse({ action: "open", url: "https://example.com" }).success,
    ).toBe(true);
  });
  it("requires a prompt for extract", () => {
    expect(browserReadSchema.safeParse({ action: "extract" }).success).toBe(false);
    expect(browserReadSchema.safeParse({ action: "extract", prompt: "summary" }).success).toBe(
      true,
    );
  });
  it("allows snapshot/get/screenshot with no extra args", () => {
    expect(browserReadSchema.safeParse({ action: "snapshot" }).success).toBe(true);
    expect(browserReadSchema.safeParse({ action: "get" }).success).toBe(true);
    expect(browserReadSchema.safeParse({ action: "screenshot" }).success).toBe(true);
  });
});

describe("browser action schema", () => {
  it("requires a ref for click", () => {
    expect(browserActionSchemaFull.safeParse({ action: "click" }).success).toBe(false);
    expect(browserActionSchemaFull.safeParse({ action: "click", ref: "e1" }).success).toBe(true);
  });
  it("requires ref and text for fill", () => {
    expect(browserActionSchemaFull.safeParse({ action: "fill", ref: "e1" }).success).toBe(false);
    expect(
      browserActionSchemaFull.safeParse({ action: "fill", ref: "e1", text: "hi" }).success,
    ).toBe(true);
  });
  it("requires a key for press", () => {
    expect(browserActionSchemaFull.safeParse({ action: "press", key: "Enter" }).success).toBe(true);
  });
  it("requires a prompt for act", () => {
    expect(browserActionSchemaFull.safeParse({ action: "act", prompt: "do it" }).success).toBe(
      true,
    );
  });
});

const agentBrowserInstalled = !!Bun.which("agent-browser");

describe("browser adapter binary handling", () => {
  // These assertions only hold when the binary is absent; skip them once
  // agent-browser is installed in the environment.
  it.skipIf(agentBrowserInstalled)("reports a missing binary for read operations", async () => {
    const r = await runBrowserCommand(buildBrowserReadCommand({ action: "snapshot" }));
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("agent-browser");
  });
  it.skipIf(agentBrowserInstalled)("reports a missing binary for action operations", async () => {
    const r = await runBrowserCommand(buildBrowserActionCommand({ action: "click", ref: "e1" }));
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("agent-browser");
  });
});

describe("normalizeBrowserUrl (open command only)", () => {
  it("prepends http:// to a bare host:port", () => {
    expect(normalizeBrowserUrl("localhost:3000")).toBe("http://localhost:3000");
  });
  it("prepends http:// to a bare IP:port", () => {
    expect(normalizeBrowserUrl("127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
  });
  it("prepends http:// to a bare domain", () => {
    expect(normalizeBrowserUrl("example.com")).toBe("http://example.com");
  });
  it("leaves an http:// URL unchanged", () => {
    expect(normalizeBrowserUrl("http://example.com")).toBe("http://example.com");
  });
  it("leaves an https:// URL unchanged", () => {
    expect(normalizeBrowserUrl("https://example.com")).toBe("https://example.com");
  });
  it("accepts an uppercase scheme, since schemes are case-insensitive", () => {
    expect(normalizeBrowserUrl("HTTPS://example.com")).not.toBeNull();
    expect(normalizeBrowserUrl("HTTP://example.com")).not.toBeNull();
  });
  it("trims surrounding whitespace", () => {
    expect(normalizeBrowserUrl("  http://example.com  ")).toBe("http://example.com");
  });

  // The security contract: only http(s) may reach the CLI. file: reads the
  // local disk, javascript:/data: execute in the page origin, chrome: reaches
  // the browser's own privileged pages.
  it("rejects file:, javascript:, chrome: and data:", () => {
    for (const bad of [
      "file:///C:/Windows/win.ini",
      "file:C:/Windows/win.ini",
      "javascript:alert(1)",
      "chrome://settings",
      "data:text/html,<script>alert(1)</script>",
      "mailto:someone@example.com",
      "ftp://example.com",
      "about:blank",
    ]) {
      expect(normalizeBrowserUrl(bad)).toBeNull();
    }
  });

  it("rejects an empty or unparseable target", () => {
    expect(normalizeBrowserUrl("")).toBeNull();
    expect(normalizeBrowserUrl("   ")).toBeNull();
    expect(normalizeBrowserUrl("http://")).toBeNull();
  });

  it("is enforced by the open command before the CLI is spawned", () => {
    for (const bad of ["file:///C:/secret.txt", "javascript:alert(1)", "chrome://settings"]) {
      expect(() => buildBrowserReadCommand({ action: "open", url: bad })).toThrow(/http\(s\)/);
    }
  });
});

describe("redactBrowserOutput", () => {
  it("masks authorization header values but keeps the scheme", () => {
    expect(redactBrowserOutput("Authorization: Bearer abc.def-123")).toBe(
      `Authorization: Bearer ${BROWSER_REDACTED_VALUE}`,
    );
    expect(redactBrowserOutput("authorization: Basic dXNlcjpwYXNz")).toBe(
      `authorization: Basic ${BROWSER_REDACTED_VALUE}`,
    );
    expect(redactBrowserOutput("Proxy-Authorization: Bearer proxy-secret")).toBe(
      `Proxy-Authorization: Bearer ${BROWSER_REDACTED_VALUE}`,
    );
  });

  it("masks a bare authorization value with no scheme", () => {
    expect(redactBrowserOutput("Authorization: sk-live-abc123")).toBe(
      `Authorization: ${BROWSER_REDACTED_VALUE}`,
    );
  });

  it("masks cookie and set-cookie values", () => {
    expect(redactBrowserOutput("Cookie: sid=abc; theme=dark")).toBe(
      `Cookie: ${BROWSER_REDACTED_VALUE}`,
    );
    expect(redactBrowserOutput("Set-Cookie: sid=abc; Path=/; HttpOnly")).toBe(
      `Set-Cookie: ${BROWSER_REDACTED_VALUE}`,
    );
  });

  it("masks sensitive query parameters and keeps the rest of the URL", () => {
    expect(redactBrowserOutput("https://example.test/cb?token=abc123&page=2")).toBe(
      `https://example.test/cb?token=${BROWSER_REDACTED_VALUE}&page=2`,
    );
    const url =
      "https://x.test/?access_token=a&refresh_token=b&id_token=c&api_key=d&api-key=e&password=f&secret=g&session=h";
    const out = redactBrowserOutput(url);
    for (const key of [
      "access_token",
      "refresh_token",
      "id_token",
      "api_key",
      "api-key",
      "password",
      "secret",
      "session",
    ]) {
      expect(out).toContain(`${key}=${BROWSER_REDACTED_VALUE}`);
    }
    expect(out).not.toMatch(/[=](?:a|b|c|d|e|f|g|h)(?:&|$)/);
  });

  it("masks a token in a URL fragment", () => {
    expect(redactBrowserOutput("https://x.test/#id_token=abc")).toBe(
      `https://x.test/#id_token=${BROWSER_REDACTED_VALUE}`,
    );
  });

  it("masks sensitive JSON fields, string and primitive", () => {
    expect(redactBrowserOutput('{"token":"abc","user":42}')).toBe(
      `{"token":"${BROWSER_REDACTED_VALUE}","user":42}`,
    );
    expect(redactBrowserOutput('{"api_key": 12345, "note": "keep"}')).toBe(
      `{"api_key": "${BROWSER_REDACTED_VALUE}", "note": "keep"}`,
    );
  });

  it("leaves ordinary page text and numbers untouched", () => {
    const text =
      "The quick brown fox has 42 tabs open; session notes mention tokens without values.";
    expect(redactBrowserOutput(text)).toBe(text);
    expect(redactBrowserOutput("Order #1234: 5 items, total 19.99")).toBe(
      "Order #1234: 5 items, total 19.99",
    );
  });

  it("is idempotent", () => {
    const sample = [
      "Authorization: Bearer abc.def-123",
      "Proxy-Authorization: Basic dXNlcjpwYXNz",
      "Cookie: sid=1; theme=dark",
      "Set-Cookie: sid=2; Path=/; HttpOnly",
      "GET https://x.test/cb?access_token=aaa&state=ok#id_token=bbb",
      '{"refresh_token":"ccc","api_key": 987,"note":"keep"}',
    ].join("\n");
    const once = redactBrowserOutput(sample);
    expect(redactBrowserOutput(once)).toBe(once);
    for (const secret of [
      "abc.def-123",
      "dXNlcjpwYXNz",
      "sid=1",
      "sid=2",
      "aaa",
      "bbb",
      "ccc",
      "987",
    ]) {
      expect(once).not.toContain(secret);
    }
  });

  it("never throws on malformed input", () => {
    const inputs = [
      "",
      "\uD800 lone surrogate",
      '{"token": "unterminated',
      "Authorization:",
      "Authorization:\n\nnext line",
      "?token=",
      "?token===",
      "Cookie:",
      "\u0000Authorization:\u0000Bearer\u0000x",
      `token="${"a".repeat(10_000)}`,
      "Set-Cookie: ".repeat(1_000),
    ];
    for (const input of inputs) {
      expect(() => redactBrowserOutput(input)).not.toThrow();
      expect(typeof redactBrowserOutput(input)).toBe("string");
    }
  });
});

describe("browserResultFromCommand", () => {
  it("redacts stdout and stderr before they become tool-visible", () => {
    const result = browserResultFromCommand("get", {
      exitCode: 0,
      stdout: "Authorization: Bearer abc123\npage body 42",
      stderr: "Cookie: sid=secret",
    });
    expect(result.ok).toBe(true);
    expect(result.action).toBe("get");
    expect(result.stdout).toBe(`Authorization: Bearer ${BROWSER_REDACTED_VALUE}\npage body 42`);
    expect(result.stderr).toBe(`Cookie: ${BROWSER_REDACTED_VALUE}`);
  });

  it("keeps the failure mapping while sanitizing", () => {
    const result = browserResultFromCommand("click", {
      exitCode: 1,
      stdout: "",
      stderr: "Proxy-Authorization: Basic c2VjcmV0",
    });
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe(`Proxy-Authorization: Basic ${BROWSER_REDACTED_VALUE}`);
  });

  it("keeps oversized output bounded after redaction can lengthen it", () => {
    const chunk = "?token=abc&";
    const huge = chunk.repeat(Math.ceil((BROWSER_MAX_OUTPUT_BYTES * 2) / chunk.length));
    const result = browserResultFromCommand("snapshot", {
      exitCode: 0,
      stdout: huge,
      stderr: huge,
    });
    expect(result.stdout.length).toBeLessThanOrEqual(BROWSER_MAX_OUTPUT_BYTES);
    expect(result.stderr.length).toBeLessThanOrEqual(BROWSER_MAX_OUTPUT_BYTES);
    expect(result.stdout).toContain(`token=${BROWSER_REDACTED_VALUE}`);
    expect(result.truncated).toBe(true);
  });

  it("reports truncation exactly when the cap cut output, never at the cap itself", () => {
    const exact = browserResultFromCommand("snapshot", {
      exitCode: 0,
      stdout: "x".repeat(BROWSER_MAX_OUTPUT_BYTES),
      stderr: "",
    });
    expect(exact.stdout.length).toBe(BROWSER_MAX_OUTPUT_BYTES);
    // Absent, not false: the field appears only when something was cut.
    expect(exact.truncated).toBeUndefined();

    const over = browserResultFromCommand("snapshot", {
      exitCode: 0,
      stdout: "x".repeat(BROWSER_MAX_OUTPUT_BYTES + 10),
      stderr: "",
    });
    expect(over.stdout.length).toBe(BROWSER_MAX_OUTPUT_BYTES);
    expect(over.truncated).toBe(true);

    // Either stream hitting the cap is a cut of the result.
    const stderrOnly = browserResultFromCommand("snapshot", {
      exitCode: 0,
      stdout: "ok",
      stderr: "e".repeat(BROWSER_MAX_OUTPUT_BYTES + 1),
    });
    expect(stderrOnly.stdout).toBe("ok");
    expect(stderrOnly.stderr.length).toBe(BROWSER_MAX_OUTPUT_BYTES);
    expect(stderrOnly.truncated).toBe(true);
  });

  it("reports truncation when redaction alone pushes output past the cap", () => {
    // Under the cap as raw text, over it once every token value is masked:
    // only the bound itself can know it had to cut.
    const unit = "&token=a";
    const raw = unit.repeat(12_000);
    expect(raw.length).toBeLessThan(BROWSER_MAX_OUTPUT_BYTES);

    const result = browserResultFromCommand("snapshot", {
      exitCode: 0,
      stdout: raw,
      stderr: "",
    });

    expect(result.stdout.length).toBe(BROWSER_MAX_OUTPUT_BYTES);
    expect(result.truncated).toBe(true);
  });

  it("keeps the redacted prefix when oversized output is cut", () => {
    const result = browserResultFromCommand("snapshot", {
      exitCode: 0,
      stdout: `Authorization: Bearer abc123\n${"x".repeat(BROWSER_MAX_OUTPUT_BYTES)}`,
      stderr: "",
    });

    expect(result.truncated).toBe(true);
    expect(result.stdout).toContain(`Authorization: Bearer ${BROWSER_REDACTED_VALUE}`);
    expect(result.stdout).not.toContain("abc123");
  });

  it("carries a capture-time cut through even when the text is already short", () => {
    // The raw runner bounded this before the shaper ever saw it; the length
    // here proves nothing, so the runner's flag is the authoritative signal.
    const result = browserResultFromCommand("snapshot", {
      exitCode: 0,
      stdout: "short",
      stderr: "",
      truncated: true,
    });

    expect(result.stdout).toBe("short");
    expect(result.truncated).toBe(true);
  });

  it("does not change ordinary page text", () => {
    const text = "Hello from the page: 42 items, 7 links.";
    const result = browserResultFromCommand("snapshot", {
      exitCode: 0,
      stdout: text,
      stderr: "",
    });
    expect(result.stdout).toBe(text);
    expect(result.stderr).toBe("");
    // Absent, not false: the field appears only when something was cut.
    expect(result.truncated).toBeUndefined();
  });
});
