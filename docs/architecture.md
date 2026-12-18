# Architecture

TBAi is a small, provider-agnostic AI chat application. The guiding principle is
**minimum custom code**: chat message state, streaming transport, message rendering,
and tool-call UI are all provided by libraries (`@assistant-ui/react`,
`@assistant-ui/ai-sdk`, AI SDK v7). Application code only wires them together.

## Layers

```
Browser (React + Vite)
  ├─ @assistant-ui/react      → Thread / Composer / Message rendering
  ├─ @assistant-ui/ai-sdk      → AssistantChatTransport + useChatRuntime
  ├─ RemoteThreadListRuntime  → owns thread/message state (single source of truth)
  │   ├─ RemoteThreadListAdapter   → list / create / rename / archive / delete (HTTP)
  │   └─ ThreadHistoryAdapter      → withFormat(): load/append/update/delete (HTTP)
  ├─ Zustand (UI state only)   → providers, memories, active view (NOT conversations)
  └─ web/src/runtime.ts        → useRemoteThreadListRuntime wires transport to /api/chat
        │  HTTP POST /api/chat (UIMessage[] + providerId)
        ▼
Backend (Hono + Bun)
  ├─ src/routes/index.ts       → validation (Zod) + provider resolution
  ├─ src/config/providers.ts   → ProviderRegistry (in-memory, metadata only)
  ├─ src/services/credentials.ts → CredentialStore (AES-256-GCM, local DEK; the only place key material lives)
  ├─ src/services/ai.ts        → getModel(config) → provider-specific LanguageModel
   ├─ AI SDK v7 streamText()    → convertToModelMessages() + toUIMessageStreamResponse()
   ├─ createUIMessageStream()   → wires tool progress + AI SDK v7 UI-stream outcome settlement
   ├─ src/lib/progress-tracker.ts → per-request state machine (stage classification + lifecycle)
   ├─ src/lib/progress-stages.ts  → ProgressStage/ProgressData types + TOOL_STAGE_MAP
   ├─ McpManager (src/services/mcp/manager.ts) → generic MCP client (STDIO/HTTP/SSE),
   │   discovery, notifications, reconnect; getAiTools() merges MCP tools into streamText
   ├─ Scheduler (src/services/scheduler/) → SQLite-backed cron (Bun.cron for
   │   recurring, setTimeout for one-time exec_at; UNIQUE(job_id, occurrence_id)
   │   claim guard; unattended-safe tool set; /api/scheduler REST + Scheduler GUI)
    └─ bun:sqlite (SQLite)       → provider_configs (encrypted_api_key), credential_key, conversations,
       messages, memories, mcp_servers (encrypted auth_token), conv_fts (FTS5 title+content sidecar),
       scheduler_jobs, scheduler_runs (UNIQUE job_id+occurrence_id)
```

> **MCP tools are server-executed.** The MCP `Client` lives in the backend; the browser only drives
> config/status over `/api/mcp`. MCP tools are wrapped with AI SDK v7 `tool()` and merged into the
> chat route's `tools` map alongside the pre-existing client-side schema-only tools. See `mcp.md`.

> **Conversation history is owned by assistant-ui's runtime, not by the app.** The
> app only provides two HTTP adapters (`RemoteThreadListAdapter`, `ThreadHistoryAdapter`)
> that read/write SQLite through the backend. There is deliberately **no second
> Zustand conversation/message store** — that would duplicate state the runtime already
> manages. See `state-management.md` and `decisions.md`.

## Directory layout

```
ai-chat-app/
├─ src/                      # backend (Bun + Hono)
│  ├─ index.ts               # entry: serve Hono on :3000
│  ├─ routes/                # one module per concern (see below)
│  │  ├─ index.ts            # composition root: middleware + mounts + health
│  │  ├─ chat/               # /api/chat: index.ts is the route entry, the rest are
│  │  │  │                   #   its phase modules (validate, assemble, gate, stream,
│  │  │  │                   #   settlement, compact-command, overflow-gate, model)
│  │  ├─ tools.ts            # /api/tools/* manual surface
│  │  ├─ providers.ts        # provider CRUD + test/discover
│  │  ├─ conversations.ts    # threads + messages persistence API
│  │  ├─ memories.ts         # memories API
│  │  ├─ mcp.ts              # /api/mcp sub-app (MCP server CRUD + connect/refresh/test)
│  │  ├─ logs.ts             # /api/logs sub-app (live log stream)
│  │  ├─ scheduler.ts        # /api/scheduler sub-app (jobs + runs)
│  │  └─ shared.ts           # storageError helper
│  ├─ config/providers.ts    # ProviderRegistry (singleton)
│  ├─ services/ai.ts         # getModel() — provider adapter
│  ├─ services/mcp/         # McpManager (generic MCP client) + types
│  ├─ services/storage/      # conversation / message / memory persistence
│  ├─ db/index.ts            # bun:sqlite connection + schema (conversations.status,
│  │                        #   messages.parent_id/order_seq/status/format/content,
│  │                        #   mcp_servers)
│  ├─ db/schema/chat-streams.ts # leaf module owning the chat-stream DDL + TTL
│  ├─ db/schema/messages.ts  # leaf module owning the messages DDL + its rebuild
│  ├─ lib/validation.ts      # Zod schemas for all API input
│  └─ types/index.ts
├─ web/                      # frontend (React + Vite)
│  ├─ src/
│  │  ├─ main.tsx, App.tsx   # shell: ThemeProvider → App (router) → RouterProvider
│  │  ├─ app/
│  │  │  ├─ router.tsx       # createHashRouter: index→chat, /chat/:threadId?,
│  │  │  │                   #   settings pages under SettingsLayout, * → /
│  │  │  ├─ adapter.ts       # thread-list adapter singleton
│  │  │  └─ layout/AppShell.tsx # shared chrome; hosts the persistent Dockview workspace
│  │  │                         #   and the single URL/focus controller (useWorkspaceFocusSync)
│  │  ├─ features/
│  │  │  ├─ chat/            # ChatView + TabStrip (chats + pages) + chatTabs store
│  │  │  ├─ providers/       # ProvidersPage (moved from SettingsPanel)
│  │  │  ├─ appearance/      # AppearancePage (theme surface)
│  │  │  ├─ memories/        # components/MemoryPanel.tsx (memory settings page)
│  │  │  ├─ mcp/             # components/McpPanel.tsx + state/mcpStore.ts (MCP GUI/state)
│  │  │  └─ workspace/       # WorkspacePage (sandbox policy + sysinfo)
│  │  ├─ components/shared/  # settings-page grammar (page/section/row)
│  │  ├─ runtime.ts          # useAppChatRuntime() → useRemoteThreadListRuntime
│  │  ├─ adapters/
│  │  │  ├─ remoteThreadListAdapter.tsx  # RemoteThreadListAdapter (HTTP)
│  │  │  └─ threadHistoryAdapter.ts      # ThreadHistoryAdapter (HTTP, withFormat)
│  │  ├─ config/navigation.ts # SINGLE SOURCE OF TRUTH for nav + branding
│  │  ├─ config/history.ts    # historyConfig (page size, date grouping, feature flags)
│  │  ├─ components/
 │  │  │  ├─ ChatWindow.tsx   # assistant-ui Thread/Composer (provider-agnostic)
 │  │  │  ├─ Composer.tsx    # Direct composer (button row; model/thinking chips
│  │  │  │                  #   in composer/DirectChips.tsx)
 │  │  │  ├─ SettingsPanel.tsx, Sidebar.tsx, ui.tsx
 │  │  │  └─ assistant-ui/elements/
 │  │  │     ├─ markdown-text.tsx, reasoning.aui.tsx, streamdown* (engines/highlighter/mermaid/diff/math)
 │  │  │     ├─ tool-group.tsx, tooltip-icon-button.tsx
 │  │  │     └─ todo-list.tsx     # tbai-progress data renderer (agent stages)
│  │  ├─ features/<name>/    # each feature owns its UI, state/ and config:
│  │  │  │                   #   providers/state/providersStore, memories/state/memoryStore,
│  │  │  │                   #   folders/state/foldersStore, permissions/state/stalePermissionsStore…
│  │  └─ styles/globals.css  # design tokens
│  └─ package.json
└─ docs/                     # this documentation set
```

## File ownership

Ownership follows the dependency direction, not convenience. This section records
what each directory owns and **why** the split exists. `AGENTS.md` carries the
same rules as mandatory agent instructions plus the change-workflow checklist;
this file carries the reasoning.

### Why ownership is explicit

Three failure modes motivated turning ownership into a rule rather than a
convention:

1. **Shared directories quietly become dumping grounds.** `web/src/stores/`,
   `web/src/lib/`, and `web/src/config/` each accumulated modules whose subject
   was a single feature. Nothing broke — typecheck stayed green — but the tree
   stopped answering "where does this belong?". A feature's config sitting in
   shared `config/` leaves the next author unable to tell whether it is a shared
   contract or a private detail, which is exactly how coupling sneaks back in.
2. **Structural ambiguity produces real collisions.** `src/routes/chat.ts` and a
   `src/routes/chat/` directory could not coexist on disk. That is not a quirk of
   the filesystem; it is what happens when no rule says which shape a concern
   takes. Resolving it by consolidating every chat concern under
   `src/routes/chat/` was possible only because the ownership intent was stated
   first.
3. **Boundary erosion is invisible until it is expensive.** The database layer
   importing a service, or an OpenCode capability leaking into Direct Chat, both
   compile cleanly. They surface later as a broken isolation boundary, by which
   point the fix is a refactor rather than a placement decision.

The rules below are nearly free at creation time and expensive to retrofit.

### Backend ownership

| Directory | Owns |
|---|---|
| `src/routes/` | The HTTP boundary — request handling, Zod validation, status codes, response shaping. One module per concern; no domain logic. |
| `src/services/` | Business logic, orchestration, domain behavior. No HTTP concerns. |
| `src/db/` | Database connections, schema/DDL, row mappers. |
| `src/lib/` | Cross-cutting pure helpers — logger, validation schemas, message pruning/conversion. |
| `src/tools/` | Native AI SDK `tool()` definitions and their Zod schemas. It declares tools; it does not run them. |
| `src/context/`, `src/config/` | Context-window assembly, and the configuration registries services consume. |

The dependency direction is **`routes → services → database`**, one way. It is
currently observed:

- `src/db/` imports **only** `config`, `db`, and `lib` — never `routes` or
  `services`. If a persistence helper needs domain behavior, the behavior moves
  up into `services/` rather than being reached back down.
- `src/services/` imports `config`, `context`, `db`, `lib`, and `services` — never
  `routes`.
- `src/routes/` reaches `db/` in **five** places. Four are value-level imports
  of the `db` handle: `routes/index.ts:6`, `routes/providers.ts:2`,
  `routes/memories.ts:3`, and `routes/scheduler.ts:6`. The fifth,
  `routes/chat/settlement.ts:17`, is an `import type` of
  `ChatStreamTerminalKind` from `db/schema/chat-streams` — a compile-time edge
  with no runtime dependency, and the reason schema types live in a leaf module.

  The four value-level imports are the **current implementation**, not the
  architectural rule. They are existing exceptions: each needs a stated
  architectural rationale, which has not been recorded yet. This document does
  not assert those reasons, because they are not established here. The **rule**
  remains one-way: `routes → services → database`. Any *new* value-level
  route → `db/` dependency is a genuine layering exception and requires explicit
  justification and approval before it lands.

**Tool declaration and tool execution have separate owners.** `src/tools/` holds
the `tool()` definitions — the single server assembly of every native tool.
`src/services/tools.ts` executes them, consumes grants, and confines **path
arguments** to the per-conversation workspace root. `runBash` confines only its
starting directory; the command body runs with the server's own privileges.
Nothing here is a sandbox in the security sense, and `src/services/tools.ts`
says so in its own header. Do not describe shell execution as sandboxed.

**Why `routes/` stays split per concern.** `src/routes/index.ts` is a composition
root only — middleware, mounts, health. Each concern (`tools`, `providers`,
`conversations`, `memories`, `mcp`, `logs`, `scheduler`, `folders`, `workspace`,
`opencode`, `quick-messages`, `server`) owns its own module, and new endpoints go
into the owning module rather than back into `index.ts`. The `/api/chat` concern
is the one large enough to warrant a directory: `src/routes/chat/index.ts` is the
route entry, and the remaining modules are its phases (validate, assemble, gate,
stream, settlement, compact-command, overflow-gate, model).

**Why aggregates get their own module.** `src/services/storage/index.ts` held
three unrelated aggregates in roughly a thousand lines (1,069 before the split).
Splitting it into
`conversations.ts` / `messages.ts` / `memories.ts` behind a re-exporting barrel
gave each aggregate an explicit owner **without breaking a single import path** —
the barrel means every existing consumer is unchanged. That is the shape to
prefer when a module must be split: preserve the public surface, change the
internals.

### Frontend ownership

| Directory | Owns |
|---|---|
| `web/src/app/` | Application composition — `router.tsx` (surfaces), `layout/AppShell.tsx` (chrome + persistent Dockview workspace), the thread-list adapter singleton. Never message or tool state. |
| `web/src/features/<feature>/` | Everything specific to one feature — UI, `state/` stores, hooks, types, API clients, request logic, feature config. |
| `web/src/components/` | Genuinely shared UI — `ChatWindow`, `Composer`, `Sidebar`, `StatusBar`, plus `assistant-ui/`, `chat/`, `composer/`, `shared/`, `ui/`. |
| `web/src/lib/`, `web/src/config/` | Genuinely shared utilities and shared configuration. |
| `web/src/adapters/` | The HTTP bridge to assistant-ui runtime contracts. |
| `web/src/tools/` | TBAi-owned tool UI metadata and rendering glue, grouped per tool engine in `tools/<engine>/`. |

There is deliberately **no shared `web/src/stores/`**. Every store's subject is a
single feature, so each lives in that feature's `state/`:

```
features/appearance/     features/memories/       features/providers/
features/availability/   features/opencode/       features/quick-messages/
features/chat/           features/permissions/    features/scheduler/
features/desktop/        features/sidebar/        features/workspace/
features/folders/        features/mcp/
```

The test is not "is it used by more than one file" — it is "is it about one
feature". A helper used by three features but owned by none of them belongs in
`lib/` with a stated justification; a helper used by one feature belongs to that
feature.

**Why `web/src/tools/<engine>/` is grouped by engine, not left as a shared bin.**
Tool rendering is keyed by *tool engine*, and the tree reflects that:

```
tools/browser/  tools/computer/  tools/filesystem/
tools/opencode/  tools/scheduler/  tools/todo/
```

Each subdirectory is owned by its engine, so new tool rendering joins the
matching engine's directory instead of piling into `tools/` root. This grouping
is deliberately *not* feature ownership: feature UI, stores, hooks, and types
belong in `web/src/features/<feature>/`. `tools/opencode/` is the frontend's
OpenCode tool-UI owner, which is why it is the one place outside
`features/opencode/` that touches `@opencode/client` — and it does so with a
type-only import.

**Why the Direct/OpenCode split is load-bearing.** It is a runtime boundary, not
a folder preference. `web/src/features/opencode/` is the only frontend code that
depends on `@opencode/client` at runtime — verified: 0 runtime importers
outside it. The single exception is a type-only import of `ToolContent` in
`web/src/tools/opencode/adapt.ts`, which creates no runtime edge. It owns the
native V2 client, event reduction, history, permissions, forms, and
cancellation. `ChatWindow.tsx`, `Composer.tsx`, and `runtime.ts` stay
engine-neutral and compose through the `mode="chat" | "agent"` prop. Merging the
runtimes, or letting an OpenCode-only capability (Shield, permissions, forms,
terminal, diff) leak into Direct Chat, destroys the isolation described under
**Frontend boundary (shared presentation, isolated execution)** below.

### Shared helpers, and what makes one dead

A shared directory is a promise that a module has more than one owner. Two
failure modes follow from taking that promise lightly, and both were found in
this repository rather than hypothesised.

**A module with one consumer does not belong in a shared directory.** It belongs
to the feature that consumes it. `web/src/lib/utils.ts` existed to hold shared
utilities; three of its four exports (`getProviderIcon`, `formatDate`,
`formatRelativeTime`) had zero callers anywhere in the repo, and `getProviderIcon`
was a hardcoded provider-name switch — a configuration rule in the one layer
that is not allowed to know provider names. Promote a module to shared when the
second caller actually arrives, not in anticipation of it.

**A whole file nothing imports costs nothing to keep and everything to
understand.** It typechecks, it lints, it formats, and no gate notices, because
an unused *binding* is Biome's business and an unused *file* is nobody's. Three
accumulated here, each worse than merely dead: `src/db/mappers.ts` read as the
canonical row→domain mapper layer while `services/storage/conversations.ts` and
`config/providers.ts` each carried their own live copy — and the dead copy was
already missing `models`, `thinking` and `apiProtocol`; `web/index.ts` was a
`console.log("Hello via Bun!")` line from `bun init`; and
`web/src/features/opencode/index.ts` was a barrel every consumer had already
bypassed. This is now a gate: `tests/unit/tooling/no-orphan-modules.test.ts`
fails when a source module in `src/` or `web/src/` has **zero recognized direct
inbound references**. That is deliberately weaker than "unreachable" — a dead
module that imports another dead module leaves the second one with a reference,
so it passes.

The scan reads code from string data (so a commented-out import or fixture text
is not counted as a reference), resolves aliases from the `paths` maps in the
tsconfig files, and **resolves them against the importing file's own project
first**, so `@/` in a web file means `web/src/*` and never a backend module of
the same name. It **fails loudly, naming the file**, when it cannot read a file
at all rather than reporting an orphan verdict derived from an incomplete view.

**Scan scope is four trees — `src`, `web/src`, `tests`, `scripts`** — and
configuration files are outside it. `vite.config.ts`,
`web/playwright.config.ts`, `biome.jsonc` and `package.json` are never read as
importers; the tsconfigs are read only for their `paths` maps. A module
referenced solely from a configuration file would be reported as an orphan. No
such module exists today, so that is currently true rather than enforced, and
this gate must not be described as a comprehensive reachability check.

Its one allowed orphan is `components/assistant-ui/elements/approval-card.tsx`,
which documents its own deadness and is kept because the successor it defers to
(`components/shared/approval-card.tsx`) is asserted canonical by
`approval-card-canonical.test.ts` — removing it is an architectural decision
about the frozen assistant-ui train, not a cleanup. The gate requires that file
to still carry the sentence explaining why, so the exception cannot outlive its
reason.

**Dead barrels and dead type surfaces are separate problems.** A barrel is dead
when every consumer imports the concrete module; delete it rather than keeping
it as a second entry point. A dead *export* is a much noisier set here —
several are deliberate test-only drift guards — so it is not gated; see
`AGENTS.md` §Maintainability protocol for the manual criterion.

### Tests and supporting files

Every test source and test-only asset lives under `tests/`, organized layer first
and feature second (`tests/<layer>/<feature>/`). This is enforced by
`bun run test:locations`, because every runner scopes discovery to `tests/` — a
test written anywhere else is collected by none of them, so the suite stays green
while silently losing coverage. See `tests/README.md` and the hard rule in
`AGENTS.md`.

Scripts live in `scripts/`, documentation in `docs/`, and generated or scratch
artifacts stay outside the repository entirely.

**Why relocation needs an exhaustive consumer list.** A move that updates only
its obvious importers looks complete and is not. The consumers that get missed
are: dynamic `import()` calls, source-text guards that assert on a file's
contents, path strings inside configuration, documentation that names the path,
and CI or Playwright config that scopes by directory. Enumerate all of them
before moving a file.

## Data flow (send a message)

1. User types in the assistant-ui `Composer`.
2. `AssistantChatTransport` POSTs to `/api/chat` with the `UIMessage[]`, the
   conversation's persisted default (`threadListItem.custom`), and any one-shot
   picker override (the API key is **never** sent to the browser).
3. The Hono route validates the transport envelope with Zod, validates message
   internals with AI SDK v7 `safeValidateUIMessages`, preserves the existing
   approval-aware pruning/conversion path, and resolves the effective model +
   reasoning level via `src/routes/chat/model.ts` (one-shot → conversation default
   → active provider). It rejects client system/tool directives and applies the
   persisted conversation `systemPrompt` as server-owned `instructions`.
4. The route resolves the provider metadata from the registry, obtains the
   encrypted credential from `CredentialStore` **in memory only**, loads the
   backend-only tool-approval secret, and builds the model via `getModel(config)`.
5. `streamText({ messages, instructions, tools, providerOptions,
   experimental_toolApprovalSecret })` runs on the backend. The AI SDK v7
   UI-message stream carries live data to `@assistant-ui/react`; its producer
   outcome—not a response drain—settles the server-owned run. The key and
   approval secret are never placed in a response body or log.

## Application foundation (routing / tabs / ownership)

Hash routing (`react-router` v8 `createHashRouter` — the hash never reaches
the server, so it works under vite dev, the Bun SPA fallback, and the
Tauri desktop shell). The router owns **pages only**:

| Owner | Owns | Lives in |
|---|---|---|
| Router | application surface (`/`, `/chat/:threadId`, settings pages) | `web/src/app/router.tsx` |
| Chat-tab store | open tabs, active tab, order, `groupId` (split-screen later) | `features/chat/state/chatTabs.ts` (Zustand, UI only) |
| Branch runtimes | Direct threads/messages/streams in `ChatShell`; native OpenCode V2 session/events in `CodeShell` | `web/src/runtime.ts` + `web/src/features/opencode/OpenCodeView.tsx` |
| SQLite | persistence (threads/messages via ThreadHistoryAdapter) | `src/services/storage/` |
| Navigation config | labels, icons, routes, descriptions, order, visibility | `web/src/config/navigation.ts` |

`/chat/123` → the route is a thin focus trigger → the single
`useWorkspaceFocusSync` controller focuses/opens the `chat:123` Dockview
panel and keeps `chatTabs.localActiveKey` and the URL converged (origin-guarded
to avoid feedback loops). Store-initiated changes (close, first-send id attach)
flow through the same controller. `/` redirects straight to
the active tab or a fresh chat — there is no dashboard, matching codeg's
open-into-work behavior. The main sidebar holds full-width rows only (New
Chat, Chat, conversations, one Settings row); the settings area has its own
sub-sidebar. The sidebar shows Recent-5 +
Show More (session paging over the existing adapter limit/offset) with
search; settings entries always stay visible. Full contract: ADR-018 in
`decisions.md`.

## Configuration-driven navigation

Navigation (the bottom nav bar, branding, and view routing) is **configuration-driven**.
`web/src/config/navigation.ts` is the single source of truth: it defines each nav
item's `label`, `icon`, target `view`, `badge`, `order`, `children`, and `visible`
flag, plus branding strings and feature flags (e.g. `features.search` gates the
Search item). `Sidebar` and the `App` shell only *consume* this config — they contain
no hardcoded navigation definitions. To add, remove, reorder, hide, rename, or flag a
navigation item, edit that config file only; no component change is required.

## Direct conversation persistence (assistant-ui thread history)

Direct conversation and message history is persisted with assistant-ui's **native
thread architecture**, not a custom state layer:

- **`RemoteThreadListRuntime`** (`web/src/runtime.ts`) is owned by `ChatShell`. Its
  `runtimeHook` builds the per-thread chat runtime (`useChatRuntime` + `AssistantChatTransport`);
  its `adapter` is the `RemoteThreadListAdapter`; `threadId`/`onThreadIdChange`
  follow the Direct tab state so a selected thread survives reload.
- **`RemoteThreadListAdapter`** (`web/src/adapters/remoteThreadListAdapter.tsx`) implements
  `list / initialize / rename / archive / unarchive / delete / fetch` by calling the
  backend `GET|POST /api/conversations` and `PATCH /api/conversations/:id`. `list()`
  returns **all** threads (regular + archived); the runtime splits them by each thread's
  `status` into the regular and archived lists. `unstable_Provider` + `unstable_useAdapters`
  inject the per-thread `history` adapter via `RuntimeAdapterProvider`.
- **`ThreadHistoryAdapter`** (`web/src/adapters/threadHistoryAdapter.ts`) implements
  `withFormat(storageFormatAdapter)`. The AI SDK runtime calls `withFormat` and uses the
  returned adapter to `load()` / `append()` / `update()` / `delete()` messages. The
  adapter stores exactly what the format adapter produces (`{ id, parent_id, format,
  content }`) and hands it back verbatim on load — it never interprets message internals.
  `append`/`update` call `aui.threadListItem.initialize()` to create the conversation row
  on first message, then POST the stored entry.
- **Backend** (`src/routes/index.ts`, `src/services/storage`) persists conversations
  (`conversations` table, `status` column) and messages (`messages` table; `content` stores
  the serialized storage format as JSON, `format` records the runtime format, `parent_id`/
  `order_seq` preserve the message tree/order). `GET /api/conversations?status=all` powers
  the thread list; `GET|POST /api/conversations/:id/messages` load/append messages;
  `PATCH` renames/archives; `DELETE` removes.

The Direct result: a new thread is created on first send, messages stream and persist automatically,
reloading the page restores the thread list, and opening a thread restores its messages —
all without any application-owned message state. Code conversations follow the native OpenCode V2
session/history lifecycle instead.

## Conversation AI config (per-conversation model persistence)

Each conversation **owns** its provider / model / reasoning-level default, with
SQLite as the source of truth:

- **Storage:** `conversations.provider_id` / `model_id` / `reasoning_level`
  (`src/db/index.ts`, added idempotently). On create, omitted fields default to the
  active provider's `model` / `thinking` (`src/routes/conversations.ts`).
- **Projection:** `remoteThreadListAdapter.toMetadata` projects the row to
  `threadListItem.custom.{providerId, modelId, reasoningLevel}`; `updateCustom`
  PATCHes composer chip selections back to SQLite. The browser sends only these
  three ids/levels — never secrets or protocol.
- **Resolution** (`src/routes/chat/model.ts`, single point the chat route calls;
  mirrored in `web/src/runtime.ts` + `Composer.tsx`):
  `one-shot picker override → conversation persisted default (custom) → global
  active provider default`. An absent request field falls back to the
  conversation row so a missing header never silently drops the user's config.
  The wire field is `reasoningLevel` (not `thinkingLevel`).
- **One-shots:** `selectedProviderId` / `selectedModelId` /
  `selectedReasoningLevel` (Zustand) are next-send-only overrides, cleared via
  `revertChatTarget` after the transport consumes them. They layer on top of the
  conversation default and are never the source of truth.
- **Provenance:** the server attaches `{providerId, modelId, reasoningLevel}` via
  `messageMetadata` so each response footer shows the config that actually produced
  it (one-shot picks vary per message).

See `state-management.md` (three-tier config) and ADR-019 in `decisions.md`.

## Type-checking notes (Bun / Tauri / AI SDK)

These are the deliberate, non-suppression fixes required to get a clean `bun run typecheck`.
They are documented so future changes don't regress them.

### Tauri desktop shell (portable, Windows x64)

The desktop app is a **Tauri 2** shell wrapping the existing web app — no second frontend, no
transport abstraction, no new backend event architecture. The flow is:

```
Tauri 2 window (no native title bar, decorations:false)
  └─ loads http://localhost:3000
       └─ sidecar = the backend itself (src-tauri/binaries/tbai-server-*.exe,
          spawned via app.shell().sidecar("tbai-server") in src-tauri/src/main.rs)
            └─ self-contained executable = `bun build src/index.ts --compile`
               (the Bun runtime is EMBEDDED - no separate runtime file ships)
                 └─ Hono server serves /api/* AND the SPA (web/dist) on :3000
```

- **The sidecar IS the backend.** `bun build --compile` produces one self-contained
  executable, so there is no `bun.exe` to ship, download, or version-match against the
  bundle. It is the same size as the old `bun.exe` + `dist/index.js` pair (~85 MB) - the win
  is one artifact instead of two, not bytes. Declared as `externalBin` so the name is owned
  by `tauri.conf.json`; the `sidecar("tbai-server")` string in `main.rs` must match it
  exactly, because a mismatch fails at RUNTIME, not build time. The release workflow's
  smoke test is what catches that.
- **Development owns no backend process; packaging does.** `tauri::is_dev()` decides one
  thing at startup (`custom-protocol` is a build-only CLI feature, so `tauri dev` is dev and
  both release and `--debug` builds are not): in development the shell attaches to the
  backend `beforeDevCommand` already started at `build.devUrl`
  (`main.rs::attach_dev_backend`) and spawns **no** sidecar; a packaged build spawns and
  owns the sidecar exactly as before, with its named shell job, crash recovery and stdin
  shutdown handshake. Two backends can no longer exist in one launch. Before this split,
  `tauri dev` waited for the `beforeDevCommand` backend on :3000 and then spawned the
  sidecar as well; the sidecar inherited the same `PORT`, `DATA_DIR` and `TBAI_LOG_FILE`,
  failed with `EADDRINUSE` and logged `startup_failed` into the application's own log while
  the window kept loading the first backend — a failure the window never exhibited, written
  where a reader could not tell which process it belonged to. In development `PORT` is not
  consulted: `build.devUrl` is the address the window loads and therefore the address that
  must answer.
- **The SPA ships as loose files, not embedded.** `build.frontendDist` points at
  `src-tauri/frontend-placeholder` (a ~1 KB stub), NOT `web/dist`. Tauri requires the key, but
  embedding 12 MB there was pure dead weight: the window is `visible: false` and the
  verified handshake `eval`s a different origin, so the embedded assets are never the
  final view. The loose `web/` folder is the copy Bun actually serves, via `WEB_DIST_DIR`.
- **The window is revealed on page load, never at navigation time.** `app.windows[0]`
  carries no `url`, so the window opens on the embedded placeholder — an intentional
  *"Starting the local server…"* state — rather than on a hardcoded `localhost:3000`
  that is almost never the real port, because the backend self-heals to a free one.
  `navigate_verified` arms `show_on_load` and navigates but does **not** call `show()`:
  showing while `location.href` is still resolving paints an intermediate frame that is
  blank, unpaintable, and unclickable because the webview is mid-navigation. The
  `on_page_load` handler shows the window on `PageLoadEvent::Finished`, and a
  `SHOW_FALLBACK` (3 s) thread covers the case where that event never arrives. Both
  consume the same `AtomicBool` with `swap(false)`, so exactly one of them wins.
  This is Tauri's documented pattern for a hidden main window, and it pairs with the
  known WebView2 initial-load flash ([tauri#5170]). `render_error` and both tray-open
  paths still call `show()` directly — the error page is written with `document.write`
  (self-contained, nothing to await) and a tray click is an explicit user request.
  Gating only the verified-success path is the point: it is the only one with a pending
  navigation.

- **Same React app, two shells.** The browser opens `localhost:3000` directly; the Tauri
  webview loads the same URL. The backend is plain HTTP in both cases, so the assistant-ui
  `AssistantChatTransport` (fetch `/api/chat`) is unchanged — there is **no Transport
  abstraction** (unlike codeg, whose desktop backend is Rust IPC). `web/src/runtime.ts` is
  untouched.
- **Tauri-only code is isolated and dynamically imported.** All `@tauri-apps/*` access goes
  through `web/src/lib/platform.ts`, which uses dynamic `import("@tauri-apps/...")` only.
  The desktop chrome (`web/src/components/DesktopChrome.tsx` and friends) is loaded via a
  `React.lazy(() => import(...))` gate in `AppShell` behind `isTauri()` (`"__TAURI_INTERNALS__"
  in window`), so none of it reaches the browser bundle. `isTauri()` returns false in a plain
  browser, so the chrome components render nothing and the layout is byte-for-byte the web app.
- **Build is GitHub-only.** The Rust/Tauri toolchain is never installed locally. The portable
  `.zip` (no installer) is produced by `.github/workflows/tauri-build.yml`, which downloads the
  portable Bun, generates icons (`tauri icon`), and runs `tauri build --bundles zip`. Local dev
  uses `bun run dev` (backend) + `bun run build:web` exactly as the web build.
- **Capabilities** (`src-tauri/capabilities/default.json`) grant only window drag/resize/close
  and `opener:open-path`; the Bun sidecar is spawned from Rust (not the JS API), so no shell
  execute permission is needed in the frontend.

### bun:sqlite (`bun-types`) binding + query typings

### bun:sqlite (`bun-types`) binding + query typings

The installed `bun-types` (Bun 1.4.4) types model SQLite bindings strictly:

- `db.run(sql, values)` takes the bind parameters as a **single array**
  (`run<ParamsType extends SQLQueryBindings[]>(sql, ...bindings: ParamsType[])`), so call sites
  pass `db.run(sql, [a, b, c])` — not the variadic `db.run(sql, a, b, c)` form.
- `db.query(sql)` takes **only** the SQL string; bind values go on `get`/`all`
  (`db.query(sql).get(id)`, `db.query(sql).all(id)`), not on `query` itself.
- `db.query` is generic over **two** type arguments — `db.query<Row, ParamsType>(sql)` — so
  result rows are typed and `unknown`-access errors are avoided. `ParamsType` is normally
  `SQLQueryBindings[]`.

Row shapes are modeled with small interfaces (`ConversationRow`, `MessageRow`, `MemoryRow`,
`ProviderConfigRow`) and passed as the first generic; `SQLQueryBindings` (from `bun:sqlite`) is
the bind-parameter type.

## Non-goals (current)

- RAG / retrieval, file uploads, and advanced persistent memory supplied to the
  model are **deferred** (see roadmap.md). MCP **tool** integration (connect to any MCP server, expose its tools
  to the model) is implemented; MCP resource/prompt *invocation from chat* and SSE live-testing are
  still pending (see `mcp.md`).

## Built-in scheduler (TBAi cron)

SQLite (`scheduler_jobs` / `scheduler_runs`) is authoritative; the
coordinator (`src/services/scheduler/scheduler.ts`) keeps only timer
handles in memory. Recurring jobs run on `Bun.cron` (5-field, per-job IANA
timezone); one-time jobs run on a persistent `exec_at` + `setTimeout`.
Duplicate execution is prevented by an atomic
UNIQUE(job_id, occurrence_id) claim — never by in-memory state. Restart
recovery marks orphaned runs `interrupted`, rebuilds timers, and applies
the missed-run policy (grace window → run once, else `missed`). Overlap
defaults to `skip_if_running`; retries cover transient failures only.
Scheduled runs reuse `getModel` + AI SDK `generateText`; destructive tools
always refuse (approval is unavailable unattended) and MCP tools are
excluded in V1. GUI: `Scheduler` nav view (table + preset form + preview +
run history); API: `/api/scheduler/*` (Zod-validated). Full contract:
`docs/scheduler.md`; decision: ADR-017 in `decisions.md`.

## Rich response rendering

`
MessagePrimitive.GroupedParts (official groupPartByType)
  |- group-chainOfThought
  |    |- group-reasoning -> reasoning element (collapsible Thinking)
  |    - group-tool      -> tool-group element (count + per-tool fallback)
  |- tool-call leaves     -> tool-fallback element (running/complete/error)
  - text leaves          -> markdown-text element
       |- GFM markdown (headings/lists/tables/blockquotes/links/inline code)
       |- fenced code -> language label + Copy button + Shiki highlighter
       |   (tokenization deferred while streaming)
       - `diff fences -> DiffViewer element (parse-diff, add/del rows)
`

- Components come from the official assistant-ui registry
  (r.assistant-ui.com/base/{name}.json) copied into
  web/src/components/assistant-ui/elements/ + web/src/components/ui/,
  rendering through Streamdown (@assistant-ui/react-streamdown) with
  lazily loaded Shiki/KaTeX/Mermaid engines.
- Streaming-safe: markdown parses incrementally (block memoization);
  incomplete fences render plain until settled, then highlight.
- Security: markdown renders through Streamdown's hardened pipeline;
  external links route through the module-scope `a` override (D6: no
  target/rel rendered). http/https/mailto are the allowed protocols (http is
  needed for local dev-server links); http(s) links and URL-shaped http(s)
  inline code spans open a Browser tab in the originating chat's workbench
  scope (the conversation id arrives through the memoized
  `OriginatingConversationProvider`), while Ctrl/Cmd+Click, middle-click and
  `mailto:` go to the OS browser, and other schemes and relative URLs are
  blocked. Remote markdown images stay denied (empty host allowlist, no
  `data:` images).
- Tool names: MCP tools exposed as mcp__<serverId>__<toolName> render as
  "server - tool" (rendering-glue.ts).
- Native tools (11) follow the assistant-ui Toolkit architecture
  (`web/src/tools/toolkit.ts`, one `defineToolkit` registration via
  `AssistantRuntimeProvider config`). All entries are render-only
  `type: "backend"`: execution lives server-side (native AI SDK `tool()`
  defs in `src/tools/index.ts`, executed by `services/tools.ts`, request
  context via per-tool `contextSchema` + the chat route's `toolsContext`).
  Privileged tools
  pause at a server `toolApproval` gate answered with `respondToApproval()`.
  Tool groups auto-open while running. No human tools, no `useAssistantToolUI`.
  `/api/tools/*` endpoints remain as a manual/test surface only.

## Tool lifecycles

```
Normal native:   AI → server tool → result → AI
Approval native: AI → approval gate → user decision → server tool (0/1×) → result → AI
MCP external:    AI → MCP server → result → AI
```

Continuation is explicit: `useChatRuntime({ sendAutomaticallyWhen })` combines
the official `ai` helpers for tool-call completion and approval-response
completion, so Approve/Deny always resubmits the thread and the model
continues. Cancel-on-new-message still synthesizes the documented
"User cancelled tool call" error result by design.

## Tool lifecycle & history pruning

Native tool parts move through these AI SDK v7 states:

```
input-streaming → input-available → (tool-approval-request → approval-responded)
                  → output-available | output-error | output-denied
```

`prepareModelMessages` (`src/lib/model-messages.ts`) is the single production
history path (prune → convert). Pruning rules (`src/lib/prune-messages.ts`):

- **Resolved parts are always kept**: output-available/error/denied (including
  synthesized cancel `output-error` with only `errorText`).
- **Approval decisions are kept** (requested or responded, approved or denied)
  while they are the active continuation — i.e. no user turn follows them.
  The server needs the decision to execute the approved call or synthesize
  the denial.
- **Approval decisions expire**: once a user turn follows an unexecuted
  decision, the part is dropped — a destructive action is never executed
  retroactively on an unrelated future message, and a fresh approval is
  required instead. Approval state lives in per-thread history only (never
  crosses threads).
- **Duplicates collapse per toolCallId**: the approval-responded snapshot of an
  interaction that later completed is superseded by the completed part.
- **Genuinely stale parts** (no result, no decision — the stream died before
  anything happened) are dropped; assistant turns left with only step-start
  are dropped (empty model turns are invalid provider input); adjacent
  text-only user messages merge.

The integration tests (`tests/integration/approval-lifecycle.test.ts`) run
through `prepareModelMessages` — the same function the chat route uses — so
pruning can never be bypassed by a test mirror.

## Centralized logging + request correlation

One logger contract spans server and frontend (`src/lib/logger.ts`,
`web/src/lib/logger.ts`): levels debug/info/warn/error, `scope` +
snake_case `event` + structured fields, automatic secret redaction
(keys, Authorization, tokens, DEK material), `normalizeError()` for error
shape. Every request carries `req_<id>` in an AsyncLocalStorage context —
follow one operation across HTTP → chat → provider → tools → MCP → storage
by that id; errors returned to the client include it
(`"Generation failed. Retry or pick another provider/model. [ref:req_…]"`).

- Levels: dev → debug (console, human-readable); production → info
  (JSON-lines `data/tbai.log`, rotated 5 MB × 3). Env: `TBAI_LOG_LEVEL`,
  `TBAI_LOG_FILE`, `TBAI_LOG_MAX_MB`, `TBAI_LOG_KEEP`.
- Diagnostics: `AI_DEBUG_REQUESTS=true` logs a sanitized structural snapshot
  of the outbound model request (`ai_request_diagnostic`) — part types, tool
  names/schemas, ids, signature presence; never raw user text or secrets.
- Never log: tokens/chunks, full message history, credentials, stacks to users.
- **Live Logs panel** (`Logs` view): streams the server's in-memory ring
  buffer (last 1000 entries, post-redaction) over SSE `/api/logs/stream`
  (backlog + live push, polling fallback `/api/logs/recent?since=`). Filters:
   level, scope, free text (incl. `req_…` references); pause/resume,
   auto-scroll, clear-view. Same data as the console/file, nothing extra.

## Agent progress (tbai-progress data parts)

During a chat run, the server derives a sequence of high-level work stages
from actual tool-call events — not from the model. This gives reliable,
order-preserving visibility into what the agent is doing.

- **Classification** (`src/lib/progress-stages.ts`): a `TOOL_STAGE_MAP` maps
  known native tool names to semantic stage IDs and labels
  (e.g. `list_dir` / `file_info` → "Inspecting workspace";
  `write_file` / `edit_file` → "Modifying files"). Unknown or MCP tools
  fall through to a generic "Executing tools" stage.
- **State machine** (`src/lib/progress-tracker.ts`): per-request tracker
  subscribes to `onToolExecutionStart` (marks stage → `active`) and
  `onToolExecutionEnd` (marks stage → `completed` or `failed`). Multiple
  calls to the same stage category are aggregated — one entry per category,
  not per call.
- **Streaming** (`src/routes/index.ts`): the chat route uses
  `createUIMessageStream` with the tracker's callbacks. Each transition
  emits a transient `data-tbai-progress` part; the final snapshot on
  `onEnd` is non-transient and persists in message history. On abort,
  active stages are marked `failed`.
- **Rendering** (`web/src/components/assistant-ui/elements/todo-list.tsx`):
  registered globally in `App.tsx` via `makeAssistantDataUI` under the
  name `"tbai-progress"`. Renders inside the assistant message via
  assistant-ui's data-part flow — a compact list with status icons
  (spinning loader / check / X), done stages struck through, active count
  in the header. Hidden when there are no stages.


## Frontend boundary (shared presentation, isolated execution)

TBAi has **one unified frontend presentation layer** over **two independent
runtimes**. The principle is *unify presentation, isolate execution*: the UI is
shared where the presentation contract is genuinely engine-neutral; execution
stays with the runtime that owns it. This section records the durable boundary.

```
                    Shared Presentation
                           │
             ┌─────────────┴─────────────┐
             │                           │
        Direct Runtime             OpenCode Runtime
             │                           │
      AI SDK / providers           OpenCode session
                                     │
                         tools / permissions /
                         forms / terminal /
                         diff / Shield
```

### Shared presentation

The following are intentionally shared across both engines:

- `ChatWindow` — the message surface (viewport, message list, markdown,
  reasoning, tool groups, scroll-to-bottom, welcome/boot states).
- `Composer` — the composer box (textarea, attach, voice, send/stop).
- Common message presentation, navigation, tabs, and application chrome.
- Any other genuinely engine-neutral UI.

### Separate runtimes

Direct and OpenCode execution remain independent. Direct runs on the AI SDK /
provider runtime; OpenCode runs on the native V2 client/controller with its own
tools, permissions, forms, terminal, diffs, Shield, and session behavior.
The UI must **not** force these different runtime contracts into one universal
runtime abstraction.

### Engine-specific capabilities

OpenCode-only features remain OpenCode-only. The Shield, OpenCode permissions,
OpenCode forms, and OpenCode terminal/diff/tool-specific UI must **not** leak
into Direct Chat. Direct-specific behavior stays isolated as well.

### Shell boundary

```
/chat  → ChatShell
/code  → CodeShell
```

The shell separation is **intentional**, not accidental duplication: the native
OpenCode controller owns an independent session/thread-list lifecycle and must
not be nested beneath the Direct chat runtime. Both shells may use the shared
`ChatWindow` presentation layer.

### ChatWindow

`ChatWindow` is the effective unified chat surface. It is shared across engines;
runtime-specific behavior enters through the appropriate runtime/context
boundary (the `mode="chat" | "agent"` prop selects which runtime's context the
surface reads).

### Composer

`Composer` is shared. It may render engine-specific controls where required
(Direct: model/thinking chips; OpenCode: agent/model/thinking/Shield chips).
There is deliberately **no generic capability registry** — the existing simple
`mode` branching is sufficient.

### Capability model decision

A formal capability descriptor/registry is **not currently justified**:

- there are only two engines;
- the existing Composer `mode` branching is simple;
- engine-specific controls have different data sources and runtime contracts;
- an abstraction would add indirection without removing meaningful duplication.

Revisit only when a third engine is introduced, or engine-specific controls grow
enough that the existing approach becomes materially complex.

### `/code` future direction

`/code` may eventually be viewed as an OpenCode-specific entry/projection into
the shared chat presentation, but the current `ChatShell`/`CodeShell`
separation should remain. No route rewrite is required.

### State ownership

Existing state ownership is preserved. assistant-ui state, Zustand state,
conversation state, OpenCode session state, and Direct runtime state are **not**
moved merely to make the frontend look more uniform. The architecture unifies UI
contracts only where the underlying state/runtime contract is genuinely
compatible.

### Explicit non-goals

This boundary does **not** mean: merging `DirectRuntime` and `OpenCodeRuntime`;
creating one universal `ChatManager`; creating one giant conditional chat
component; adding an engine capability framework prematurely; moving
OpenCode-only features into Direct Chat; removing `/code`; combining
`ChatShell` and `CodeShell`; redesigning assistant-ui integration; or changing
the Shield architecture.

## Forward architecture contract

> `docs/architectural-principles.md` is the **forward-looking** architectural
> contract (what the system should remain / evolve into). This file
> (`docs/architecture.md`) describes the **current** system architecture and
> implementation. When they diverge, the principles doc is the target; this
> doc is the as-is state.

The durable forward-looking architecture is defined in
`docs/architectural-principles.md`. The key boundary is that TBAi remains a thin
orchestration and policy layer around mature runtimes:

```
TBAi
  +-- application state/policy -> TBAi SQLite
  +-- Direct runtime ----------> AI SDK
  +-- Code runtime ------------> OpenCode V2 client/controller
  +-- external services -------> official MCP
  +-- durable memory ----------> MemoryService -> ICM
  +-- chat/tool UI ------------> assistant-ui + OpenCode feature projections
```

This is the target architecture, not a requirement to preserve today's custom
implementation. When upstream capabilities become sufficient, prefer replacing/deleting
custom code over maintaining parallel frameworks.

ICM is the shared durable memory engine, while TBAi SQLite remains authoritative for TBAi
application state. Direct Chat can use ICM's local HTTP API through `MemoryService`; OpenCode
and other external agents can continue using ICM's native MCP/hooks integration. These paths
share the ICM corpus without merging the two databases.

UI/tool rendering is library-first. External tool data is normalized at an adapter boundary
and then rendered by an official assistant-ui element when possible. TBAi-specific renderers
exist only for demonstrated capability gaps. Forms are a separate interaction from
permissions/approvals.

## Desktop Startup Decoupling & Dynamic Backend Endpoint (Workstream 1)

In desktop mode (Tauri v2 on Windows):

1. **Frontend Asset Delivery via Custom Protocol:**
   - Tauri registers an asynchronous custom protocol `app://localhost`, which maps to loose static files in `<exe_dir>/web/`.
   - Windows WebView2 produces the origin `http://app.localhost`.
   - Path sanitization prevents directory traversal (`..`, `:`, `\0`), ensuring confinement to the `web/` asset directory. SPA client-side routes fallback to `index.html`.
2. **Asynchronous Backend Startup & Immediate First Paint:**
   - The main window is configured `visible: true` in `tauri.conf.json`. Window presentation is fully decoupled from backend server readiness, rendering the shell immediately.
   - The Bun sidecar (`tbai-server.exe`) is spawned asynchronously in the background with a fresh `TBAI_INSTANCE_ID`.
3. **Single Port Authority:**
   - The Bun server is the 100% sole authority for backend port resolution:
     `PORT` environment override -> persisted SQLite `server.port` -> fallback 3000.
   - Bun performs upward self-healing (+1..+100) if the port is busy and writes the final verified port to `data/port`.
   - Rust does no duplicate pre-heal port probing.
4. **Dynamic Backend Endpoint Resolution:**
   - `web/src/lib/platform.ts` provides `getApiBaseUrl()` (`http://127.0.0.1:<port>` in desktop; `""` same-origin in browser) and `apiFetch()`.
   - Direct chat transport (`AssistantChatTransport`) and OpenCode client receive explicit base URLs (`resolveApiUrl("/api/chat")` and `getApiBaseUrl() || window.location.origin`).
   - All frontend data stores, hooks, and adapters route backend requests through `apiFetch` or `resolveApiUrl`.
5. **In-Memory Runtime Port Change:**
   - Modifying and restarting the server port from Settings updates `setApiBaseUrl("http://127.0.0.1:<newPort>")` and notifies Rust via `update_verified_port`.
   - No browser reload (`window.location.reload()` or `.href` assignment) is performed. Open tabs, chat state, and unsaved drafts are fully preserved.
6. **Bounded Crash Recovery:**
   - If the Bun sidecar crashes, Rust allows up to 3 restarts within a 30-second window before entering `failed` status.
   - Rust emits `backend-status` and `backend-ready` events. Frontend displays an inline recovery banner with a manual Retry button (`retry_startup`), without reloading the WebView.
7. **Cross-Origin Security & Transport:**
   - Hono backend binds explicitly to `127.0.0.1` and enables CORS for **the packaged Tauri origin and TBAi's own pages** — nothing else. The origins are *derived*, not listed: `http://app.localhost` (the packaged webview — Windows WebView2's origin for the custom `app` protocol Tauri registers) plus the loopback origins on the port the listener is on **and the port it just replaced** (the page that triggered a restart is still on the old origin when it probes the new one, and that probe is cross-origin). The list and the evidence are in `src/config/cors.ts`; the ports come from `services/server-listener.ts`, which owns the single listener.
   - Every other `localhost` / `127.0.0.1` port, a public origin, an opaque origin, and a request with no `Origin` header get no `Access-Control-Allow-Origin` at all. There is no wildcard and no fixed port: the port is the user's choice (Settings → Web server), so a policy that named one would break the first time it moved.
   - Allowed headers: `Content-Type`, `Accept`, `X-TBAI-Operation-ID`, `x-tbai-session`, `x-request-id`. `x-opencode-directory` is **not** allowed — the browser names a session, and the backend resolves the workspace.
   - Allowed methods: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS` — the methods the app calls. `PATCH` was missing until A3 and silently blocked fifteen call sites in the packaged app, where every request is cross-origin.
   - Exposed response headers: `x-resumable-stream-id`, `x-request-id`, `Content-Type`.
   - CORS is a **browser** control, not authorization: a refused origin's request is still executed by the server. The OpenCode proxy's route allowlist and its server-side workspace authorization are the controls that decide what a request may do.
   - Minimal functional CSP Level 3 allows `connect-src 'self' http://127.0.0.1:* http://localhost:*`.

