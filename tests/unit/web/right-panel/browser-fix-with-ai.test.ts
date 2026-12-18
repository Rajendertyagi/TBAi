/**
 * Fix with AI, prompt side: the builder carries ONLY the active scope's
 * console error, URL and tab; the console protocol parses defensively and the
 * "latest error" selection never reaches into a superseded generation.
 */
import { describe, expect, it } from "bun:test";
import type { RunConfig } from "@assistant-ui/react";
import {
  buildBrowserFixPrompt,
  buildBrowserSendPrompt,
  buildChatAppendInput,
} from "@web/features/right-panel/browser/fixWithAi";
import {
  latestConsoleError,
  parseConsoleMessage,
  type BrowserConsoleEntry,
} from "@web/features/right-panel/browser/relayProtocol";

const ACTIVE = {
  error: "TypeError: boom in Project A",
  url: "https://a.example/app",
  tabTitle: "Project A app",
};

describe("buildBrowserFixPrompt", () => {
  it("carries the active error, URL and tab", () => {
    const prompt = buildBrowserFixPrompt(ACTIVE);
    expect(prompt).toContain(ACTIVE.error);
    expect(prompt).toContain(`URL: ${ACTIVE.url}`);
    expect(prompt).toContain(`Tab: ${ACTIVE.tabTitle}`);
    expect(prompt).toContain("Find the cause and fix it.");
  });

  it("carries nothing else - another scope's error cannot leak in", () => {
    const prompt = buildBrowserFixPrompt(ACTIVE);
    expect(prompt).not.toContain("Project B");
    expect(prompt).not.toContain("b.example");
    // Exactly one URL line and one Tab line: no second context was appended.
    expect(prompt.split("\n").filter((line) => line.startsWith("URL: "))).toHaveLength(1);
    expect(prompt.split("\n").filter((line) => line.startsWith("Tab: "))).toHaveLength(1);
  });

  it("names an unknown URL/tab explicitly instead of an empty field", () => {
    const prompt = buildBrowserFixPrompt({ error: "boom", url: "", tabTitle: "" });
    expect(prompt).toContain("URL: (unknown)");
    expect(prompt).toContain("Tab: (untitled)");
  });
});

describe("buildBrowserSendPrompt", () => {
  it("includes the last console error only when there is one", () => {
    expect(buildBrowserSendPrompt({ ...ACTIVE })).toContain(`Last console error: ${ACTIVE.error}`);
    expect(
      buildBrowserSendPrompt({ error: "", url: ACTIVE.url, tabTitle: ACTIVE.tabTitle }),
    ).not.toContain("Last console error");
  });
});

describe("buildChatAppendInput", () => {
  it("is one user text message that starts a run with the composer config", () => {
    const runConfig: RunConfig = { custom: { engine: "direct" } };
    expect(buildChatAppendInput("hello", runConfig)).toEqual({
      role: "user",
      content: [{ type: "text", text: "hello" }],
      runConfig,
      startRun: true,
    });
  });
});

describe("parseConsoleMessage", () => {
  it("reads level, text, url and the receipt generation", () => {
    expect(
      parseConsoleMessage(
        { type: "console", level: "error", text: "boom", url: "https://a.example/" },
        4,
      ),
    ).toEqual({ level: "error", text: "boom", url: "https://a.example/", generation: 4 });
  });

  it("accepts a nested message shape and defaults the level", () => {
    expect(
      parseConsoleMessage({ type: "console", message: { level: "warn", text: "careful" } }, null),
    ).toEqual({ level: "warn", text: "careful", url: null, generation: null });
    expect(parseConsoleMessage({ type: "console", message: "plain" }, null)?.level).toBe("log");
  });

  it("drops anything without readable text or with another type", () => {
    expect(parseConsoleMessage({ type: "console" }, null)).toBeNull();
    expect(parseConsoleMessage({ type: "console", text: "" }, null)).toBeNull();
    expect(parseConsoleMessage({ type: "status", text: "boom" }, null)).toBeNull();
  });
});

describe("latestConsoleError", () => {
  const entries: BrowserConsoleEntry[] = [
    { level: "error", text: "old", url: null, generation: 1 },
    { level: "log", text: "info", url: null, generation: 2 },
    { level: "error", text: "new", url: null, generation: 2 },
  ];

  it("returns the newest error of the current generation", () => {
    expect(latestConsoleError(entries, 2)?.text).toBe("new");
  });

  it("ignores errors from a superseded generation", () => {
    expect(latestConsoleError(entries, 3)).toBeNull();
    expect(latestConsoleError([entries[0]!], 2)).toBeNull();
  });

  it("has nothing to fix when no error was reported", () => {
    expect(latestConsoleError([entries[1]!], 2)).toBeNull();
    expect(latestConsoleError([], null)).toBeNull();
  });
});
