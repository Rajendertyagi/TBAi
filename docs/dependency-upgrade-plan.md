# Dependency Upgrade Plan — TypeScript, Hono, MCP SDK

**Status:** DRAFT v2 — audit round 1 FAIL addressed (see §11 changelog). Pending re-audit (iceman-free). No code changes authorized until audit passes with zero Critical/Major findings.
**Date:** 2026-12-11
**Branch:** `ui-foundation-upgrade` @ `ce1103d` (dirty tree — see §1.3)
**Rule:** No hacks, no workarounds, no `any` casts to silence the compiler. Standard, durable solutions using latest standard dev practices. One phase at a time; a phase is not done until its gates pass AND an independent audit (iceman-free) passes. Never start the next phase on a failed phase.

---

## 1. Evidence base (verified 2026-12-11)

### 1.1 Current versions (from `package.json` + `bun outdated`)

| Package | Current | Latest | Pin style |
|---|---|---|---|
| `typescript` | 5.9.3 | 7.0.2 | exact |
| `hono` | 4.13.13 | 5.0.1 (4.13.24 in-range) | `^4.13.13` |
| `@modelcontextprotocol/client` | 2.3.1 | 2.5.0 | exact |
| `@modelcontextprotocol/core` | 2.3.1 | 2.5.0 | exact |
| `@modelcontextprotocol/server` (dev) | 2.3.1 | 2.5.0 | exact |

### 1.2 Official sources studied

- Hono v5: https://hono.dev/docs/guides/migrating-to-v5 and https://github.com/honojs/hono/blob/main/docs/MIGRATION.md ; v4 security fixes until April 2027 (https://github.com/honojs/hono/issues/5707)
- TypeScript 7.0: https://devblogs.microsoft.com/typescript/announcing-typescript-7-0 and the 7.0 RC post (6.0-first path)
- MCP SDK 2.5.0: https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/v2.5.0

### 1.3 Repo state caveat

Working tree is dirty (15 modified files incl. 6 source/test files not made by this task). **Phase 0 must start from a clean, verified baseline** — either commit/stash the dirty work first (owner decision) or work in a fresh worktree. No upgrade phase may be mixed into the dirty tree.

### 1.4 Current usage (grep-verified)

**TypeScript configs:** 6 tsconfig files. 5 typecheck projects (the `tsc -p` invocations in `package.json`): root, tests/backend, tests/web, web, and `web/tsconfig.node.json` (added to the typecheck script in Phase 2 after it became a valid standalone noEmit project covering `vite.config.ts` and the theme scripts). Plus `tests/tsconfig.json` (Bun runtime resolver only, not a typecheck project).
- Already TS7-ready: **no `baseUrl` anywhere** (comments document the 6.0 deprecation / 7.0 removal), `moduleResolution: "bundler"` everywhere, `strict: true` on shipped code.
- **`types` audit (audit Finding 1 — corrected):** explicit `types` exists only in root (`["bun"]`), `tests/tsconfig.web.json` (`["bun","node"]`), and `tests/tsconfig.backend.json` **by inheritance** from root via `extends`. **`web/tsconfig.json` and `web/tsconfig.node.json` have NO `types`** — under TS 6/7 the default becomes `[]`, so auto-included `@types/*` globals disappear. `web/tsconfig.node.json` covers `vite.config.ts` (imports `node:path`) and will lose `@types/node`. `tests/tsconfig.json` has no `types` but is a runtime-resolver file, not a typecheck project. Phase 1/2 must set explicit `types` per project (see §4).
- Deliberate exceptions: test projects set `strict: false` + `strictNullChecks: false` (documented rationale — tests are not shipped code). TS7 keeps explicit `false` valid; defaults only apply when unset.
- No `typescript` compiler-API imports found in `scripts/` (grep clean). Vite transpiles without the TS API; typecheck is CLI-only.

**Hono usage:**
- 56 × `c.req.json()` call sites (audit Finding 7 — recount), mostly `.catch(() => ({}))` → Zod `safeParse` (e.g. `src/routes/mcp.ts:25,39,56,89`, `conversations.ts:106,257,436`). **One direct-property site:** `src/routes/server.ts:63-66` reads `body.port` on the raw result — breaks under v5 `unknown` (audit Finding 2, Phase 5 fix).
- `c.req.query("key")` called with a key everywhere **except one no-key site:** `src/routes/chat/index.ts:254` (`streamStatusQuerySchema.safeParse(c.req.query())`) — the v5 widened `Record<string, string | undefined>` type must be verified against that schema (audit Finding 3, Phase 5 fix). Keyed sites already use `??` fallbacks.
- Custom `app.onError` at `src/routes/index.ts:206`. No non-Error `throw "…"` found (grep clean) — all throws are `Error` subclasses.
- No `hono/bun` adapter import, no `app.mount()`, no signed cookies, no `c.json(undefined)` literal. Server is `Bun.serve` directly (`src/services/server-listener.ts:126`).

**MCP usage (client only):**
- `src/services/mcp/manager.ts`: `new Client(...)` (`:405`), `client.connect(transport)` (`:485`), `client.callTool({name, arguments}, {signal, timeout})` (`:1309-1312`).
- Transports: `StdioClientTransport`, `StreamableHTTPClientTransport`, `SSEClientTransport` (`transport.ts:23-24`).
- Tool results flattened by `mcpContentToText(res)` (`tool-content.ts:42`) which reads **only `res.content`** — `structuredContent` is currently ignored.
- Tests: `tests/unit/mcp/mcp-connection.test.ts`, `mcp-manager.test.ts`, `mcp-elicitation.test.ts`, `tests/integration/mcp/mcp-v2.test.ts`, fixtures `echo-mcp-server.ts`, `silent-mcp-server.ts`, `mcp-http-fixture.ts`.

---

## 2. Phase 0 — Baseline (gate for everything)

**Goal:** a known-green starting point with exact numbers recorded.

1. Resolve dirty tree (owner decision: commit, stash, or fresh worktree). Record `git status`.
2. Run and record exact exit codes + counts: `bun run typecheck`, `bun run lint`, `bun run format:check`, `bun run test:locations`, `bun run test`, `bun run test:dom`, `bun run build`.
3. Record `bun outdated` output as the audit snapshot.

**Gate:** all green with recorded numbers. **Audit:** iceman-free reviews baseline evidence. **Rollback:** n/a (no changes).

## 3. Phase 1 — TypeScript 5.9 → 6.0

**Why 6.0 first:** official TS 7.0 RC guidance — code clean on 6.0 (with `stableTypeOrdering` on, no `ignoreDeprecations`) compiles identically on 7.0. Jumping 5.9 → 7.0 takes both change sets at once.

**Changes:**
1. `typescript`: `5.9.3` → latest 6.x (exact pin kept, matching current style).
2. Run typecheck; fix every new diagnostic at the root cause (no `any`, no `@ts-ignore`, no config weakening). Expected areas: stricter defaults surfacing latent issues.
3. If `ignoreDeprecations: "6.0"` is needed temporarily during the phase, it must be removed in Phase 2 — track it as a named TODO in the phase commit, not a silent suppression.

**Gate:** `bun run typecheck` exit 0 (all 4 projects), `bun run lint`, `bun run build` exit 0. **Audit:** iceman-free. **Rollback:** revert the single phase commit.

## 4. Phase 2 — TypeScript 6.0 → 7.0

**Changes:**
1. `typescript`: 6.x → 7.0.x (exact pin).
2. Verify each tsconfig against TS7 hard errors: `baseUrl` (already absent ✓), `moduleResolution: node/classic` (already `bundler` ✓), `target: es5` (already ESNext/ES2022 ✓), `esModuleInterop: false` (not set ✓), `rootDir` default `./` (noEmit everywhere — verify no emit-path assumptions in scripts).
3. **`types` fix (audit Finding 1, Critical):** set explicit `types` in the two projects that lack it (details in sub-list):
   - `web/tsconfig.node.json`: `types: ["node"]` (it typechecks `vite.config.ts`, which imports `node:path`).
   - `web/tsconfig.json`: audit which globals `web/src` actually needs (DOM lib is set; check for `process`/`Buffer`/`NodeJS` usage), then set the explicit list. `types: ["*"]` (old auto-include) is allowed **only** as a documented temporary compat step with a removal task — never silently.
   - Confirm `tests/tsconfig.backend.json` inheritance of root `["bun"]` still resolves under TS7; if `extends` inheritance of `types` changes, set it explicitly there too.
4. `noUncheckedSideEffectImports` defaults true — grep found no bare side-effect imports in `src/`/`web/src/`; re-verify with typecheck output.
4. Tooling compat (audit Finding 6): TS7 is the Go-native rewrite with **no stable programmatic compiler API until 7.1**. Verify the installed `typescript@7.x` package provides the `tsc` binary that `package.json` typecheck uses on Windows/Bun; record `tsc --version` and binary origin in the phase report. Scan the lockfile for tools that consume the TS compiler API (`ts-node`, `ts-patch`, `typescript-eslint` parser internals, etc.) — grep found none in `scripts/`, but the lockfile scan is the proof. Vite/rolldown and Biome do not use the TS API for builds. If any tool does need the old API, use the official `@typescript/typescript6` compat package for that tool only, as a documented owner-approved exception — never a silent workaround.
5. Remove any `ignoreDeprecations` left from Phase 1.

**Gate:** full `bun run verify` green. **Audit:** iceman-free (pay attention to: no weakened strictness, no new suppressions). **Rollback:** revert phase commit (back to 6.0).

## 5. Phase 3 — Hono 4.13.13 → 4.13.24 (patch)

**Changes:** version bump only (`^4.13.13` already allows it; update lockfile). No code changes expected.

**Gate:** `bun run verify` + smoke test of `/api/*` routes (conversations, folders, mcp, scheduler). **Audit:** iceman-free. **Rollback:** revert lockfile commit.

## 6. Phase 4 — MCP SDK 2.3.1 → 2.5.0

**Official 2.5.0 changes affecting this repo:**
1. **Tool result with `structuredContent` and no `content` now gets a text block** with serialized JSON (spec-recommended). Our `mcpContentToText` reads only `content` — after upgrade, such results will now also surface as text. **Behavior rule (audit Finding 4 — rewritten):** `content` remains the source of truth when present (including authored text alongside `structuredContent` — the existing fixture shape in `tests/fixtures/everything-server.ts:33-38`); fall back to `structuredContent` (JSON-stringified) **only when `content` is absent or empty**. Never drop authored text, never double-count. Unit tests must cover four shapes: structured-only, structured+text, structured+`content: []`, and text+structuredContent together (no-regression proof against existing assertions in `tests/integration/mcp/mcp-v2.test.ts`).
2. **New `@opentelemetry/api` dependency** (client+server). Telemetry off by default (`openTelemetry` opt-in — we will NOT enable it). Verify Bun installs it transitively (it is a regular dependency of the SDK); confirm it appears in `bun.lock`. No code change if it installs cleanly.
3. **Stricter Ajv/fast-uri 3.1.9** — rejects some `$id`/`$ref` forms. Risk: an external MCP server's schema rejected at connect/list time. Mitigation: integration test against `echo-mcp-server` fixture + a schema with `$ref` to confirm behavior; surface a clear error via existing logger if rejected (no silent swallow).
4. **`x-mcp-header` stricter checks** — server-side; we are client-only. No change; note in ADR.
5. New `logger` option on `Client` — **adapter spec (audit Finding 5):** TBAi's logger is `logger.info(scope, event, fields)` (`src/lib/logger.ts`), not the SDK logger shape. Phase 4 must define a typed adapter mapping SDK log levels/methods → TBAi `logger.*` with scope `mcp`, stable snake_case event names (e.g. `sdk_diagnostic`), structured fields, and **no secrets/message text** (AGENTS.md logging rules). Confirm the exact SDK logger type against the installed `@modelcontextprotocol/client@2.5.0` declarations during implementation. If the shape cannot be adapted without an `any` cast, **defer** the wiring (keep SDK `console` default = current behavior) and record the deferral in the ADR — never cast to satisfy the option.
6. Extensions API is experimental — **do not adopt**.

**Changes:** bump `@modelcontextprotocol/client`, `/core`, `/server` (dev) 2.3.1 → 2.5.0 (exact pins kept); `tool-content.ts` structuredContent handling + tests; `manager.ts` logger wiring; ADR entry in `docs/decisions.md` (AGENTS.md requires recording dependency decisions).

**Gate:** `bun run verify` + MCP suites (`tests/unit/mcp/*`, `tests/integration/mcp/mcp-v2.test.ts`) + live connect smoke against a real MCP server if available. **Audit:** iceman-free. **Rollback:** revert phase commit (pins back to 2.3.1).

## 7. Phase 5 — Hono 4 → 5.0

**Official breaking changes vs this repo:**
1. **ESM only** — Bun runtime, `moduleResolution: bundler` already ✓. No CJS anywhere in our build (`bun build --compile`). Verify Tauri sidecar build.
2. **`c.req.json()` returns `unknown`** — 56 call sites. Standard fix per official guide: pass explicit type `c.req.json<T>()` or keep Zod `safeParse` (accepts `unknown`). Sites doing `.catch(() => ({}))` then `safeParse` need no change. **Enumerated direct-property site (audit Finding 2):** `src/routes/server.ts:63-66` reads `body.port` on the raw result — fix by narrowing before access, with no assertion, e.g. `const body: unknown = await c.req.json().catch((): unknown => ({}));` then a runtime type guard (`typeof body === "object" && body !== null && "port" in body && typeof (body as Record<string, unknown>).port === "number"` or a Zod schema) before reading `port`. No `any`, no cast-to-silence. Re-grep for any other raw property access during implementation; the typecheck will surface them all.
3. **`c.req.query()` no-key form** — one site: `src/routes/chat/index.ts:254` (`streamStatusQuerySchema.safeParse(c.req.query())`). Verify the Zod schema accepts `Record<string, string | undefined>` under Hono 5 types; adjust the schema (not a cast) if needed. Keyed form unchanged.
4. **`c.json(undefined)` throws TypeError** — no literal sites found; audit dynamic sites (`c.json(row)` where row may be undefined) and guard explicitly (return 404 body instead).
5. **Non-Error throws → `onError`** — no string throws found ✓. Verify `app.onError` at `routes/index.ts:206` handles `err.cause` correctly.
6. **Runtime adapters → `@hono/*`** — we use none (direct `Bun.serve`) ✓. Verify no transitive `hono/bun` import via dependencies.
7. **Removed APIs** (`app.mount`, `app.fire`, `req.routePath`, etc.) — grep confirms none used ✓.
8. **Signed cookies** — not used ✓.
9. **Body cached as one source / `cloneRawRequest()` Content-Length** (audit Finding 9): audit routes for double-reads or mixed parse modes (`json()` + `text()` on same request) and any manual clone logic; `c.req.json()` now returns the same object every call. Expected: no impact (no such pattern found in audited routes), but the audit is part of the phase, not an assumption.

**Changes:** `hono` `^4.13.13` → `^5.0.0`; typed `c.req.json<T>()` where needed; explicit undefined guards; ADR entry.

**Gate:** full `bun run verify` + E2E workspace spec + manual smoke (start server, hit conversations/folders/mcp/scheduler routes). **Audit:** iceman-free. **Rollback:** revert phase commit (back to 4.13.24).

---

## 8. Cross-phase rules (non-negotiable)

1. **One phase = one commit.** Never bundle phases. Never move on with a red gate.
2. **Audit loop:** after each phase, iceman-free audits the diff + gate output. Phase is done only when audit passes with no Critical/Major findings. Minor findings get fixed or explicitly accepted by owner.
3. **No hacks:** no `any`, no `as unknown as`, no `@ts-ignore`, no weakened assertions, no config relaxation to get green. If a rule is genuinely wrong for a site, the suppression states why (AGENTS.md §6b).
4. **Prove guards can fail:** for each new/changed guard, introduce the defect, watch the test fail, revert, watch it pass.
5. **Exact reporting:** real commands, exit codes, pass/fail/skip counts in every phase report. Every phase also records: `git diff` (full, reviewed), lockfile diff (`bun.lock` changes reviewed line-by-line), `tsc --version` output (Phases 1–2), and the backend build command `bun run build:backend` result (Phases 3–5, proves the Tauri sidecar path still compiles).
6. **No commit/push of a phase until its audit passes.** Push only on owner instruction.
7. **Dependencies:** exact pins stay exact where currently pinned (TS, MCP, Biome). Record each upgrade in `docs/decisions.md`.

## 9. Out of scope

- `@assistant-ui/*` train (frozen per AGENTS.md), `@opencode/client` 2.5.1, `ai` 7.1.4, `lucide-react` — separate plans if wanted.
- Adopting MCP extensions or OpenTelemetry (experimental/opt-in — explicitly not now).
- Hono v5 new features (`defineHandler`, JSX signals, `@hono/cli`) — migration only, no feature adoption in this plan.

## 10. Open questions for audit

1. Is TS 6.0-first the right path, or is direct 5.9 → 7.0 acceptable given configs are already prepared? (Plan assumes 6.0-first per official guidance.)
2. ~~Does Bun auto-install the new `@opentelemetry/api` peer?~~ **Answered (audit Finding 8):** `@opentelemetry/api` is a regular **dependency** (`~1.9.0`) of `@modelcontextprotocol/client@2.5.0` per the npm manifest — Bun installs it transitively. Phase 4 verifies it appears in `bun.lock`; no explicit add unless lockfile evidence shows otherwise.
3. Hono 5: any transitive `hono/bun` or CJS dependency in our tree that breaks ESM-only? (Check `bun pm why` / lockfile.)
4. ~~Should MCP `logger` wiring be in Phase 4 or deferred?~~ **Answered (audit Finding 5):** Phase 4 only with the typed adapter spec in §6.5; otherwise defer and record. Never an `any` cast.

---

## 11. Audit changelog

**Round 1 (iceman-free, FAIL):** 1 Critical (`types` default-break missed for `web/tsconfig.json` + `web/tsconfig.node.json`), 1 Critical (`c.req.json()` direct-property site `server.ts:63-66` under-specified), 4 Major (no-key `query()` site `chat/index.ts:254`; MCP `structuredContent` rule ambiguous; MCP logger adapter unspecified; TS7 compiler-API impact understated), 4 Minor (counts 55→56, transport line ref, `@opentelemetry/api` peer→dependency wording, body-cache audit, concrete gate commands). All addressed in v2 above. Pending re-audit.
