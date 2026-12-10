/**
 * MCP SDK diagnostic-logger adapter (SDK 2.5.0 `Client` `logger` option).
 *
 * The installed `@modelcontextprotocol/client@2.5.0` declares the option as
 * `SdkLogger = { debug?(...args: unknown[]): void; warn?(...args: unknown[]): void }`
 * — a console-style sink whose call sites pass fixed internal diagnostic
 * strings. `createMcpSdkLogger` adapts it to TBAi's structured logger:
 * scope `mcp`, stable event `sdk_diagnostic`, server name + SDK level as
 * structured fields, diagnostic text truncated to a bounded length.
 */
import { describe, it, expect } from "bun:test";
import { createMcpSdkLogger } from "@/services/mcp/manager.ts";
import { logger } from "@/lib/logger.ts";

function sdkDiagnosticsSince(cutoff: number) {
  return logger
    .getRecentEntries(cutoff)
    .filter((e) => e.event === "sdk_diagnostic" && e.scope === "mcp");
}

describe("createMcpSdkLogger (SDK 2.5.0 diagnostic adapter)", () => {
  it("forwards debug diagnostics as structured sdk_diagnostic entries", () => {
    const cutoff = logger.lastSeq;
    const sdkLogger = createMcpSdkLogger("diag-server");
    sdkLogger.debug?.("Client.listTools() called but server does not advertise tools capability");

    const entries = sdkDiagnosticsSince(cutoff);
    expect(entries.length).toBe(1);
    expect(entries[0].level).toBe("debug");
    expect(entries[0].mcpServer).toBe("diag-server");
    expect(entries[0].sdkLevel).toBe("debug");
    expect(entries[0].message).toContain("does not advertise tools capability");
  });

  it("forwards warn diagnostics at warn level", () => {
    const cutoff = logger.lastSeq;
    const sdkLogger = createMcpSdkLogger("diag-server");
    sdkLogger.warn?.("[mcp-sdk] excluding tool 'x' from tools/list: invalid declaration");

    const entries = sdkDiagnosticsSince(cutoff);
    expect(entries.length).toBe(1);
    expect(entries[0].level).toBe("warn");
    expect(entries[0].sdkLevel).toBe("warn");
    expect(entries[0].message).toContain("excluding tool 'x'");
  });

  it("renders Error and non-string arguments without throwing", () => {
    const cutoff = logger.lastSeq;
    const sdkLogger = createMcpSdkLogger("diag-server");
    sdkLogger.warn?.("failed:", new Error("boom"), { code: 42 });

    const entries = sdkDiagnosticsSince(cutoff);
    expect(entries.length).toBe(1);
    expect(entries[0].message).toContain("failed:");
    expect(entries[0].message).toContain("Error: boom");
    expect(entries[0].message).toContain('{"code":42}');
  });

  it("truncates over-long diagnostics to a bounded length", () => {
    const cutoff = logger.lastSeq;
    const sdkLogger = createMcpSdkLogger("diag-server");
    sdkLogger.debug?.("x".repeat(5000));

    const entries = sdkDiagnosticsSince(cutoff);
    expect(entries.length).toBe(1);
    const message = String(entries[0].message ?? "");
    expect(message.length).toBeLessThanOrEqual(501);
    expect(message.endsWith("…")).toBe(true);
  });

  it("redacts secret-looking tokens in diagnostic text (TBAi logger redaction applies)", () => {
    // The adapter forwards text into TBAi's logger, whose redaction runs on
    // every entry before buffering — so the post-redaction ring buffer
    // observable via getRecentEntries must not contain the raw tokens.
    const cutoff = logger.lastSeq;
    const sdkLogger = createMcpSdkLogger("diag-server");
    sdkLogger.warn?.("auth failed for Bearer abcdefgh1234 and key sk-test-12345");

    const entries = sdkDiagnosticsSince(cutoff);
    expect(entries.length).toBe(1);
    const message = String(entries[0].message ?? "");
    expect(message).not.toContain("abcdefgh1234");
    expect(message).not.toContain("sk-test-12345");
    expect(message).toContain("[REDACTED]");
  });

  it("survives circular arguments (String fallback, no throw)", () => {
    const cutoff = logger.lastSeq;
    const sdkLogger = createMcpSdkLogger("diag-server");
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => sdkLogger.warn?.(circular)).not.toThrow();

    const entries = sdkDiagnosticsSince(cutoff);
    expect(entries.length).toBe(1);
    expect(entries[0].message).toContain("[object Object]");
  });
});
