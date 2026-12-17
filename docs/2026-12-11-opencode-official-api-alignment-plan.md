# OpenCode official-API alignment + Service API adoption — Plan

**Status:** P0-P5 COMPLETE (committed `030fde4`, `fd3d008`, `548df09`, `b689fbd`, `ff5c760`, each audited by iceman-free). **P6 (config edit surface) is ON HOLD** - the write mechanism needs an owner decision (see P6 and O3). Not implementation authorization.
**Date:** 2026-12-11 (P6 added 2026-12-12)
**Branch:** `ui-foundation-upgrade` (local; ahead of origin by the 2026-12-11 upgrade commits)
**Coder / auditor loop:** Muse Ember 1.1 Free (max) implements a phase; iceman-free audits it; a phase is not done until its audit passes with zero Critical/Major findings.

## 0. Existing plans checked (why this is a new file)

| Plan | Status | Overlap |
|---|---|---|
| `docs/2026-11-16-opencode-durable-recovery-plan.md` | Implemented (pinned 2.2.6) | Reconnect/recovery behavior we must keep |
| `docs/2026-10-23-opencode-retry-and-recovery-plan.md` | Implemented | Retry visibility/restoration |
| `docs/2026-11-10-opencode-recovery-improvement-plan.md` | Implemented roadmap | Historical SDK adoption audit |
| `docs/TBAi-OpenCode-Hybrid-Runtime-Plan-Revision-24.md` | Plan only, nothing implemented | Registration read/probe design |
| `docs/dependency-upgrade-plan.md` | Implemented (TS/Hono/MCP) | Does NOT cover `@opencode/client` |

None covers adopting the official **Service API** or aligning the client version. This is the single authoritative plan for that work. It does not modify the plans above; their reconnect/retry behavior is a requirement here, not a thing to rewrite.

## 1. Owner requirements (fixed)

- **R1 - Current OpenCode only.** No support for older OpenCode server versions. Legacy compatibility paths may be deleted once the modern path is proven.
- **R2 - Auto-reconnect and auto-retry keep working.** The official event stream is live-only (no replay, no auto-reconnect per `https://opencode.ai/docs/build/client`); TBAi's own reconnect + durable resync layer stays and must be regression-tested in every phase.
- **R3 - Coexistence preserved.** Paseo, OpenChamber and TBAi keep working against the same OpenCode service and shared database as today: adopted services are read-only, foreign processes are never stopped, shared sessions are never deleted, and the DB ownership lease stays.
- **R4 - Align with the official API instead of hand-rolling** wherever the official API provides the standard capability.
- **R5 - Full config edit surface (P6).** The OpenCode Configuration page must be able to edit the WHOLE configuration, not just permission rules, and saves go through the official config-update endpoint (owner decision 2026-12-12). Existing read behavior, redaction and per-rule preservation stay.

## 2. Evidence

- Official API reference: `https://opencode.ai/docs/build/api` (212 operations, 612 schemas; OpenAPI at `https://opencode.ai/docs/openapi.json`).
- Official client guide: `https://opencode.ai/docs/build/client` (`OpenCode.make`, event stream semantics, `@opencode/client/service`).
- Installed Service API declarations (`node_modules/@opencode/client/dist/service.d.ts`): `Service.discover({file, version})`, `ensure({file, version, command, env, onStart})`, `stop({file, pty})`, `headers(endpoint)`; `Endpoint {url, auth:{type:"basic",username,password}}`; `Info {id, version, url, pid, password}`.
- Repo facts (source-verified): `src/services/opencode/client.ts` uses the official client; `proxyRoutes.ts` is a drift-tested allowlist; `registration.ts` documents the **B1** decision to NOT call `Service.discover/ensure/stop`; `serverManager.ts` spawns with `--port 0`, reads the child's port announcement (`listening.ts`), attaches a Windows job object and a SQLite ownership lease; `configDocument.ts` already reads config through official `GET /api/config`; `web/src/features/opencode/v2Client.ts` already uses official `OpenCode.make` against the TBAi proxy.
- Version drift: `@opencode/client` 2.2.6 (root + web pins) vs running server 2.5.1; `web/src/features/opencode/sync/historyReplay.ts` documents an invariant pinned to OpenCode 2.0.22/2.0.32.

## 3. Decisions

- **D1 - Adopt the official Service API as the registration/auth/lifecycle authority** for the profiles TBAi owns, reversing decision B1 (documented in `registration.ts`). The reversal is recorded in `docs/decisions.md` with the reasons and how the two original objections are kept solved:
  1. *Second parse authority:* Service becomes the ONLY parser; TBAi's duplicate parser is deleted in the same phase (never kept beside it).
  2. *Taking over a foreign process:* `ensure`/`stop` are only called for the TBAi-owned managed profile; an adopted service uses `discover` read-only and is never stopped or restarted by TBAi.
- **D2 - Target the current API only** (R1). The managed/adoption version floor moves to the running stable version (2.5.1) once P1 proves it; legacy era paths are removed in P5.
- **D3 - Keep TBAi's reconnect/retry/resync layer** (R2). Service API adoption changes discovery/auth/lifecycle only, never the event pipeline or history replay.
- **D4 - Keep TBAi's own policy layer** on top of the official API: which profile, when to start, consent, workspace scoping (`x-opencode-directory`), loopback-only, credential redaction, DB lease. Official API owns mechanism; TBAi owns policy.
- **D5 - Deliberately not adopted:** `/api/worktree` (TBAi's workspace model is its own SQLite authority), `/api/pty` + `/api/shell` (TBAi owns its terminal boundary), plugin RPC/extensions. (`PATCH /api/experimental/config` was listed here until 2026-12-12; the owner reversed that for the config edit surface - see D7.)
- **D7 - Config edits: write mechanism ON HOLD (owner decision 2026-12-12, amended 2026-12-12 after verifying the installed contract).** The owner wants a Codeg-style sectioned settings interface with a full edit surface. Verified fact: the official update operation (`client.experimental.config.update`, `PATCH /api/experimental/config`) accepts only `ExperimentalConfigUpdateInput` = `{ shell?, agents?: { [name]: { model? } }, experimental?: { mcp_apps?, env_secrets? } }` (`node_modules/@opencode/client/dist/promise/generated/types.d.ts`; `promise/client.d.ts:192,199`). It CANNOT edit providers, permissions, MCP servers, the default model, instructions, commands, skills, plugins, formatter or LSP. Peer evidence: OpenChamber and Codeg expose full settings because they own the agent's config directory and write its files, not because of an HTTP API. Therefore "full edit surface through the official endpoint" is impossible; the owner is deciding between (a) official endpoint only (limited), (b) a TBAi-owned config folder that TBAi imports and edits (full surface), or (c) both. Until that decision: no P6 code. The endpoint is experimental and global-effect; any chosen path must warn before saving, detect unavailability, and surface per-field server errors.
- **D6 - Windows process ownership must be proven before P4.** If `Service.ensure` spawns in a way that defeats kill-on-close (job object), the owner decides explicitly between accepting the lifecycle change (documented) or keeping TBAi's spawn for the managed child and using Service only for discover/headers. No hidden workaround.

## 4. Phases

### P0 - Baseline
Record `git status`, `bun outdated` snapshot for `@opencode/client`, and exact gate numbers from `bun run verify` on the current tree.
**Gate:** verify exit 0 with recorded counts. **Audit:** iceman-free. **Rollback:** none (no changes).

### P1 - Client alignment + contract re-verification
1. `@opencode/client` 2.2.6 → the running server's version (2.5.1) exact, root and web.
2. Re-run both proxy-allowlist drift tests; reconcile `OPENCODE_PROXY_ROUTES` against the real client (add/remove exactly what the client produces).
3. Re-verify the `historyReplay` invariant against installed 2.5.1 sources; update the cited version.
4. Re-run the OpenCode suites and `bun run verify`.
**Gate:** full verify + OpenCode integration suites exit 0. **Audit:** iceman-free. **Rollback:** revert the phase commit.

### P2 - Official types and auth headers
1. Registration record uses the official `Info`/`Endpoint` shape (policy checks - loopback, byte cap, redaction - remain TBAi-owned).
2. `Service.headers(endpoint)` (or `Endpoint.auth`) replaces the hand-built basic-auth header, with the same origin binding.
**Gate:** auth + registration unit/integration tests green; verify exit 0. **Audit:** iceman-free.

### P3 - `Service.discover` for adopted services (read-only)
1. Adopted discovery goes through `Service.discover({file, version})`; TBAi never calls `ensure`/`stop` on it (R3).
2. Parity tests between the old parser and the official result before deletion; then DELETE the duplicate parser (D1.1).
**Gate:** adopted-mode integration tests green; verify exit 0. **Audit:** iceman-free (must show the old parser is gone, not kept beside).

### P4 - `Service.ensure`/`stop` for the managed service
Prerequisite: evidence about spawn semantics, detached behavior and job-object ownership from the installed 2.5.1 package (D6). Then:
1. Managed start/stop through `Service.ensure`/`stop` with TBAi's registration file per profile, version predicate matching R1, TBAi-resolved binary, and TBAi env.
2. Ownership policy: only stop a registration whose pid is the child TBAi started or registered.
3. Live smoke: start, reconnect, stop, restart; verify auto-reconnect during a service restart (R2).
4. ADR recording the B1 reversal and the D6 outcome.
**Gate:** full verify + live lifecycle smoke. **Audit:** iceman-free. **Rollback:** revert the phase commit (old spawn path retained until this commit).

### P5 - Drop legacy version support + delete dead machinery
1. Raise the floor to 2.5.1; remove legacy era/version branches (R1).
2. Delete port-allocation/announcement/readiness machinery only where the Service API now owns it.
3. Full reconnect/retry regression (R2) and shared-DB coexistence check with another client running (R3).
**Gate:** full verify + OpenCode suites + coexistence smoke. **Audit:** iceman-free.

### P6 - Full config edit surface - **ON HOLD pending owner decision (D7, R5)**

> **HOLD (2026-12-12).** Verified against the installed `@opencode/client@2.5.1`: the official update input is only `{ shell?, agents?: { [name]: { model? } }, experimental?: { mcp_apps?, env_secrets? } }`. A full edit surface is therefore impossible through the official endpoint alone. The owner is thinking about the write mechanism: (a) official endpoint only, (b) TBAi-owned config folder (import current settings once, then edit everything there), or (c) both. No P6 implementation starts until this is decided. OpenChamber and Codeg expose full settings because they own the agent config directory, not because of an API.

Current state (source-verified 2026-12-12): the page (`web/src/features/opencode/OpenCodeConfigPage.tsx`) edits permission rules only; the backend route (`src/routes/opencode.ts`) reads via official `GET /api/config` but refuses every write through `configWritePolicy.ts`; a file writer exists (`writeOpenCodeConfigDocument`) but must not be the user-edit path any more.

**Invariants P6 must keep** (AGENTS.md "Correctness invariants", applied here):
- The server is the authority: after a save, re-read from `GET /api/config` and show what the server reports - never assume the patch applied.
- A failed read or a failed patch is an error state, never an empty or "saved" success.
- A redacted secret is not a value: never write a placeholder back, and never let an unrelated field change because of a redaction.
- One failed field or section does not erase the others: per-field server errors are shown in place, the rest of the form stays intact.
- Live state comes from the live server: the page reflects a stale document by refusing concurrent saves, not by guessing.
- R2/R3 are unaffected: this phase does not touch reconnect/retry, process lifecycle, or the shared service.

**What P6 deletes (no dead code):** the file-write path for user edits (`configWritePolicy.ts`, `writeOpenCodeConfigDocument` and their tests) once nothing uses them, and any page state that only existed to model the refused writes. The no-orphan gate must pass.

1. **P6.1 - Backend update path.**
   - Locate the official config-update operation in the installed `@opencode/client@2.5.1` (it is the `PATCH /api/experimental/config` route) and call it through the official client over the existing origin-bound transport. No hand-built HTTP, no file writes.
   - Read-modify-write with a **diff**: the browser sends only the fields the user changed; the server re-reads the current document, applies the diff to its own copy, and patches only the changed subtree.
   - **Secret safety:** the read projection is redacted. A redacted placeholder must never be written back over a real secret: a field whose displayed value is redacted is excluded unless the user entered a new value.
   - **Optimistic concurrency:** record a hash of the document the user saw; before patching, re-read and refuse with a clear "config changed, reload" error if it differs.
   - Detect an unavailable endpoint (404/unsupported) and return a typed state; never fall back to file writes.
   - Retire `configWritePolicy.ts` + `writeOpenCodeConfigDocument` once nothing uses them (no dead code, no-orphan gate).
2. **P6.2 - Page form (full surface).**
   - Sectioned form covering every top-level section the official config schema exposes (model, small_model, providers, agents, permissions, mcp, commands, skills, plugins, instructions, references, formatter, lsp, ...), driven by the official schema shape where available, with a **raw JSONC editor** as the escape hatch for keys the form does not know.
   - Keep the guided permission-rule editor (per-row save, index preservation) inside the permissions section.
   - Per-section dirty state and an explicit Save; a persistent notice that saves apply to every app sharing this OpenCode install.
   - Loading / empty / malformed / endpoint-unavailable / validation-error states all rendered.
3. **P6.3 - Verification and docs.**
   - Unit: diff computation, redaction round-trip (never write a placeholder), concurrency refusal, unsupported-endpoint state.
   - Integration against the real 2.5.1 server: read, patch one field, verify the server reports the change, verify an invalid patch surfaces the server error, verify no TBAi file write occurred.
   - DOM: full form render, dirty tracking, save flow, error states, permission editor still works.
   - ADR in `docs/decisions.md` for D7; update `docs/opencode*.md`/security notes if they describe config writes.
   - A module-level doc (e.g. `docs/opencode-config-edit.md`) owning the edit surface: what is editable, the redaction/concurrency rules, the global-effect warning, and the failure states. Future agents read this before touching the page.

**Gate:** full `bun run verify` + OpenCode suites + DOM tests + live smoke (edit a setting, observe it applied, restore it) with exact counts. **Audit:** iceman-free. **Rollback:** revert the phase commit (the page keeps today's read-only behavior until P6 lands).

## 5. Cross-phase rules

1. One phase = one commit; never start the next phase on a failed gate.
2. No hacks: no `any`, no `as unknown as`, no `@ts-ignore`, no weakened assertions, no config relaxation.
3. Prove guards can fail (introduce the defect, watch it fail, revert).
4. Report exact commands, exit codes and counts.
5. Never delete or weaken an existing reconnect/retry test; if one is obsolete, evidence goes in the commit message.
6. Do not push unless the owner asks.

## 6. Out of scope

- Hono/TypeScript/MCP upgrades (done, see `docs/dependency-upgrade-plan.md`).
- Feature adoption from OpenCode 5.x/2.5 (extensions, telemetry, `defineHandler`).
- TBAi workspace/panel redesign.

## 7. Open owner decisions

| ID | Decision | Recommendation |
|---|---|---|
| O1 | Accept a lifecycle change if official spawn defeats job-object kill-on-close (D6)? | **RESOLVED 2026-12-11: Option B** (TBAi keeps process ownership) |
| O2 | Delete legacy version support in P5 after the Service API is proven? | **RESOLVED: yes**, done in P5 |
| O3 | Config writes: which mechanism for the full edit surface? | **ON HOLD 2026-12-12** - the official endpoint only covers 4 fields; owner is deciding between official-only, TBAi-owned config folder, or both (D7, P6) |
