/**
 * P0 spike (plan item 9): the OpenCode plugin tool path - session context and
 * conversation mapping, proven without a live OpenCode server.
 *
 * Part 1 validates the provisioned plugin fixture
 * (`tests/fixtures/opencode-plugin/spike-session-context/index.ts`) against the
 * documented V2 server-plugin shape and proves the tool executor takes its
 * identity from the executor CONTEXT, never from model-supplied input.
 *
 * Part 2 proves the mapping the browser tool will rely on: given the trusted
 * (service owner, session id) pair from backend context, resolve the TBAi
 * conversation through the existing unique DB identity
 * (`conversations.opencode_service_owner` + `opencode_session_id`,
 * `src/db/index.ts`). Unknown, subagent/child and stale session ids resolve to
 * null - there is no "active conversation" fallback.
 *
 * Both conversations in Part 2 are created through the real
 * `conversationService` in the per-file sandbox database (`tests/setup.ts`).
 */
import { describe, expect, it } from "bun:test";
import { conversationService } from "@/services/storage/conversations.ts";
import type { Conversation } from "@/types";
import spikePlugin, {
  SPIKE_PLUGIN_ID,
  SPIKE_TOOL_NAME,
  type SpikePluginContext,
  type SpikeSessionEcho,
  type SpikeToolExecuteContext,
  type SpikeToolInfo,
} from "../../fixtures/opencode-plugin/spike-session-context/index.ts";

// ---------------------------------------------------------------------------
// Part 1 - the provisioned plugin fixture
// ---------------------------------------------------------------------------

/** Runs the fixture's setup against a fake plugin context and returns its tools. */
async function registerSpikeTools(): Promise<SpikeToolInfo[]> {
  const added: SpikeToolInfo[] = [];
  const fakeCtx: SpikePluginContext = {
    options: {},
    tool: {
      transform: async (callback) => {
        callback({ add: (tool) => added.push(tool) });
        return { dispose: async () => {} };
      },
    },
  };
  await spikePlugin.setup(fakeCtx);
  return added;
}

function makeExecuteContext(
  overrides: Partial<SpikeToolExecuteContext> = {},
): SpikeToolExecuteContext {
  return {
    sessionID: "ses_trusted_context",
    agent: "build",
    messageID: "msg_trusted_context",
    id: "call_trusted_context",
    signal: new AbortController().signal,
    progress: async () => {},
    ...overrides,
  };
}

describe("P0 spike: provisioned OpenCode plugin tool", () => {
  it("exports the documented V2 server-plugin shape", () => {
    expect(spikePlugin.id).toBe(SPIKE_PLUGIN_ID);
    expect(typeof spikePlugin.id).toBe("string");
    expect(typeof spikePlugin.setup).toBe("function");
  });

  it("registers exactly one tool whose model-facing input cannot supply a session id", async () => {
    const tools = await registerSpikeTools();

    expect(tools).toHaveLength(1);
    const tool = tools[0];
    expect(tool.name).toBe(SPIKE_TOOL_NAME);
    expect(tool.description.length).toBeGreaterThan(0);
    expect(tool.input).toMatchObject({ type: "object", additionalProperties: false });
    // The model can choose neither half of the (service owner, session id) pair.
    expect(Object.keys((tool.input.properties as Record<string, unknown>) ?? {})).not.toContain(
      "sessionID",
    );
  });

  it("takes sessionID from the executor context, never from model-supplied input", async () => {
    const [tool] = await registerSpikeTools();
    const context = makeExecuteContext();

    // A malicious model call tries to spoof identity through tool arguments.
    const spoofedInput = { sessionID: "ses_model_supplied", serviceOwner: "remote:https://evil" };
    const result = await tool.execute(spoofedInput, context);
    const echo = JSON.parse(result.content) as SpikeSessionEcho;

    expect(echo.sessionID).toBe(context.sessionID);
    expect(echo.sessionID).not.toBe(spoofedInput.sessionID);
    expect(echo.agent).toBe(context.agent);
    expect(echo.messageID).toBe(context.messageID);
    expect(echo.toolCallId).toBe(context.id);
  });
});

// ---------------------------------------------------------------------------
// Part 2 - (service owner, session id) -> conversation mapping
// ---------------------------------------------------------------------------

/** What the backend knows for certain when a plugin tool executes. */
interface TrustedToolCallOrigin {
  readonly serviceOwner: string;
  readonly sessionId: string;
}

/**
 * The spike's mapping seam: the service owner comes from the managed server's
 * configured owner (trusted backend context) and the session id from the
 * plugin executor context. There is deliberately no third input - nothing to
 * fall back to.
 */
async function resolveConversationForToolCall(
  origin: TrustedToolCallOrigin,
): Promise<Conversation | null> {
  if (!origin.sessionId) return null;
  return conversationService.findByOpenCodeSession(origin.serviceOwner, origin.sessionId);
}

let sequence = 0;
/** A unique OpenCode session id per scenario, so shared sandbox rows never collide. */
function uniqueSessionId(label: string): string {
  sequence += 1;
  return `ses_spike_${label}_${Date.now()}_${sequence}`;
}

const REMOTE_OWNER = "remote:https://opencode.example";

async function createOpenCodeConversation(
  sessionId: string,
  serviceOwner: string,
  extra: { opencodeImported?: boolean } = {},
): Promise<Conversation> {
  return conversationService.create({
    title: `spike ${sessionId}`,
    providerId: "",
    workspaceMode: "simple",
    engine: "opencode",
    opencodeSessionId: sessionId,
    opencodeServiceOwner: serviceOwner,
    ...extra,
  });
}

describe("P0 spike: OpenCode tool-call session mapping", () => {
  it("resolves two conversations with distinct (owner, session) pairs to the right rows", async () => {
    const localSession = uniqueSessionId("pair_local");
    const remoteSession = uniqueSessionId("pair_remote");
    const localConv = await createOpenCodeConversation(localSession, "local");
    const remoteConv = await createOpenCodeConversation(remoteSession, REMOTE_OWNER);

    const resolvedLocal = await resolveConversationForToolCall({
      serviceOwner: "local",
      sessionId: localSession,
    });
    const resolvedRemote = await resolveConversationForToolCall({
      serviceOwner: REMOTE_OWNER,
      sessionId: remoteSession,
    });

    expect(resolvedLocal?.id).toBe(localConv.id);
    expect(resolvedRemote?.id).toBe(remoteConv.id);
    expect(resolvedLocal?.id).not.toBe(resolvedRemote?.id);
  });

  it("resolves the same session id per service owner instead of guessing", async () => {
    const sharedSession = uniqueSessionId("shared");
    const localConv = await createOpenCodeConversation(sharedSession, "local");
    const remoteConv = await createOpenCodeConversation(sharedSession, REMOTE_OWNER);

    expect(
      (await resolveConversationForToolCall({ serviceOwner: "local", sessionId: sharedSession }))
        ?.id,
    ).toBe(localConv.id);
    expect(
      (
        await resolveConversationForToolCall({
          serviceOwner: REMOTE_OWNER,
          sessionId: sharedSession,
        })
      )?.id,
    ).toBe(remoteConv.id);
  });

  it("refuses an unknown session id even when an active conversation exists", async () => {
    const knownSession = uniqueSessionId("active");
    const activeConversation = await createOpenCodeConversation(knownSession, "local");
    // The UI's active chat - the wrong thing to fall back to.
    const activeConversationId: string = activeConversation.id;

    const resolved = await resolveConversationForToolCall({
      serviceOwner: "local",
      sessionId: uniqueSessionId("unknown"),
    });

    expect(resolved).toBeNull();
    expect(resolved?.id).not.toBe(activeConversationId);
  });

  it("refuses a subagent/child session id instead of returning its parent conversation", async () => {
    const parentSession = uniqueSessionId("parent");
    const parentConv = await createOpenCodeConversation(parentSession, "local");
    // A child session is a different OpenCode session with its own id; TBAi
    // stores only the top-level session id on the conversation row.
    const childSession = `${parentSession}_child`;

    const resolved = await resolveConversationForToolCall({
      serviceOwner: "local",
      sessionId: childSession,
    });

    expect(resolved).toBeNull();
    expect(resolved?.id).not.toBe(parentConv.id);
  });

  it("refuses a stale session id after the conversation is rebound", async () => {
    const staleSession = uniqueSessionId("stale");
    const freshSession = uniqueSessionId("fresh");
    const conv = await createOpenCodeConversation(staleSession, "local");
    await conversationService.update(conv.id, { opencodeSessionId: freshSession });

    expect(
      (await resolveConversationForToolCall({ serviceOwner: "local", sessionId: staleSession }))
        ?.id,
    ).toBeUndefined();
    expect(
      (await resolveConversationForToolCall({ serviceOwner: "local", sessionId: freshSession }))
        ?.id,
    ).toBe(conv.id);
  });

  it("refuses a session id presented under the wrong service owner", async () => {
    const session = uniqueSessionId("owner_check");
    await createOpenCodeConversation(session, "local");

    const resolved = await resolveConversationForToolCall({
      serviceOwner: REMOTE_OWNER,
      sessionId: session,
    });

    expect(resolved).toBeNull();
  });

  it("resolves an imported session to its own conversation", async () => {
    const importedSession = uniqueSessionId("imported");
    const regularSession = uniqueSessionId("regular");
    await createOpenCodeConversation(regularSession, "local");
    const importedConv = await createOpenCodeConversation(importedSession, "local", {
      opencodeImported: true,
    });

    const resolved = await resolveConversationForToolCall({
      serviceOwner: "local",
      sessionId: importedSession,
    });

    expect(resolved?.id).toBe(importedConv.id);
    expect(resolved?.opencodeImported).toBe(true);
  });

  it("cannot store two conversations for the same (owner, session) pair", async () => {
    const session = uniqueSessionId("duplicate");
    await createOpenCodeConversation(session, "local");

    let message = "";
    try {
      await createOpenCodeConversation(session, "local");
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    // The partial unique index in src/db/index.ts is what makes the mapping
    // unambiguous: one row per canonical (owner, session) identity.
    expect(message).toContain("UNIQUE");
  });
});
