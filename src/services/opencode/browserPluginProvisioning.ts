/**
 * Browser-bridge plugin provisioning for the managed OpenCode runtime.
 *
 * Owner: `src/services/opencode/` - this module prepares DATA that the managed
 * server reads (one plugin directory plus its `OPENCODE_CONFIG_CONTENT` entry)
 * and owns the bridge pointer file the plugin uses to reach TBAi's loopback
 * listener. It never talks to the OpenCode server itself.
 *
 * ## The probed plugin shape (no package imports)
 *
 * Probed on a REAL isolated `opencode serve` (2.6.3; the plan pinned 2.6.1,
 * and `OPENCODE_CONFIG.minimumVersion` is 2.5.1 with no upper stable bound)
 * with isolated `OPENCODE_CONFIG_DIR` / `OPENCODE_DATA_DIR` /
 * `OPENCODE_CACHE_DIR` and `XDG_{CONFIG,DATA,CACHE,STATE}_HOME` under the temp
 * directory, and the host agent's injected OPENCODE_* / OPENCHAMBER_* env
 * removed:
 *
 *   OPENCODE_CONFIG_CONTENT={"plugins":["<probe dir>"]}
 *   opencode serve --hostname 127.0.0.1 --port <n> --print-logs --log-level debug
 *   GET /api/plugin            (boots the location)
 *
 * Observed in the server log:
 *
 *   msg="loading plugin" id="<probe dir>"
 *     entrypoint=file:///<probe dir>/index.ts
 *
 * The directory form loads, `setup` runs, and `ctx.tool.transform(...)`
 * resolves, so a default export with no package imports
 * (`export default { id, setup(ctx) { ... } }`) is accepted as-is and
 * `@opencode/plugin` is deliberately NOT a TBAi dependency.
 *
 * Do not read `plugin list` or `GET /api/plugin` as load evidence: both
 * enumerate PACKAGE plugins and report nothing for a local directory plugin
 * (observed in the same run: "No plugins found" / `data: []` while the log
 * above was emitted and setup completed). The `loading plugin` line plus the
 * completed setup is the evidence.
 *
 * ## The browser tools
 *
 * The emitted module registers two typed tools through the documented V2
 * transform API (`ctx.tool.transform((editor) => editor.add({...}))`,
 * https://opencode.ai/docs/build/plugins/server):
 *
 * - `browser` - reads/navigation, no approval;
 * - `browser_action` - interactive actions, which first
 *   `ctx.permission.assert(...)` for the session so the call keeps Direct
 *   Chat's approval gate.
 *
 * Both executors take the model-supplied input verbatim and add ONLY trusted
 * context: the OpenCode session id from the executor context and the service
 * owner from the bridge pointer. Neither half of the pair can be chosen or
 * spoofed by the model.
 *
 * ## The bridge pointer
 *
 * `<DATA_DIR>/opencode-browser-bridge.json` carries TBAi's live loopback base
 * URL, a per-launch bearer token the plugin presents to TBAi's bridge route,
 * and the managed server's canonical service owner. It is rewritten whenever
 * the HTTP listener moves - a port change must never strand the plugin on the
 * old origin - keeps its token for the whole launch, and is deleted on
 * shutdown. It lives in the backend data directory and is never served to the
 * renderer.
 *
 * The plugin reads it on EVERY tool call (never at setup, never cached), so a
 * listener restart is picked up by the next call without reloading the plugin.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { DATA_DIR } from "../../config/data-dir";
import { logger } from "../../lib/logger";
import { browserActionSchemaFull, browserReadSchema } from "../../lib/validation";
import type { ConfigContentMerge } from "./genuiProvisioning";
import { LOCAL_HISTORY_OWNER } from "./historyBoundary";

/** Directory name of the provisioned plugin under {@link DATA_DIR}. */
const BROWSER_PLUGIN_DIR_NAME = "opencode-browser-plugin";

/** The provisioned plugin directory (OpenCode's accepted directory form). */
export const BROWSER_PLUGIN_DIR = path.join(DATA_DIR, BROWSER_PLUGIN_DIR_NAME);

/** The plugin entry point OpenCode resolves inside the directory. */
export const BROWSER_PLUGIN_ENTRY_FILE = path.join(BROWSER_PLUGIN_DIR, "index.ts");

/** Stable plugin id, also echoed by the generated module's default export. */
export const BROWSER_PLUGIN_ID = "tbai.browser";

/** File name of the bridge pointer under {@link DATA_DIR}. */
const BRIDGE_POINTER_FILE_NAME = "opencode-browser-bridge.json";

/** The bridge pointer the plugin reads: loopback origin + bearer token. */
export const BRIDGE_POINTER_FILE = path.join(DATA_DIR, BRIDGE_POINTER_FILE_NAME);

/** Pointer schema version, so the plugin can refuse an unknown shape. */
const BRIDGE_POINTER_VERSION = 1;

/** Entropy of the per-launch bearer token (hex-encoded, so 2x characters). */
const BRIDGE_TOKEN_BYTES = 32;

/** Tool description shown to the model for the read/navigation tool. */
const BROWSER_TOOL_DESCRIPTION =
  "Browser read/navigation through TBAi's browser bridge, in the same Agent Browser session the user sees for this project. Actions: open a URL, snapshot the DOM, get page text, screenshot, or extract structured data with a prompt. Runs without approval.";

/** Tool description shown to the model for the interactive (approval-gated) tool. */
const BROWSER_ACTION_TOOL_DESCRIPTION =
  "Interactive browser actions through TBAi's browser bridge, requiring approval. Actions: click an element by ref, fill a field, press a key, or perform an AI-driven act. Requires user approval before executing.";

/**
 * The JSON Schema the model sees for a tool input.
 *
 * Generated from the SAME Zod schema the bridge route validates with, so the
 * plugin cannot drift from the backend contract: a field the route accepts is
 * a field the tool advertises. `$schema` is dropped because a tool input is a
 * schema object, not a standalone document.
 */
function toolInputJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

/**
 * The generated plugin module.
 *
 * No package SDK is imported (`@opencode/plugin` is not a TBAi dependency);
 * `node:fs` is a Bun builtin, which the probe accepted. No timestamp or other
 * run-dependent text - provisioning is idempotent, so every managed start
 * rewrites the exact same bytes.
 *
 * Backticks and template literals are avoided inside the emitted source: this
 * is itself a template literal, and the generated code stays plain string
 * concatenation so no escaping can rot.
 */
function browserPluginSource(): string {
  const browserInput = JSON.stringify(toolInputJsonSchema(browserReadSchema));
  const browserActionInput = JSON.stringify(toolInputJsonSchema(browserActionSchemaFull));
  return `/**
 * TBAi browser bridge plugin for the managed OpenCode server.
 *
 * GENERATED by TBAi - rewritten on every managed start; do not edit.
 *
 * No package SDK is imported (no @opencode/plugin): this is the shape TBAi
 * probed against the installed OpenCode. The bridge pointer is re-read for
 * EVERY tool call, so a listener restart (new baseUrl or token) is picked up
 * on the next call without reloading this plugin.
 */
import { readFileSync } from "node:fs";

const BRIDGE_POINTER_FILE = ${JSON.stringify(BRIDGE_POINTER_FILE)};
const BRIDGE_POINTER_VERSION = ${BRIDGE_POINTER_VERSION};
const BRIDGE_ROUTE_PATH = "/api/internal/opencode-browser";

interface BridgePointer {
  readonly version: number;
  readonly baseUrl: string;
  readonly token: string;
  readonly owner: string;
}

interface ToolExecuteContext {
  readonly sessionID: string;
  readonly agent: string;
  readonly messageID: string;
  readonly id: string;
  readonly signal: AbortSignal;
  progress(update: { readonly status?: string }): Promise<void>;
}

interface PermissionAssertInput {
  readonly sessionID: string;
  readonly agent?: string;
  readonly source?: { readonly type: "tool"; readonly messageID: string; readonly id: string };
  readonly action: string;
  readonly resources?: readonly string[];
  readonly save?: readonly string[];
}

interface ToolRegistration {
  readonly name: string;
  readonly description: string;
  readonly input: Record<string, unknown>;
  execute(input: unknown, context: ToolExecuteContext): Promise<{ content: string }>;
}

interface PluginContext {
  readonly permission: { assert(input: PermissionAssertInput): Promise<void> };
  readonly tool: {
    transform(callback: (editor: { add(tool: ToolRegistration): void }) => void): Promise<unknown>;
  };
}

/**
 * Read the bridge pointer for THIS call. Never cached: the listener rewrites
 * baseUrl on a port change and the token on a relaunch, so a cached copy would
 * eventually answer with a stale origin or credential.
 */
function readBridgePointer(): BridgePointer {
  const parsed = JSON.parse(readFileSync(BRIDGE_POINTER_FILE, "utf8")) as Partial<BridgePointer>;
  if (parsed.version !== BRIDGE_POINTER_VERSION) {
    throw new Error("TBAi browser bridge: unsupported pointer version");
  }
  if (
    typeof parsed.baseUrl !== "string" ||
    typeof parsed.token !== "string" ||
    typeof parsed.owner !== "string"
  ) {
    throw new Error("TBAi browser bridge: pointer is incomplete");
  }
  return {
    version: parsed.version,
    baseUrl: parsed.baseUrl,
    token: parsed.token,
    owner: parsed.owner,
  };
}

/**
 * Forward one tool call to TBAi's bridge. The service owner comes from the
 * pointer (written by TBAi) and the session id from the executor context -
 * never from the model-supplied input.
 */
async function callBridge(
  tool: "browser" | "browser_action",
  input: unknown,
  context: ToolExecuteContext,
): Promise<{ content: string }> {
  const pointer = readBridgePointer();
  const response = await fetch(pointer.baseUrl + BRIDGE_ROUTE_PATH, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + pointer.token,
    },
    body: JSON.stringify({
      serviceOwner: pointer.owner,
      sessionID: context.sessionID,
      tool,
      input,
    }),
    signal: context.signal,
  });
  const body = (await response.json()) as { result?: unknown; error?: string };
  if (!response.ok) {
    throw new Error(
      "TBAi browser bridge refused the call: " + (body.error ?? String(response.status)),
    );
  }
  return { content: JSON.stringify(body.result ?? null) };
}

const BROWSER_INPUT = ${browserInput};
const BROWSER_ACTION_INPUT = ${browserActionInput};

export default {
  id: "${BROWSER_PLUGIN_ID}",
  async setup(ctx: PluginContext): Promise<void> {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "browser",
        description: ${JSON.stringify(BROWSER_TOOL_DESCRIPTION)},
        input: BROWSER_INPUT,
        execute: (input, context) => callBridge("browser", input, context),
      });
      editor.add({
        name: "browser_action",
        description: ${JSON.stringify(BROWSER_ACTION_TOOL_DESCRIPTION)},
        input: BROWSER_ACTION_INPUT,
        execute: async (input, context) => {
          // Same approval gate as Direct Chat's browser_action: ask before any
          // interactive action. Rules decide the outcome; a deny or rejection
          // throws and the bridge is never called.
          await ctx.permission.assert({
            sessionID: context.sessionID,
            agent: context.agent,
            source: { type: "tool", messageID: context.messageID, id: context.id },
            action: "browser_action",
            resources: [String((input as { action?: unknown }).action ?? "unknown")],
          });
          return callBridge("browser_action", input, context);
        },
      });
    });
  },
};
`;
}

/**
 * Writes the browser plugin module into TBAi's data directory.
 *
 * Idempotent: the same bytes are written on every managed start, so an upgrade
 * replaces stale content and a repeated call changes nothing.
 */
export function provisionBrowserPlugin(): void {
  mkdirSync(BROWSER_PLUGIN_DIR, { recursive: true });
  writeFileSync(BROWSER_PLUGIN_ENTRY_FILE, browserPluginSource(), "utf8");
}

/**
 * Merges the browser plugin directory into an existing
 * `OPENCODE_CONFIG_CONTENT`.
 *
 * Non-destructive: the `plugins` array keeps every existing entry (and its
 * order) with the managed directory appended once, and every other key -
 * `instructions`, `skills`, providers, theme, ... - is preserved untouched.
 * An unparseable or non-object value, or a `plugins` value that is not an
 * array, is refused so the caller leaves the user's value alone.
 *
 * @param existing The pre-existing env value, or undefined.
 * @returns The merged JSON string, or the refusal reason.
 */
export function mergeBrowserPluginConfigContent(existing: string | undefined): ConfigContentMerge {
  if (existing === undefined || existing.trim() === "") {
    return { ok: true, value: JSON.stringify({ plugins: [BROWSER_PLUGIN_DIR] }), reason: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(existing);
  } catch {
    return { ok: false, reason: "invalid-json" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "unexpected-shape" };
  }
  const record = { ...(parsed as Record<string, unknown>) };
  const rawPlugins = record.plugins;
  if (rawPlugins !== undefined && !Array.isArray(rawPlugins)) {
    // A non-array `plugins` is not something this merge can extend without
    // discarding the user's value, so the whole content is refused instead.
    return { ok: false, reason: "unexpected-shape" };
  }
  const plugins = Array.isArray(rawPlugins) ? [...rawPlugins] : [];
  if (!plugins.includes(BROWSER_PLUGIN_DIR)) plugins.push(BROWSER_PLUGIN_DIR);
  record.plugins = plugins;
  return { ok: true, value: JSON.stringify(record), reason: null };
}

/**
 * The env TBAi adds to the managed OpenCode child for the browser plugin:
 * the plugin module provisioned, and `OPENCODE_CONFIG_CONTENT` merged.
 *
 * `existing` is the value to merge ONTO - the caller chains it after any other
 * TBAi merge of the same env key (GenUI), because two independent merges would
 * otherwise each write the key and the later spread would erase the earlier
 * one. It defaults to the ambient value for standalone callers and tests.
 *
 * @returns The env entries to spread over the inherited environment, or `{}`
 * when provisioning or merging was refused (the existing value stays).
 */
export function browserPluginProvisioningEnv(
  existing: string | undefined = process.env.OPENCODE_CONFIG_CONTENT,
): Record<string, string> {
  try {
    provisionBrowserPlugin();
  } catch (error) {
    // Optional plugin must never take down the managed server: a read-only or
    // full DATA_DIR degrades to no browser plugin, logged not thrown.
    logger.warn("opencode", "opencode.browser_plugin_provision_failed", {
      errorType: error instanceof Error ? error.name : typeof error,
    });
    return {};
  }
  const merged = mergeBrowserPluginConfigContent(existing);
  if (!merged.ok) {
    // The user's own value is kept verbatim: a broken value is theirs to fix,
    // and replacing it would silently drop their configuration.
    logger.warn("opencode", "opencode.browser_plugin_config_not_merged", {
      reason: merged.reason,
    });
    return {};
  }
  return { OPENCODE_CONFIG_CONTENT: merged.value };
}

/** The pointer contract between TBAi and the provisioned plugin. */
export interface BrowserBridgePointer {
  /** Shape version; a reader must refuse anything it does not know. */
  readonly version: number;
  /** TBAi's live loopback origin, e.g. `http://127.0.0.1:3000`. */
  readonly baseUrl: string;
  /** Per-launch bearer token. Never logged, never sent to the renderer. */
  readonly token: string;
}

/**
 * The pointer as the provisioned plugin consumes it.
 *
 * `owner` is the managed OpenCode server's canonical service owner. It rides in
 * the pointer because the plugin must name the (service owner, session id) pair
 * and the model can choose neither half: the owner is written by TBAi here, the
 * session id comes from the executor context. It is additive to the version-1
 * shape (the backend reader validates only the fields it uses), so an older
 * reader is unaffected.
 */
export interface BrowserBridgePluginPointer extends BrowserBridgePointer {
  /** Canonical OpenCode service owner, e.g. `local` or `remote:<origin>`. */
  readonly owner: string;
}

/** Owns one process's pointer file; every method acts on that file. */
export interface BridgePointerWriter {
  /**
   * Writes (or rewrites) the pointer for the listener's live port.
   *
   * The bearer token is minted on the first write and reused afterwards, so a
   * listener port change updates the origin without invalidating the plugin's
   * credential. @throws {RangeError} for a port outside 1..65535.
   */
  write(port: number): BrowserBridgePluginPointer;
  /** Deletes the pointer file. Safe when it is already gone. */
  remove(): void;
}

/** Mints the per-launch bearer token: 32 random bytes, hex-encoded. */
function mintBridgeToken(): string {
  return crypto.randomBytes(BRIDGE_TOKEN_BYTES).toString("hex");
}

/**
 * Reads the pointer's bearer token, or null when the file is missing,
 * unreadable or not a JSON object. Never throws: an unreadable pointer is
 * simply "not ours", which is the only question the remover asks.
 */
function readPointerToken(file: string): string | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const token = (parsed as { token?: unknown }).token;
    return typeof token === "string" ? token : null;
  } catch {
    return null;
  }
}

/**
 * Creates a bridge-pointer writer.
 *
 * @param options.file Override for tests; defaults to {@link BRIDGE_POINTER_FILE}.
 * @param options.owner Service owner the plugin will present; defaults to the
 *   managed server's owner, which is always the local OpenCode environment
 *   (the plugin is only provisioned into TBAi's locally spawned server).
 */
export function createBridgePointerWriter(
  options: { file?: string; owner?: string } = {},
): BridgePointerWriter {
  const file = options.file ?? BRIDGE_POINTER_FILE;
  const owner = options.owner ?? LOCAL_HISTORY_OWNER;
  let token: string | null = null;
  return {
    write(port: number): BrowserBridgePluginPointer {
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new RangeError(`invalid bridge pointer port: ${port}`);
      }
      token ??= mintBridgeToken();
      const pointer: BrowserBridgePluginPointer = Object.freeze({
        version: BRIDGE_POINTER_VERSION,
        // The listener binds loopback only (`server-listener.ts`), so the
        // pointer advertises exactly that interface and nothing routable.
        baseUrl: `http://127.0.0.1:${port}`,
        token,
        owner,
      });
      mkdirSync(path.dirname(file), { recursive: true });
      // Sibling temp file + rename: the plugin reads this pointer on every
      // tool call, so it must never observe a half-written JSON document.
      // 0600: the token is a credential; only this OS user may read the file.
      const tempFile = `${file}.${process.pid}.${token.slice(0, 8)}.tmp`;
      try {
        writeFileSync(tempFile, `${JSON.stringify(pointer)}\n`, { encoding: "utf8", mode: 0o600 });
        renameSync(tempFile, file);
      } catch (error) {
        rmSync(tempFile, { force: true });
        throw error;
      }
      // Port only - the token is never a log field.
      logger.debug("opencode", "opencode.browser_bridge_pointer_written", { port });
      return pointer;
    },
    remove(): void {
      // Ownership-checked: two TBAi instances can share DATA_DIR, and the
      // last writer owns the pointer. Deleting a file this writer did not
      // write would strand the other instance's live plugin with no bridge.
      if (token === null || readPointerToken(file) !== token) return;
      try {
        rmSync(file, { force: true });
      } catch (error) {
        logger.warn("opencode", "opencode.browser_bridge_pointer_remove_failed", {
          errorType: error instanceof Error ? error.name : typeof error,
        });
        return;
      }
      logger.debug("opencode", "opencode.browser_bridge_pointer_removed", {});
    },
  };
}

/** The process-wide pointer writer used by the listener and shutdown path. */
export const browserBridgePointer = createBridgePointerWriter();
