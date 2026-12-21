/**
 * Browser-bridge plugin provisioning: the OPENCODE_CONFIG_CONTENT merge is
 * non-destructive, the plugin directory is emitted idempotently in the probed
 * import-free shape, the bridge pointer follows the listener, and the bearer
 * token stays per-launch and out of the logs.
 *
 * The live `opencode` probe is not repeated here (it needs the installed
 * binary); its exact observed result is recorded in the module header of
 * `src/services/opencode/browserPluginProvisioning.ts`. What this file pins is
 * the emitted shape the probe accepted: an import-free default export.
 */
import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { DATA_DIR } from "@/config/data-dir.ts";
import { logger } from "@/lib/logger.ts";
import {
  BRIDGE_POINTER_FILE,
  BROWSER_PLUGIN_DIR,
  BROWSER_PLUGIN_ENTRY_FILE,
  BROWSER_PLUGIN_ID,
  browserPluginProvisioningEnv,
  createBridgePointerWriter,
  mergeBrowserPluginConfigContent,
  provisionBrowserPlugin,
  type BrowserBridgePluginPointer,
} from "@/services/opencode/browserPluginProvisioning.ts";
import {
  GENUI_COMPACT_FILE,
  GENUI_SKILLS_DIR,
  mergeOpenCodeConfigContent,
} from "@/services/opencode/genuiProvisioning.ts";
import { bindBootPort, initListenerFetch, restartListener } from "@/services/server-listener.ts";

/** A pointer file these tests own; removed after each case. */
const TEST_POINTER_FILE = path.join(DATA_DIR, "bridge-pointer-test.json");

/** Reads a written pointer back from disk. */
function readPointer(file: string): BrowserBridgePluginPointer {
  return JSON.parse(fs.readFileSync(file, "utf8")) as BrowserBridgePluginPointer;
}

/** Parses a successful merge, failing loudly on a refusal. */
function parseMerged(
  merged: ReturnType<typeof mergeBrowserPluginConfigContent>,
): Record<string, unknown> {
  if (!merged.ok) throw new Error(`merge refused: ${merged.reason}`);
  return JSON.parse(merged.value) as Record<string, unknown>;
}

afterEach(() => {
  fs.rmSync(TEST_POINTER_FILE, { force: true });
});

describe("mergeBrowserPluginConfigContent", () => {
  it("creates the plugins entry when nothing exists", () => {
    expect(parseMerged(mergeBrowserPluginConfigContent(undefined))).toEqual({
      plugins: [BROWSER_PLUGIN_DIR],
    });
  });

  it("preserves existing user plugins and every unrelated key", () => {
    const merged = parseMerged(
      mergeBrowserPluginConfigContent(
        JSON.stringify({
          plugins: ["C:/user/plugin-a", "C:/user/plugin-b"],
          theme: "dark",
          model: "x/y",
        }),
      ),
    );
    expect(merged).toEqual({
      plugins: ["C:/user/plugin-a", "C:/user/plugin-b", BROWSER_PLUGIN_DIR],
      theme: "dark",
      model: "x/y",
    });
  });

  it("leaves the GenUI-managed instructions and skills in place", () => {
    const genui = mergeOpenCodeConfigContent(
      JSON.stringify({
        instructions: ["C:/user/rules.md"],
        skills: { paths: ["C:/user/skills"] },
      }),
    );
    if (!genui.ok) throw new Error("genui merge refused");
    const merged = parseMerged(mergeBrowserPluginConfigContent(genui.value));
    expect(merged.instructions).toEqual(["C:/user/rules.md", GENUI_COMPACT_FILE]);
    expect(merged.skills).toEqual({ paths: ["C:/user/skills", GENUI_SKILLS_DIR] });
    expect(merged.plugins).toEqual([BROWSER_PLUGIN_DIR]);
  });

  it("does not duplicate an entry that is already present", () => {
    const merged = parseMerged(
      mergeBrowserPluginConfigContent(JSON.stringify({ plugins: [BROWSER_PLUGIN_DIR] })),
    );
    expect(merged.plugins).toEqual([BROWSER_PLUGIN_DIR]);
  });

  it("preserves non-string plugin entries verbatim", () => {
    const entry = { path: "C:/user/plugin-with-options", options: { a: 1 } };
    const merged = parseMerged(
      mergeBrowserPluginConfigContent(JSON.stringify({ plugins: [entry] })),
    );
    expect(merged.plugins).toEqual([entry, BROWSER_PLUGIN_DIR]);
  });

  it("refuses invalid JSON and non-object values instead of clobbering", () => {
    expect(mergeBrowserPluginConfigContent("{not json")).toEqual({
      ok: false,
      reason: "invalid-json",
    });
    expect(mergeBrowserPluginConfigContent("[1,2]")).toEqual({
      ok: false,
      reason: "unexpected-shape",
    });
    expect(mergeBrowserPluginConfigContent("null")).toEqual({
      ok: false,
      reason: "unexpected-shape",
    });
  });

  it("refuses a plugins value it cannot extend non-destructively", () => {
    expect(mergeBrowserPluginConfigContent(JSON.stringify({ plugins: "C:/user/plugin" }))).toEqual({
      ok: false,
      reason: "unexpected-shape",
    });
  });
});

describe("provisionBrowserPlugin", () => {
  it("emits a directory with one self-contained default-export module", () => {
    provisionBrowserPlugin();
    expect(fs.statSync(BROWSER_PLUGIN_DIR).isDirectory()).toBe(true);
    const source = fs.readFileSync(BROWSER_PLUGIN_ENTRY_FILE, "utf8");
    // The probed shape: no package import at all - @opencode/plugin is not a
    // TBAi dependency. A node builtin (Bun provides it) is the only import.
    const imports = source.match(/^\s*import\s.*$/gm) ?? [];
    expect(imports).toEqual(['import { readFileSync } from "node:fs";']);
    expect(source).toContain("export default {");
    expect(source).toContain(`id: "${BROWSER_PLUGIN_ID}"`);
    expect(source).toContain("setup(");
  });

  it("registers both typed browser tools through the V2 tool transform", () => {
    provisionBrowserPlugin();
    const source = fs.readFileSync(BROWSER_PLUGIN_ENTRY_FILE, "utf8");
    expect(source).toContain("ctx.tool.transform(");
    expect(source).toContain('name: "browser"');
    expect(source).toContain('name: "browser_action"');
  });

  it("asserts permission for browser_action before calling the bridge", () => {
    provisionBrowserPlugin();
    const source = fs.readFileSync(BROWSER_PLUGIN_ENTRY_FILE, "utf8");
    expect(source).toContain("ctx.permission.assert(");
    expect(source).toContain("sessionID: context.sessionID");
    expect(source).toContain('action: "browser_action"');
    // The assert must precede the bridge call inside the same executor.
    const assertAt = source.indexOf("ctx.permission.assert(");
    const callAt = source.indexOf('callBridge("browser_action"');
    expect(assertAt).toBeGreaterThan(-1);
    expect(callAt).toBeGreaterThan(assertAt);
  });

  it("reads the bridge pointer inside the call path, not at setup", () => {
    provisionBrowserPlugin();
    const source = fs.readFileSync(BROWSER_PLUGIN_ENTRY_FILE, "utf8");
    // One read site, inside callBridge - never a module-level constant.
    expect(source.match(/readBridgePointer\(\)/g)).toHaveLength(2); // definition + call
    const callAt = source.indexOf("const pointer = readBridgePointer();");
    expect(callAt).toBeGreaterThan(source.indexOf("async function callBridge("));
    expect(callAt).toBeLessThan(source.indexOf("const response = await fetch("));
  });

  it("is idempotent: a second call writes the same bytes", () => {
    provisionBrowserPlugin();
    const first = fs.readFileSync(BROWSER_PLUGIN_ENTRY_FILE, "utf8");
    provisionBrowserPlugin();
    expect(fs.readFileSync(BROWSER_PLUGIN_ENTRY_FILE, "utf8")).toBe(first);
  });
});

describe("browserPluginProvisioningEnv", () => {
  const original = process.env.OPENCODE_CONFIG_CONTENT;

  afterEach(() => {
    if (original === undefined) delete process.env.OPENCODE_CONFIG_CONTENT;
    else process.env.OPENCODE_CONFIG_CONTENT = original;
  });

  it("merges into the ambient value and keeps unrelated keys", () => {
    process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      theme: "dark",
      plugins: ["C:/user/a"],
    });
    const env = browserPluginProvisioningEnv();
    const merged = JSON.parse(env.OPENCODE_CONFIG_CONTENT) as {
      theme: string;
      plugins: string[];
    };
    expect(merged.theme).toBe("dark");
    expect(merged.plugins).toEqual(["C:/user/a", BROWSER_PLUGIN_DIR]);
  });

  it("returns nothing and leaves an invalid value untouched", () => {
    process.env.OPENCODE_CONFIG_CONTENT = "{not json";
    expect(browserPluginProvisioningEnv()).toEqual({});
    expect(process.env.OPENCODE_CONFIG_CONTENT).toBe("{not json");
  });

  it("chains after the GenUI merge instead of overwriting it", () => {
    process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ model: "x/y" });
    const genui = mergeOpenCodeConfigContent(process.env.OPENCODE_CONFIG_CONTENT);
    if (!genui.ok) throw new Error("genui merge refused");
    const env = browserPluginProvisioningEnv(genui.value);
    const merged = JSON.parse(env.OPENCODE_CONFIG_CONTENT) as Record<string, unknown>;
    expect(merged.model).toBe("x/y");
    expect(merged.instructions).toEqual([GENUI_COMPACT_FILE]);
    expect(merged.plugins).toEqual([BROWSER_PLUGIN_DIR]);
  });
});

describe("bridge pointer", () => {
  it("writes the live loopback origin, a 32-byte hex token and the managed owner", () => {
    createBridgePointerWriter({ file: TEST_POINTER_FILE }).write(3123);
    const pointer = readPointer(TEST_POINTER_FILE);
    expect(pointer.version).toBe(1);
    expect(pointer.baseUrl).toBe("http://127.0.0.1:3123");
    expect(pointer.token).toMatch(/^[0-9a-f]{64}$/);
    // The plugin presents this owner; the model never supplies it.
    expect(pointer.owner).toBe("local");
  });

  it("writes an explicitly configured owner verbatim", () => {
    createBridgePointerWriter({
      file: TEST_POINTER_FILE,
      owner: "remote:https://opencode.example",
    }).write(3123);
    expect(readPointer(TEST_POINTER_FILE).owner).toBe("remote:https://opencode.example");
  });

  it("keeps the launch token when the listener port changes", () => {
    const writer = createBridgePointerWriter({ file: TEST_POINTER_FILE });
    const before = writer.write(3123);
    const after = writer.write(3124);
    expect(after.baseUrl).toBe("http://127.0.0.1:3124");
    expect(after.token).toBe(before.token);
    expect(readPointer(TEST_POINTER_FILE).baseUrl).toBe("http://127.0.0.1:3124");
  });

  it("deletes the pointer and is safe when it is already gone", () => {
    const writer = createBridgePointerWriter({ file: TEST_POINTER_FILE });
    writer.write(3123);
    expect(fs.existsSync(TEST_POINTER_FILE)).toBe(true);
    writer.remove();
    expect(fs.existsSync(TEST_POINTER_FILE)).toBe(false);
    writer.remove();
  });

  it("never deletes another writer's live pointer on a shared path", () => {
    // Two TBAi instances sharing DATA_DIR: the last writer owns the file.
    const first = createBridgePointerWriter({ file: TEST_POINTER_FILE });
    const second = createBridgePointerWriter({ file: TEST_POINTER_FILE });
    first.write(3123);
    second.write(3124);

    first.remove();

    expect(fs.existsSync(TEST_POINTER_FILE)).toBe(true);
    expect(readPointer(TEST_POINTER_FILE).baseUrl).toBe("http://127.0.0.1:3124");
    // The owner can still remove its own pointer.
    second.remove();
    expect(fs.existsSync(TEST_POINTER_FILE)).toBe(false);
  });

  it("leaves a pointer it did not write in place", () => {
    const writer = createBridgePointerWriter({ file: TEST_POINTER_FILE });
    writer.write(3123);
    // Simulate a different process rewriting the pointer after ours wrote.
    const foreign = { ...readPointer(TEST_POINTER_FILE), token: "f".repeat(64) };
    fs.writeFileSync(TEST_POINTER_FILE, JSON.stringify(foreign));

    writer.remove();

    expect(fs.existsSync(TEST_POINTER_FILE)).toBe(true);
    expect(readPointer(TEST_POINTER_FILE).token).toBe("f".repeat(64));
  });

  it("leaves an unreadable pointer in place instead of deleting on a parse failure", () => {
    const writer = createBridgePointerWriter({ file: TEST_POINTER_FILE });
    writer.write(3123);
    fs.writeFileSync(TEST_POINTER_FILE, "{not json");

    writer.remove();

    expect(fs.existsSync(TEST_POINTER_FILE)).toBe(true);
  });

  it("removes nothing when it never wrote", () => {
    fs.writeFileSync(
      TEST_POINTER_FILE,
      JSON.stringify({
        version: 1,
        baseUrl: "http://127.0.0.1:1",
        token: "a".repeat(64),
        owner: "local",
      }),
    );
    createBridgePointerWriter({ file: TEST_POINTER_FILE }).remove();
    expect(fs.existsSync(TEST_POINTER_FILE)).toBe(true);
  });

  it("mints a different token per launch (writer instance)", () => {
    const fileA = `${TEST_POINTER_FILE}.a`;
    const fileB = `${TEST_POINTER_FILE}.b`;
    try {
      const a = createBridgePointerWriter({ file: fileA }).write(3123);
      const b = createBridgePointerWriter({ file: fileB }).write(3123);
      expect(a.token).not.toBe(b.token);
      expect(a.token).toMatch(/^[0-9a-f]{64}$/);
      expect(b.token).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      fs.rmSync(fileA, { force: true });
      fs.rmSync(fileB, { force: true });
    }
  });

  it("rejects an unusable port instead of writing a bogus origin", () => {
    const writer = createBridgePointerWriter({ file: TEST_POINTER_FILE });
    expect(() => writer.write(0)).toThrow(RangeError);
    expect(fs.existsSync(TEST_POINTER_FILE)).toBe(false);
  });

  it("never logs the token", () => {
    logger.configure({ level: "debug", targets: [], file: null, fileEnabled: false });
    logger.resetThrottleStates();
    const writer = createBridgePointerWriter({ file: TEST_POINTER_FILE });
    const baseline = logger.lastSeq;
    const pointer = writer.write(3123);
    writer.write(3124);
    writer.remove();
    const entries = logger.getRecentEntries(baseline);
    expect(entries.some((entry) => entry.event === "opencode.browser_bridge_pointer_written")).toBe(
      true,
    );
    expect(JSON.stringify(entries)).not.toContain(pointer.token);
  });
});

describe("listener lifecycle wiring", () => {
  it("writes the pointer on boot and follows a listener port change", async () => {
    const realServe = Bun.serve;
    (Bun as unknown as { serve: unknown }).serve = (config: { port: number }) =>
      ({
        port: config.port,
        stop: () => Promise.resolve(),
        fetch: () => Promise.resolve(new Response()),
      }) as unknown as ReturnType<typeof Bun.serve>;
    try {
      initListenerFetch(async () => new Response("ok"));
      fs.rmSync(BRIDGE_POINTER_FILE, { force: true });
      bindBootPort(45_910);
      const boot = readPointer(BRIDGE_POINTER_FILE);
      expect(boot.baseUrl).toBe("http://127.0.0.1:45910");
      const result = await restartListener(45_911);
      expect(result).toEqual({ port: 45_911, restarted: true });
      const moved = readPointer(BRIDGE_POINTER_FILE);
      expect(moved.baseUrl).toBe("http://127.0.0.1:45911");
      expect(moved.token).toBe(boot.token);
    } finally {
      (Bun as unknown as { serve: unknown }).serve = realServe;
      fs.rmSync(BRIDGE_POINTER_FILE, { force: true });
    }
  });
});
