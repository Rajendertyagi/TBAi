import { z } from "zod";

/**
 * Message metadata is intentionally opaque to the Direct route. The runtime
 * owns its shape; the server only needs to ensure it is a JSON object before
 * handing it to the AI SDK validator.
 */
export const chatMessageMetadataSchema = z.record(z.string(), z.unknown()).optional();

export const reasoningCapabilitySchema = z.object({
  support: z.enum(["supported", "unsupported", "unknown"]),
  levels: z.array(z.string().min(1).max(200)).optional(),
});

export const modelCapabilitiesSchema = z.object({
  reasoning: reasoningCapabilitySchema,
});

/**
 * Provenance of a numeric model limit (R1). Only the two states a writer can
 * actually produce are accepted — `conservative_default` and `unknown` are
 * resolver outputs, not facts about a model, so persisting them would assert
 * something no source said.
 */
export const contextWindowSourceSchema = z.enum([
  "provider_reported",
  "configured",
  "model_catalog",
]);

export const modelOptionSchema = z.object({
  id: z.string().min(1).max(200),
  label: z.string().max(200).optional(),
  provider: z.string().min(1).max(40),
  contextWindow: z.number().int().positive().optional(),
  contextWindowSource: contextWindowSourceSchema.optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  maxOutputTokensSource: contextWindowSourceSchema.optional(),
  /**
   * Discovery freshness. Validated as a plausible epoch so a corrupt value is
   * rejected at the boundary rather than being read later as "fresh".
   */
  discoveredAt: z.number().int().nonnegative().optional(),
  capabilities: modelCapabilitiesSchema.optional(),
});

/**
 * Direct `/api/chat` request envelope.
 *
 * `AssistantChatTransport` owns the envelope, while AI SDK v7 owns UI-message
 * internals. Keep the transport fields explicit here; the route validates the
 * actual messages with `safeValidateUIMessages` after the Direct engine guard.
 * Client model-policy/tool directives are rejected rather than silently ignored.
 */
export const chatRequestSchema = z
  .object({
    id: z.string().max(200).optional(),
    providerId: z.string().max(200).optional(),
    model: z.string().max(200).optional(),
    reasoningLevel: z.enum(["off", "low", "medium", "high"]).optional(),
    // Full GenUI catalog for this turn (the Direct toggle). The compact cheat
    // sheet is always added; absent/false keeps only that Tier-1 text.
    genui: z.boolean().optional(),
    messages: z.array(z.unknown()).min(1, "messages are required"),
    trigger: z.enum(["submit-message", "regenerate-message"]).optional(),
    messageId: z.string().max(200).optional(),
    metadata: z.unknown().optional(),
    // These fields are emitted by AssistantChatTransport as empty placeholders.
    // Non-empty values are rejected because the Direct server owns policy/tools.
    system: z.unknown().optional(),
    tools: z.unknown().optional(),
    callSettings: z.unknown().optional(),
    config: z.unknown().optional(),
  })
  .strict();

export const providerCreateSchema = z.object({
  name: z.string().min(1).max(120),
  type: z.enum(["openai", "anthropic", "google", "ollama", "custom"]),
  endpoint: z.string().url().optional().or(z.literal("")).nullable(),
  apiKey: z.string().max(2000).optional().nullable(),
  model: z.string().min(1).max(200),
  models: z.array(modelOptionSchema).optional(),
  thinking: z.enum(["off", "low", "medium", "high"]).optional(),
  apiProtocol: z.enum(["responses", "chat-completions"]).optional(),
});

export const providerUpdateSchema = providerCreateSchema.partial();

// The test endpoint accepts the same shape as a create, plus an optional `id`
// to reference an already-configured provider whose stored credential should be
// reused for the connection check. `model` is optional: when omitted the route
// resolves one via discovery so a key can be validated before a model is chosen.
export const providerTestSchema = providerCreateSchema.extend({
  id: z.string().optional(),
  model: z.string().max(200).optional(),
});

// Model discovery accepts connection details (reusing a saved credential via
// `id` when no inline apiKey is supplied). The `model` field is not required
// for discovery.
export const providerDiscoverSchema = z.object({
  id: z.string().optional(),
  type: z.enum(["openai", "anthropic", "google", "ollama", "custom"]),
  endpoint: z.string().url().optional().or(z.literal("")).nullable(),
  apiKey: z.string().max(2000).optional().nullable(),
});

export type ProviderTest = z.infer<typeof providerTestSchema>;

// Application memory (Phase 5).
//
// Phase 5 Part 3 audit found these routes accepted `body.content || ""` verbatim,
// so an empty, missing, or non-string body silently produced an empty memory.
// These schemas make a malformed payload a 400 instead.
//
// `MEMORY_CONTENT_MAX` bounds what can be STORED. It is deliberately larger than
// the 4 000-character delivery cap in `context/memory/contract.ts`: storage is
// the user's own text and is never truncated, while the model-visible rendering
// is bounded at delivery time. Two different concerns, two different bounds.
const MEMORY_CONTENT_MAX = 20_000;

/**
 * `.trim()` before `min(1)` so whitespace-only content is rejected.
 *
 * `z.string().min(1)` alone accepts `"   "`, which is exactly the class of
 * malformed payload the old `body.content || ""` route silently accepted: a
 * memory that stores nothing and can never be rendered. The transform is
 * applied first, so what is validated — and what is stored — is the trimmed text.
 */
const memoryContent = z.string().trim().min(1).max(MEMORY_CONTENT_MAX);

export const memoryCreateSchema = z.object({
  content: memoryContent,
});
export type MemoryCreate = z.infer<typeof memoryCreateSchema>;

export const memoryUpdateSchema = z.object({
  // At least one field, so an empty PATCH is rejected rather than silently
  // bumping `updatedAt` on an unchanged row.
  content: memoryContent,
});
export type MemoryUpdate = z.infer<typeof memoryUpdateSchema>;

/** Trimmed too: a whitespace id is not a valid identifier. */
export const memoryIdSchema = z.string().trim().min(1).max(200);

/**
 * The id shape shared by every conversation-scoped request body. Declared once
 * so a limit change cannot drift between the routes that accept these ids.
 */
const identifierSchema = z.string().min(1).max(200);

/** OpenCode session id: an opaque server-side identity, same limits as a conversation id. */
export const openCodeSessionIdSchema = identifierSchema;

/**
 * `WorkspaceRef` at the Hono boundary: a workspace named by IDENTITY only.
 *
 * The type itself is shared with the frontend (`src/shared/workspaceRef.ts`);
 * this schema is the wire contract. Both variants are strict, so an unknown
 * key (a client-supplied `path`, a stray id from the other variant) is a 400
 * rather than silently stripped - a scope is never widened by extra input.
 */
export const workspaceRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("project"), folderId: identifierSchema }).strict(),
  z.object({ kind: z.literal("conversation"), conversationId: identifierSchema }).strict(),
]);
export type WorkspaceRefPayload = z.infer<typeof workspaceRefSchema>;

/** `GET /api/workbench/scope` query - the conversation whose scope to resolve. */
export const workbenchScopeQuerySchema = z.object({
  conversationId: identifierSchema,
});
export type WorkbenchScopeQuery = z.infer<typeof workbenchScopeQuerySchema>;

/** `POST /api/workbench/root` body - the ref whose root to resolve server-side. */
export const workbenchRootBodySchema = z.object({
  ref: workspaceRefSchema,
});
export type WorkbenchRootBody = z.infer<typeof workbenchRootBodySchema>;

/**
 * `GET /api/workbench/screenshots/:id` param - an opaque screenshot identity.
 * Only the shape is validated here; whether the id is live is the media
 * store's answer (an unknown or expired id is the same 404).
 */
export const workbenchScreenshotIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
export type WorkbenchScreenshotId = z.infer<typeof workbenchScreenshotIdSchema>;

// ---------------------------------------------------------------------------
// Browser workbench control (`/api/workbench/browser/*`)
//
// Every input is identity, never a path: a stable scope key or a
// `WorkspaceRef`, a CDP `targetId`, a bounded label/URL, a viewport number or
// a colour scheme. The server resolves the scope root itself (read-only) and
// never accepts a session name, upstream port or host path from the client.
// ---------------------------------------------------------------------------

/** Longest scope key: `project:`/`conversation:` plus a 200-char id. */
const WORKBENCH_SCOPE_KEY_MAX = 260;

/** Sanity bound for a viewport request; the service clamps to the real range. */
const BROWSER_VIEWPORT_INPUT_MAX = 10_000;

/** Longest accepted navigation URL. */
const BROWSER_URL_MAX = 2048;

/**
 * `scopeKey` query value: the stable `project:<folderId>` /
 * `conversation:<conversationId>` key, decoded back to its `WorkspaceRef`.
 * It is an identity string, never a path; the id is everything after the
 * first colon so an id containing `:` still round-trips.
 */
export const workbenchScopeKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(WORKBENCH_SCOPE_KEY_MAX)
  .regex(/^(?:project|conversation):.+$/, "invalid scope key")
  .transform((key): WorkspaceRefPayload => {
    if (key.startsWith("project:")) {
      return { kind: "project", folderId: key.slice("project:".length) };
    }
    return { kind: "conversation", conversationId: key.slice("conversation:".length) };
  });
export type WorkbenchScopeKey = z.infer<typeof workbenchScopeKeySchema>;

/** `GET /api/workbench/browser/*` query - which scope the request belongs to. */
export const workbenchBrowserScopeQuerySchema = z.object({
  scopeKey: workbenchScopeKeySchema,
});
export type WorkbenchBrowserScopeQuery = z.infer<typeof workbenchBrowserScopeQuerySchema>;

/**
 * A tab reference from the client. Only the stable CDP `targetId` is accepted:
 * the ephemeral `t<N>` selector and CLI labels are never identity.
 */
export const browserTabTargetIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._-]+$/);

/** A CLI tab label: the vendor's documented shape. */
export const browserTabLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_-]*$/);

/** A navigation target before URL policy: bounded text, strict http(s) later. */
export const browserNavigationUrlSchema = z.string().trim().min(1).max(BROWSER_URL_MAX);

/** Shared body of the scope-only control routes (back/forward/cookies/html). */
export const workbenchBrowserRefBodySchema = z.object({ ref: workspaceRefSchema }).strict();
export type WorkbenchBrowserRefBody = z.infer<typeof workbenchBrowserRefBodySchema>;

/** `POST /api/workbench/browser/tabs` - open a tab, optionally navigated. */
export const workbenchBrowserNewTabBodySchema = z
  .object({
    ref: workspaceRefSchema,
    url: browserNavigationUrlSchema.optional(),
    label: browserTabLabelSchema.optional(),
  })
  .strict();
export type WorkbenchBrowserNewTabBody = z.infer<typeof workbenchBrowserNewTabBodySchema>;

/** `POST /api/workbench/browser/tabs/select|close` - address one tab. */
export const workbenchBrowserTargetBodySchema = z
  .object({
    ref: workspaceRefSchema,
    targetId: browserTabTargetIdSchema,
  })
  .strict();
export type WorkbenchBrowserTargetBody = z.infer<typeof workbenchBrowserTargetBodySchema>;

/** `POST /api/workbench/browser/navigate` - navigate the active tab. */
export const workbenchBrowserNavigateBodySchema = z
  .object({
    ref: workspaceRefSchema,
    url: browserNavigationUrlSchema,
  })
  .strict();
export type WorkbenchBrowserNavigateBody = z.infer<typeof workbenchBrowserNavigateBodySchema>;

/** `POST /api/workbench/browser/reload` - plain or hard reload. */
export const workbenchBrowserReloadBodySchema = z
  .object({
    ref: workspaceRefSchema,
    hard: z.boolean().optional(),
  })
  .strict();
export type WorkbenchBrowserReloadBody = z.infer<typeof workbenchBrowserReloadBodySchema>;

/** `POST /api/workbench/browser/viewport` - clamped by the service. */
export const workbenchBrowserViewportBodySchema = z
  .object({
    ref: workspaceRefSchema,
    width: z.number().int().min(1).max(BROWSER_VIEWPORT_INPUT_MAX),
    height: z.number().int().min(1).max(BROWSER_VIEWPORT_INPUT_MAX),
  })
  .strict();
export type WorkbenchBrowserViewportBody = z.infer<typeof workbenchBrowserViewportBodySchema>;

/** `POST /api/workbench/browser/media` - emulate a colour scheme. */
export const workbenchBrowserMediaBodySchema = z
  .object({
    ref: workspaceRefSchema,
    colorScheme: z.enum(["light", "dark"]),
  })
  .strict();
export type WorkbenchBrowserMediaBody = z.infer<typeof workbenchBrowserMediaBodySchema>;

// ---------------------------------------------------------------------------
// Artifact transpile (`/api/workbench/artifacts/*`)
// ---------------------------------------------------------------------------

/**
 * Longest artifact source the transpile endpoint compiles (characters).
 *
 * It mirrors the frontend's `ARTIFACT_SRCDOC_MAX_CHARS` in
 * `web/src/features/right-panel/artifact/limits.ts`: the same document that
 * may execute in the sandbox is the one that may be compiled for it, so the
 * two bounds must not drift apart (a unit test pins them together).
 */
export const ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS = 512_000;

/**
 * `POST /api/workbench/artifacts/transpile` body - one COMPLETE artifact
 * source, never a streaming fence (the frontend only asks once a fence has
 * finished). `language` selects the fence loader; the default is TSX.
 */
export const workbenchArtifactTranspileBodySchema = z
  .object({
    code: z.string().min(1).max(ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS),
    language: z.enum(["tsx", "jsx"]).optional(),
  })
  .strict();
export type WorkbenchArtifactTranspileBody = z.infer<typeof workbenchArtifactTranspileBodySchema>;

/**
 * `POST /api/opencode/session/activity` body. The pair is checked against the
 * conversation row before any OpenCode request, so a caller cannot probe a
 * session it does not own.
 */
export const openCodeSessionActivitySchema = z.object({
  conversationId: identifierSchema,
  sessionId: openCodeSessionIdSchema,
});
export type OpenCodeSessionActivityRequest = z.infer<typeof openCodeSessionActivitySchema>;

// Conversation persistence (assistant-ui RemoteThreadListAdapter)
export const conversationCreateSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    providerId: z.string().optional().nullable(),
    modelId: z.string().max(200).optional().nullable(),
    reasoningLevel: z.enum(["off", "low", "medium", "high"]).optional().nullable(),
    systemPrompt: z.string().optional(),
    // Two-mode workspace model (codeg-aligned). Simple Chat = disposable per-
    // conversation workspace; Project Chat = attached to a registered folder.
    workspaceMode: z.enum(["simple", "project"]).optional().default("simple"),
    workspaceFolderId: z.string().min(1).max(200).optional().nullable(),
    // OpenCode session id for Code mode (set by the backend, accepted on create/update).
    opencodeSessionId: openCodeSessionIdSchema.optional().nullable(),
    // Engine selection + OpenCode agent/model chosen at creation (unified picker).
    engine: z.enum(["direct", "opencode"]).optional(),
    opencodeAgent: z.string().min(1).max(200).optional().nullable(),
    opencodeModel: z.string().min(1).max(200).optional().nullable(),
    opencodeVariant: z.string().min(1).max(100).optional().nullable(),
    // Idempotency identity for draft materialization (Phase 4): the client
    // generates one key per draft and replays it on retry, so a create that
    // committed but whose response was lost resolves to the same conversation
    // instead of minting a duplicate row. Opaque to the server otherwise.
    clientRequestId: z.string().min(1).max(200).optional(),
    // Per-conversation Auto Approval shield (Phase 6D-B). Strictly boolean; a
    // malformed or absent value must not arm Auto.
    opencodeAutoApprove: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.workspaceMode === "project" && !value.workspaceFolderId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "workspaceFolderId is required for project chats",
      });
    }
  });

export const conversationUpdateSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  // PATCH contract (Phase 2: conversation config persistence contract):
  // omitted = leave unchanged; explicit null = clear to NULL; value = set.
  // providerId accepts explicit null so a conversation-level override can be
  // cleared back to "no explicit configuration" (global fallback applies).
  providerId: z.string().optional().nullable(),
  modelId: z.string().max(200).optional().nullable(),
  reasoningLevel: z.enum(["off", "low", "medium", "high"]).optional().nullable(),
  status: z.enum(["regular", "archived"]).optional(),
  systemPrompt: z.string().optional(),
  titleSource: z.enum(["auto", "user"]).optional(),
  workspaceMode: z.enum(["simple", "project"]).optional(),
  workspaceFolderId: z.string().min(1).max(200).optional().nullable(),
  opencodeSessionId: openCodeSessionIdSchema.optional().nullable(),
  engine: z.enum(["direct", "opencode"]).optional(),
  opencodeAgent: z.string().min(1).max(200).optional().nullable(),
  opencodeModel: z.string().min(1).max(200).optional().nullable(),
  opencodeVariant: z.string().min(1).max(100).optional().nullable(),
  opencodeAutoApprove: z.boolean().optional(),
});

/**
 * `POST /api/conversations/reconcile` body — the client asks "which of these
 * exact ids still exist?".
 *
 * The id list is the whole contract: the answer set is driven by the request, so
 * an id reported as `gone` is proven missing rather than merely absent from a
 * filtered page. The array is capped (500) to bound request size, matching the
 * `limit` ceiling the conversations list already uses; `.min(1)` keeps an empty
 * reconciliation from being a request that can never carry information (the
 * client skips it entirely).
 */
export const conversationReconcileSchema = z.object({
  ids: z.array(z.string().min(1).max(200)).min(1).max(500),
});

/**
 * `GET /api/conversations` query envelope.
 *
 * `workspaceMode` / `folderId` are the sidebar's SCOPE params, and they are
 * deliberately separate from `search` so the two compose as AND-ed SQL clauses
 * instead of a client-side filter:
 *
 *   - absent          -> no scope clause (every conversation)
 *   - `simple`        -> non-folder chats (the sidebar "Chats" section)
 *   - `folderId=<id>` -> that folder's project chats (one sidebar folder)
 *
 * `workspaceMode` - never `workspace_folder_id IS NULL` - is the discriminator
 * because EVERY conversation carries a folder id: simple chats are bound to an
 * auto-created hidden `kind='chat'` folder at creation (see
 * `storage.create`), so a NULL test would match nothing.
 *
 * A `folderId` filter always pins `workspace_mode = 'project'` in SQL (mirroring
 * the membership subquery in `folders.ts`) so a hidden chat folder can never be
 * addressed as a project folder. `workspaceMode: "simple"` combined with a
 * `folderId` is therefore a contradiction and is rejected here rather than
 * silently resolved downstream.
 *
 * `status` accepts the query-only sentinel `"all"` (meaning: no status clause).
 * The assistant-ui thread-list adapter requests `status=all` and splits regular
 * from archived itself, so the sentinel is part of the contract and is declared
 * here instead of depending on an unknown value being silently dropped.
 */
export const conversationsListQuerySchema = z
  .object({
    status: z.enum(["regular", "archived", "all"]).default("all"),
    search: z.string().max(256).optional(),
    /** Newest-first key: `updated` = last activity, `created` = creation. */
    order: z.enum(["created", "updated"]).default("updated"),
    workspaceMode: z.enum(["simple", "project"]).optional(),
    folderId: z.string().min(1).max(200).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .superRefine((value, ctx) => {
    if (value.folderId !== undefined && value.workspaceMode === "simple") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "folderId cannot be combined with workspaceMode=simple",
      });
    }
  });

// A persisted message entry in the runtime's storage format (produced by the
// ThreadHistoryAdapter's `withFormat` adapter). The `content` field is an opaque
// serialized object we store verbatim; we validate only the envelope.
export const storedMessageSchema = z
  .object({
    id: z.string().min(1),
    parent_id: z.string().nullable().optional(),
    format: z.string().min(1),
    content: z.any(),
  })
  .passthrough();

// Durable Direct-run status (Phase 3). Exactly one selector is required:
// `streamId` for a caller that already holds a resumable id, `conversationId` for
// the durable form the UI actually uses — "what became of the last thing I asked
// in this conversation?" — which needs no client-held pointer and so survives both
// a transport-cleared pointer and an app restart.
export const streamStatusQuerySchema = z
  .object({
    streamId: z.string().min(1).max(256).optional(),
    conversationId: z.string().min(1).max(64).optional(),
  })
  .refine((query) => Boolean(query.streamId) !== Boolean(query.conversationId), {
    message: "provide exactly one of streamId or conversationId",
  });

export const messageUpsertSchema = z.object({
  message: storedMessageSchema,
});

/**
 * Query for a bounded history window (P2).
 *
 * `direction` selects the walk: `older` walks back from `anchorId` toward the
 * root, `newer` walks down from the authoritative tip toward the anchor. A null
 * `anchorId` means "start at the tip", which is what an initial load asks for.
 * `limit` is a message count, not a page size — the server returns the window it
 * can prove, plus the boundaries the client needs to decide the next move.
 */
export const messageWindowQuerySchema = z.object({
  direction: z.enum(["older", "newer"]).default("older"),
  anchorId: z.string().min(1).max(256).nullable().default(null),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

// Agentic tool request bodies (server-executed in the workspace sandbox)
export const toolReadSchema = z.object({
  path: z.string().min(1).max(4096),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(100000).optional(),
});

export const toolWriteSchema = z.object({
  path: z.string().min(1).max(4096),
  content: z.string().max(5_000_000),
});

export const toolEditSchema = z.object({
  path: z.string().min(1).max(4096),
  oldText: z.string().min(1).max(10000),
  newText: z.string().max(10000),
  replaceAll: z.boolean().optional(),
});

export const toolBashSchema = z.object({
  command: z.string().min(1).max(10000),
  cwd: z.string().max(4096).optional(),
});

export const toolListSchema = z.object({
  path: z.string().min(1).max(4096).optional(),
});

export const toolSearchSchema = z.object({
  query: z.string().min(1).max(500),
  path: z.string().min(1).max(4096).optional(),
  maxResults: z.number().int().min(1).max(200).optional(),
});

export const toolStatSchema = z.object({
  path: z.string().min(1).max(4096),
});

export const toolDeleteSchema = z.object({
  path: z.string().min(1).max(4096),
});

export const toolKillSchema = z.object({
  pid: z.number().int().min(1),
});

// One-shot outside-workspace authorization (chat approval flow). Both bodies
// name the conversation, tool, and requested path; the server resolves and
// canonicalizes everything itself — the client never supplies a resolved path.
export const outsideCheckSchema = z.object({
  conversationId: z.string().min(1).max(200),
  tool: z.string().min(1).max(64),
  path: z.string().min(1).max(4096),
});

export const outsideGrantSchema = z.object({
  conversationId: z.string().min(1).max(200),
  tool: z.string().min(1).max(64),
  path: z.string().min(1).max(4096),
});

// One-shot granted execution for ungated read tools: full args travel so the
// server can re-validate (per-tool schema) and execute exactly once inline.
// Only the read tools below are admitted; destructive tools keep the gate flow.
export const outsideRunGrantedSchema = z.object({
  conversationId: z.string().min(1).max(200),
  tool: z.enum(["read_file", "list_dir", "search_files", "file_info"]),
  args: z.unknown(),
});

// ---- Todo tool (per-conversation durable notepad) ----
export const todoActionSchema = z.enum(["add", "list", "update", "toggle", "remove", "clear"]);
export const todoFilterSchema = z.enum(["all", "active", "done"]);

export const todoSchema = z
  .object({
    action: todoActionSchema,
    id: z.string().min(1).max(200).optional(),
    text: z.string().min(1).max(2000).optional(),
    done: z.boolean().optional(),
    filter: todoFilterSchema.optional(),
  })
  .superRefine((value, ctx) => {
    const require = (condition: unknown, message: string) => {
      if (!condition) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    };
    switch (value.action) {
      case "add":
        require(value.text, "text is required for add");
        break;
      case "update":
      case "toggle":
      case "remove":
        require(value.id, "id is required for this action");
        break;
      case "list":
      case "clear":
        break;
    }
  });

// ---- Browser tools (native agent-browser CLI, no MCP) ----
// Read/navigation operations run without approval.
export const browserReadActionSchema = z.enum(["open", "snapshot", "get", "screenshot", "extract"]);

export const browserReadSchema = z
  .object({
    action: browserReadActionSchema,
    url: z.string().min(1).max(4096).optional(),
    prompt: z.string().min(1).max(5000).optional(),
  })
  .superRefine((value, ctx) => {
    const require = (condition: unknown, message: string) => {
      if (!condition) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    };
    if (value.action === "open") require(value.url, "url is required for open");
    if (value.action === "extract") require(value.prompt, "prompt is required for extract");
  });

// Interactive operations require user approval (toolApproval gate).
export const browserActionSchema = z.enum(["click", "fill", "press", "act"]);

export const browserActionSchemaFull = z
  .object({
    action: browserActionSchema,
    ref: z.string().min(1).max(200).optional(),
    text: z.string().max(10000).optional(),
    key: z.string().min(1).max(50).optional(),
    prompt: z.string().min(1).max(5000).optional(),
  })
  .superRefine((value, ctx) => {
    const require = (condition: unknown, message: string) => {
      if (!condition) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    };
    switch (value.action) {
      case "click":
        require(value.ref, "ref is required for click");
        break;
      case "fill":
        require(value.ref, "ref is required for fill");
        require(value.text, "text is required for fill");
        break;
      case "press":
        require(value.key, "key is required for press");
        break;
      case "act":
        require(value.prompt, "prompt is required for act");
        break;
    }
  });

export type ToolRead = z.infer<typeof toolReadSchema>;
export type ToolWrite = z.infer<typeof toolWriteSchema>;
export type ToolEdit = z.infer<typeof toolEditSchema>;
export type ToolBash = z.infer<typeof toolBashSchema>;
export type ToolList = z.infer<typeof toolListSchema>;
export type ToolSearch = z.infer<typeof toolSearchSchema>;
export type ToolStat = z.infer<typeof toolStatSchema>;
export type ToolDelete = z.infer<typeof toolDeleteSchema>;
export type ToolKill = z.infer<typeof toolKillSchema>;

// ---- MCP server configuration (generic MCP client) ----
export const mcpServerCreateSchema = z.object({
  name: z.string().min(1).max(120),
  transport: z.enum(["stdio", "http", "sse"]),
  command: z.string().min(1).max(2000).optional().nullable(),
  args: z.array(z.string().max(2000)).max(100).optional().nullable(),
  url: z.string().min(1).max(2000).optional().nullable(),
  env: z.record(z.string(), z.string()).optional().nullable(),
  headers: z.record(z.string(), z.string()).optional().nullable(),
  authType: z.enum(["none", "bearer", "basic", "oauth"]).default("none"),
  authToken: z.string().max(5000).optional().nullable(),
  roots: z.array(z.string().max(2000)).max(50).optional().nullable(),
  disabledTools: z.array(z.string().max(200)).max(500).optional().nullable(),
  enabled: z.boolean().optional(),
  autoConnect: z.boolean().optional(),
  notes: z.string().max(2000).optional().nullable(),
});

// Update allows any subset; transport/name still validated when present.
//
// Auth token trichotomy on update: omitted (or null) preserves the stored
// credential; a non-empty string replaces it; an explicit empty string ""
// clears it (persists NULL). The UI sends "" from its "Remove auth" action.
export const mcpServerUpdateSchema = mcpServerCreateSchema.partial();

// Test accepts the same connection shape as create (no id required).
export const mcpServerTestSchema = mcpServerCreateSchema;

// Enable/disable a server (boolean flag).
export const mcpServerEnableSchema = z.object({
  enabled: z.boolean(),
});

// McpServerCreate/Test describe *input* payloads (defaults like authType apply
// at parse time), so direct object literals without authType typecheck.
export type McpServerCreate = z.input<typeof mcpServerCreateSchema>;
export type McpServerUpdate = z.input<typeof mcpServerUpdateSchema>;
export type McpServerTest = z.input<typeof mcpServerTestSchema>;

// Read a resource / get a prompt from a connected server.
export const mcpResourceReadSchema = z.object({
  uri: z.string().min(1).max(4000),
});
export const mcpPromptGetSchema = z.object({
  name: z.string().min(1).max(200),
  arguments: z.record(z.string(), z.string()).optional().nullable(),
});
export const mcpElicitResolveSchema = z.object({
  serverId: z.string().min(1),
  elicitationId: z.string().min(1),
  action: z.enum(["accept", "decline", "cancel"]),
  content: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
    .optional(),
});

export type McpResourceRead = z.infer<typeof mcpResourceReadSchema>;
export type McpPromptGet = z.infer<typeof mcpPromptGetSchema>;
export type McpElicitResolve = z.infer<typeof mcpElicitResolveSchema>;

// ---- Built-in scheduler (TBAi cron) ----
export const schedulerJobCreateSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional().nullable(),
  enabled: z.boolean().optional(),
  scheduleType: z.enum(["once", "cron"]),
  cronExpression: z.string().min(1).max(200).optional().nullable(),
  execAt: z.number().int().positive().optional().nullable(),
  timezone: z.string().min(1).max(80),
  engine: z.enum(["direct", "opencode"]).optional(),
  providerId: z.string().min(1).optional(),
  modelId: z.string().min(1).max(200).optional(),
  thinkingLevel: z.enum(["off", "low", "medium", "high"]).optional().nullable(),
  workspacePath: z.string().min(1).max(4096).optional(),
  prompt: z.string().min(1).max(100000),
  conversationPolicy: z.enum(["dedicated_thread", "existing_thread"]).optional(),
  conversationId: z.string().min(1).max(200).optional().nullable(),
  overlapPolicy: z.enum(["skip_if_running"]).optional(),
  maxRetries: z.number().int().min(0).max(10).optional(),
  retryDelaySeconds: z.number().int().min(0).max(3600).optional(),
  timeoutSeconds: z.number().int().min(10).max(7200).optional(),
  missedGraceSeconds: z.number().int().min(0).max(86400).optional(),
  opencodeSessionStrategy: z
    .enum(["fresh", "persistent", "existing_conversation"])
    .optional()
    .nullable(),
  opencodeAgent: z.string().max(200).optional().nullable(),
  opencodeModel: z.string().max(200).optional().nullable(),
  opencodeVariant: z.string().max(200).optional().nullable(),
  opencodePermissions: z.enum(["autonomous_coding", "read_only"]).optional().nullable(),
  workspaceFolderId: z.string().max(200).optional().nullable(),
});

export const schedulerJobUpdateSchema = schedulerJobCreateSchema.partial();

export const schedulerPreviewSchema = z.object({
  scheduleType: z.enum(["once", "cron"]),
  cronExpression: z.string().min(1).max(200).optional().nullable(),
  execAt: z.number().int().positive().optional().nullable(),
  timezone: z.string().min(1).max(80),
  count: z.number().int().min(1).max(10).optional(),
});

export type SchedulerJobCreate = z.infer<typeof schedulerJobCreateSchema>;
export type SchedulerJobUpdate = z.infer<typeof schedulerJobUpdateSchema>;
export type ChatRequest = z.infer<typeof chatRequestSchema>;
export type TodoArgs = z.infer<typeof todoSchema>;
export type BrowserReadArgs = z.infer<typeof browserReadSchema>;
export type BrowserActionArgs = z.infer<typeof browserActionSchemaFull>;
export type ProviderCreate = z.infer<typeof providerCreateSchema>;
export type ProviderUpdate = z.infer<typeof providerUpdateSchema>;
export type ConversationCreate = z.infer<typeof conversationCreateSchema>;
export type ConversationUpdate = z.infer<typeof conversationUpdateSchema>;
export type MessageUpsert = z.infer<typeof messageUpsertSchema>;

// ---- Scheduler AI tool: one native tool, action-dispatched (CLI-style) ----
// A single `scheduler` tool whose `action` selects the operation, mirroring a
// command with subcommands. Read operations use `.strict()` so stray write
// fields (e.g. `list` with `name`) are rejected rather than silently ignored.
// Conditional schedule rules (cron needs cronExpression, once needs execAt) are
// enforced at the union level because `discriminatedUnion` requires raw object
// members.
const schedulerCreateSchema = z.object({
  action: z.literal("create"),
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional().nullable(),
  enabled: z.boolean().optional(),
  scheduleType: z.enum(["once", "cron"]),
  cronExpression: z.string().min(1).max(200).optional().nullable(),
  execAt: z.number().int().positive().optional().nullable(),
  timezone: z.string().min(1).max(80),
  prompt: z.string().min(1).max(100000),
  providerId: z.string().min(1).max(200).optional(),
  modelId: z.string().min(1).max(200).optional(),
  reasoningLevel: z.enum(["off", "low", "medium", "high"]).optional().nullable(),
  workspacePath: z.string().min(1).max(4096).optional(),
  conversationPolicy: z.enum(["dedicated_thread", "existing_thread"]).optional(),
  conversationId: z.string().min(1).max(200).optional().nullable(),
  overlapPolicy: z.enum(["skip_if_running"]).optional(),
  maxRetries: z.number().int().min(0).max(10).optional(),
  retryDelaySeconds: z.number().int().min(0).max(3600).optional(),
  timeoutSeconds: z.number().int().min(10).max(7200).optional(),
  missedGraceSeconds: z.number().int().min(0).max(86400).optional(),
  engine: z.enum(["direct", "opencode"]).optional(),
  opencodeSessionStrategy: z
    .enum(["fresh", "persistent", "existing_conversation"])
    .optional()
    .nullable(),
  opencodeAgent: z.string().max(200).optional().nullable(),
  opencodeModel: z.string().max(200).optional().nullable(),
  opencodeVariant: z.string().max(200).optional().nullable(),
  opencodePermissions: z.enum(["autonomous_coding", "read_only"]).optional().nullable(),
  workspaceFolderId: z.string().max(200).optional().nullable(),
});

const schedulerListSchema = z
  .object({
    action: z.literal("list"),
    status: z.enum(["active", "paused", "failed", "all"]).optional(),
  })
  .strict();

const schedulerGetSchema = z
  .object({
    action: z.literal("get"),
    jobId: z.string().min(1).max(200),
  })
  .strict();

const schedulerUpdateSchema = z.object({
  action: z.literal("update"),
  jobId: z.string().min(1).max(200),
  /**
   * Pause/resume is reachable through this tool: the `update` handler forwards
   * the parsed args to the store, which owns `status`, and `list` filters on
   * it. Declaring it here makes the VALIDATED contract match what the handler
   * already does — previously `status` reached the store unvalidated, because
   * Zod strips unknown keys silently instead of rejecting them.
   */
  status: z.enum(["active", "paused", "cancelled"]).optional(),
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).optional().nullable(),
  enabled: z.boolean().optional(),
  scheduleType: z.enum(["once", "cron"]).optional(),
  cronExpression: z.string().min(1).max(200).optional().nullable(),
  execAt: z.number().int().positive().optional().nullable(),
  timezone: z.string().min(1).max(80).optional(),
  prompt: z.string().min(1).max(100000).optional(),
  providerId: z.string().min(1).max(200).optional(),
  modelId: z.string().min(1).max(200).optional(),
  reasoningLevel: z.enum(["off", "low", "medium", "high"]).optional().nullable(),
  workspacePath: z.string().min(1).max(4096).optional(),
  conversationPolicy: z.enum(["dedicated_thread", "existing_thread"]).optional(),
  conversationId: z.string().min(1).max(200).optional().nullable(),
  overlapPolicy: z.enum(["skip_if_running"]).optional(),
  maxRetries: z.number().int().min(0).max(10).optional(),
  retryDelaySeconds: z.number().int().min(0).max(3600).optional(),
  timeoutSeconds: z.number().int().min(10).max(7200).optional(),
  missedGraceSeconds: z.number().int().min(0).max(86400).optional(),
  engine: z.enum(["direct", "opencode"]).optional(),
  opencodeSessionStrategy: z
    .enum(["fresh", "persistent", "existing_conversation"])
    .optional()
    .nullable(),
  opencodeAgent: z.string().max(200).optional().nullable(),
  opencodeModel: z.string().max(200).optional().nullable(),
  opencodeVariant: z.string().max(200).optional().nullable(),
  opencodePermissions: z.enum(["autonomous_coding", "read_only"]).optional().nullable(),
  workspaceFolderId: z.string().max(200).optional().nullable(),
});

const schedulerDeleteSchema = z
  .object({
    action: z.literal("delete"),
    jobId: z.string().min(1).max(200),
  })
  .strict();

const schedulerRunNowSchema = z
  .object({
    action: z.literal("run_now"),
    jobId: z.string().min(1).max(200),
  })
  .strict();

export const schedulerSchema = z
  .discriminatedUnion("action", [
    schedulerCreateSchema,
    schedulerListSchema,
    schedulerGetSchema,
    schedulerUpdateSchema,
    schedulerDeleteSchema,
    schedulerRunNowSchema,
  ])
  .superRefine((value, ctx) => {
    if (value.action === "create" || value.action === "update") {
      if (value.scheduleType === "cron" && !value.cronExpression) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "cronExpression is required for cron schedules",
        });
      }
      if (value.scheduleType === "once" && !value.execAt) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "execAt is required for one-time schedules",
        });
      }
    }
  });

export type SchedulerArgs = z.infer<typeof schedulerSchema>;

// ---- Folders / workspace registry (codeg-aligned two-mode model) ----
// Registered project folders, their linked/allowed paths, and groups.
export const folderCreateSchema = z.object({
  // A path the user picked via the directory browser (absolute, server-scoped).
  // Trimmed first so whitespace-only input fails min(1) instead of resolving
  // to the server's working directory downstream.
  path: z.string().trim().min(1).max(4096),
  name: z.string().min(1).max(200).optional(),
  alias: z.string().min(1).max(200).optional().nullable(),
  color: z.string().max(40).optional(),
  groupId: z.string().min(1).max(200).optional().nullable(),
});

export const folderUpdateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  alias: z.string().min(1).max(200).optional().nullable(),
  color: z.string().max(40).optional(),
  groupId: z.string().min(1).max(200).optional().nullable(),
  sortOrder: z.number().int().optional(),
  isOpen: z.boolean().optional(),
});

export const folderLinkCreateSchema = z.object({
  // Name of the link inside the folder root, and the absolute target path.
  name: z.string().min(1).max(200),
  targetPath: z.string().min(1).max(4096),
});

export const folderLinkUpdateSchema = z.object({
  name: z.string().min(1).max(200),
});

export const folderGroupCreateSchema = z.object({
  name: z.string().min(1).max(200),
  color: z.string().max(40).optional(),
});

export const folderGroupUpdateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  color: z.string().max(40).optional(),
  sortOrder: z.number().int().optional(),
});

export type FolderCreate = z.infer<typeof folderCreateSchema>;
export type FolderUpdate = z.infer<typeof folderUpdateSchema>;
export type FolderLinkCreate = z.infer<typeof folderLinkCreateSchema>;
export type FolderLinkUpdate = z.infer<typeof folderLinkUpdateSchema>;
export type FolderGroupCreate = z.infer<typeof folderGroupCreateSchema>;
export type FolderGroupUpdate = z.infer<typeof folderGroupUpdateSchema>;

// Directory-browser query (server-scoped, registers arbitrary local dirs).
export const folderBrowseSchema = z.object({
  path: z.string().min(1).max(4096).optional(),
});

// ---- Quick messages (user-saved reusable snippets) ----
export const quickMessageCreateSchema = z.object({
  title: z.string().max(200).optional().nullable(),
  content: z.string().max(20000).optional().nullable(),
});

export const quickMessageUpdateSchema = z.object({
  title: z.string().max(200).optional().nullable(),
  content: z.string().max(20000).optional().nullable(),
});

export const quickMessageReorderSchema = z.object({
  ids: z.array(z.string().min(1).max(200)).max(500),
});

export type QuickMessageCreate = z.infer<typeof quickMessageCreateSchema>;
export type QuickMessageUpdate = z.infer<typeof quickMessageUpdateSchema>;
export type QuickMessageReorder = z.infer<typeof quickMessageReorderSchema>;

// ---- Runtime log settings (capture level + per-scope overrides) ----
export const logLevelSchema = z.enum(["debug", "info", "warn", "error"]);
export const logLevelFilterSchema = z.enum(["off", "debug", "info", "warn", "error"]);
// Scope paths are dot-separated idents (`ai.provider`, `mcp`); an override
// matches its scope and everything below it.
export const logScopeSchema = z
  .string()
  .regex(/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/, "Invalid scope")
  .max(128);
export const logTargetSchema = z.object({
  scope: logScopeSchema,
  level: logLevelFilterSchema,
});
export const logFileSchema = z.object({
  enabled: z.boolean(),
  maxMb: z.number().positive().max(1024).default(5),
  keepFiles: z.number().int().min(1).max(100).default(20),
  maxTotalMb: z.number().positive().max(4096).default(100),
  retentionHours: z
    .number()
    .positive()
    .max(24 * 30)
    .default(24),
});
export const logSettingsSchema = z.object({
  level: logLevelFilterSchema,
  targets: z.array(logTargetSchema).max(64).default([]),
  file: logFileSchema.optional(),
});
export const logRecentQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
  minLevel: logLevelSchema.optional(),
  search: z.string().max(256).optional(),
  from: z.coerce.number().int().positive().optional(),
  until: z.coerce.number().int().positive().optional(),
});
export const logFileNameSchema = z.string().regex(/^tbai\.log(\.\d+)?$/);

// ---- Client (browser) event ingest ----
//
// The frontend logger batches structured events and POSTs them here so browser
// lifecycle evidence lands in the SAME ring/file/UI pipeline as backend lines.
// Bounded on every axis: level is a closed enum, scope must be a registered
// scope path, `fields` is FLAT scalars only (no nested objects/arrays, so a
// payload cannot be used to smuggle a body or blow up entry size), and the
// batch is capped. Values are additionally redacted by the logger on arrival.
export const clientLogFieldValueSchema = z.union([
  z.string().max(500),
  z.number(),
  z.boolean(),
  z.null(),
]);
export const clientLogEventSchema = z.object({
  level: logLevelSchema,
  scope: logScopeSchema,
  event: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[A-Za-z0-9_.:-]+$/, "Invalid event name"),
  message: z.string().max(2000).optional(),
  /** Client epoch ms — the ordering key across the browser/backend boundary. */
  ts: z.number().int().nonnegative(),
  operationId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
  threadId: z.string().max(200).optional(),
  conversationId: z.string().max(200).optional(),
  fields: z
    .record(z.string().max(64), clientLogFieldValueSchema)
    .refine((f) => Object.keys(f).length <= 24, "Too many fields")
    .optional(),
});
export const clientLogBatchSchema = z.object({
  events: z.array(clientLogEventSchema).min(1).max(200),
});

export type ClientLogEvent = z.infer<typeof clientLogEventSchema>;
export type ClientLogBatch = z.infer<typeof clientLogBatchSchema>;

export type LogLevelFilter = z.infer<typeof logLevelFilterSchema>;
export type LogTarget = z.infer<typeof logTargetSchema>;
export type LogFileSettings = z.infer<typeof logFileSchema>;
export type LogSettings = z.infer<typeof logSettingsSchema>;

// ---- Web server port (single application server; explicit restart to apply) ----
export const serverPortSchema = z.number().int().min(1).max(65535);
export const serverPortBodySchema = z.object({ port: serverPortSchema });

export type ServerPortBody = z.infer<typeof serverPortBodySchema>;

// ---- Startup preferences (tray boot; mirror file read by the launcher) ----
export const startupPrefsBodySchema = z.object({
  startMinimized: z.boolean(),
});

export type StartupPrefsBody = z.infer<typeof startupPrefsBodySchema>;

// ---- Shared workspace preferences (canonical) ----
export const workspacePreferencesPatchBodySchema = z.object({
  baseRevision: z.number().int().min(0),
  preferences: z.record(z.string(), z.unknown()),
  originWindowId: z.string().min(1).max(200).optional(),
});

export type WorkspacePreferencesPatchBody = z.infer<typeof workspacePreferencesPatchBodySchema>;

export const sharedTabOpenBodySchema = z.object({
  baseRevision: z.number().int().min(0),
  conversationId: z.string().min(1).max(200),
  kind: z.enum(["chat", "agent"]),
  originWindowId: z.string().min(1).max(200).optional(),
});

export const sharedTabCloseBodySchema = z.object({
  baseRevision: z.number().int().min(0),
  conversationId: z.string().min(1).max(200),
  originWindowId: z.string().min(1).max(200).optional(),
});

export const sharedTabCloseBatchBodySchema = z
  .object({
    baseRevision: z.number().int().min(0),
    mode: z.enum(["others", "right", "all"]),
    anchorConversationId: z.string().min(1).max(200).optional(),
    originWindowId: z.string().min(1).max(200).optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.mode === "others" || value.mode === "right") && !value.anchorConversationId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "anchorConversationId is required for others/right",
      });
    }
  });

export const sharedTabReorderBodySchema = z.object({
  baseRevision: z.number().int().min(0),
  conversationId: z.string().min(1).max(200),
  toIndex: z.number().int().min(0).max(500),
  originWindowId: z.string().min(1).max(200).optional(),
});
