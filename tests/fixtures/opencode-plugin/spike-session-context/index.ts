/**
 * P0 spike fixture: a TBAi-provisioned OpenCode V2 server plugin that registers
 * ONE tool whose executor echoes the session context it was handed.
 *
 * Why this file does not import `@opencode/plugin`: that SDK package is not a
 * TBAi dependency, so importing it here would be an undeclared transitive
 * dependency and would fail both `bun test` and `bun run typecheck`. The
 * documented V2 shape is declared structurally below instead, and
 * `tests/integration/opencode/plugin-session-mapping.spike.test.ts` validates
 * this default export against it.
 *
 * Documented contract this mirrors (https://opencode.ai/docs/build/plugins/server):
 *
 *   export default Plugin.define({ id, async setup(ctx) { ... } })
 *   ctx.tool.transform((editor) => editor.add({ name, description, input, execute }))
 *   execute(input, context)   // context carries sessionID, agent, messageID, id, signal
 *
 * The directory form is deliberate: OpenCode skips a configured path that is a
 * single file, so a provisioned plugin must be a directory with an `index.ts`.
 */
import { appendFileSync } from "node:fs";

/** The tool-execute context fields the official V2 docs use. */
export interface SpikeToolExecuteContext {
  /** The OpenCode session that invoked the tool - the trusted origin. */
  readonly sessionID: string;
  /** The agent that invoked the tool. */
  readonly agent: string;
  /** The assistant message owning the tool call. */
  readonly messageID: string;
  /** The tool call id. */
  readonly id: string;
  /** Aborted when the session stops. */
  readonly signal: AbortSignal;
  /** Streams progress for the running tool call. */
  progress(update: { readonly status?: string }): Promise<void>;
}

/** Result shape the docs show for a tool executor. */
export interface SpikeToolResult {
  readonly content: string;
}

/** The subset of a registered tool definition the spike exercises. */
export interface SpikeToolInfo {
  name: string;
  description: string;
  input: Record<string, unknown>;
  options?: Record<string, unknown>;
  execute(input: unknown, context: SpikeToolExecuteContext): Promise<SpikeToolResult>;
}

/** The synchronous transform editor passed to `ctx.tool.transform`. */
export interface SpikeToolEditor {
  add(tool: SpikeToolInfo): void;
}

/** The plugin context fields the spike exercises. */
export interface SpikePluginContext {
  readonly options: Record<string, unknown>;
  tool: {
    transform(callback: (editor: SpikeToolEditor) => void): Promise<unknown>;
  };
}

/** The default-export shape of a V2 server plugin. */
export interface SpikePluginDefinition {
  readonly id: string;
  setup(ctx: SpikePluginContext): void | (() => void) | Promise<(() => void) | undefined>;
}

export const SPIKE_PLUGIN_ID = "tbai.spike.session-context";
export const SPIKE_TOOL_NAME = "tbai_session_context";

/** What the executor echoes: context values only, never model-supplied input. */
export interface SpikeSessionEcho {
  readonly sessionID: string;
  readonly agent: string;
  readonly messageID: string;
  readonly toolCallId: string;
}

/**
 * Spike-only probe: when `TBAI_SPIKE_PLUGIN_MARKER` names a file, setup appends
 * a line so a live `opencode serve` run can show how far initialization got -
 * `opencode plugin list` prints nothing for local plugins. Unset (the
 * unit-test path), it does nothing.
 */
function recordSetupMarker(phase: "setup-enter" | "setup-registered"): void {
  const marker = process.env.TBAI_SPIKE_PLUGIN_MARKER;
  if (!marker) return;
  appendFileSync(marker, `${phase} ${SPIKE_PLUGIN_ID} ${SPIKE_TOOL_NAME}\n`, "utf8");
}

const plugin: SpikePluginDefinition = {
  id: SPIKE_PLUGIN_ID,
  async setup(ctx) {
    recordSetupMarker("setup-enter");
    await ctx.tool.transform((editor) => {
      editor.add({
        name: SPIKE_TOOL_NAME,
        description: "P0 spike: echo the OpenCode session context the executor received.",
        // No session identity in the input schema: the model supplies neither
        // half of the (service owner, session id) pair.
        input: {
          type: "object",
          properties: {},
          required: [],
          additionalProperties: false,
        },
        execute: async (_input, context) => {
          const echo: SpikeSessionEcho = {
            sessionID: context.sessionID,
            agent: context.agent,
            messageID: context.messageID,
            toolCallId: context.id,
          };
          return { content: JSON.stringify(echo) };
        },
      });
    });
    recordSetupMarker("setup-registered");
    return undefined;
  },
};

export default plugin;
