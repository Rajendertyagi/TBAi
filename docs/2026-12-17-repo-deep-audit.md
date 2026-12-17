# TBAi Deep Repository Audit

**Date:** 2026-12-17  
**Branch:** `ui-foundation-upgrade` (`HEAD` at `c3dea98`)  
**Scope:** Full-repo line-by-line audit across backend (`src/`, 56,538 LOC / 177 files), frontend (`web/src/`, 84,841 LOC / 409 files), Tauri 2 desktop shell (`src-tauri/src/`, 1,429 LOC / 2 files), and tests (`tests/`, 199,040 LOC / 774 files).

---

## 1. Executive Summary & Engineering Strengths

The engineering baseline is unusually strong for a ~142.8k LOC application:

- **Static hygiene:** Zero `@ts-ignore`, zero `@ts-expect-error`, zero `eval()` / `new Function()`, and zero `TODO` / `FIXME` / `HACK` comments across all production code (`src/` and `web/src/`).
- **Type & lint gates:** `strict: true` and `strictNullChecks: true` are enforced across backend, web, and test tsconfigs; Biome runs with recommended rules and `--error-on-warnings`.
- **Core infrastructure:** SQLite WAL + `foreign_keys=ON` + `busy_timeout` + FTS5 (`src/db/index.ts`), Windows Job Object child-process lifecycle (`src/index.ts:27`, `src-tauri/src/shell_job.rs`), bounded resumable chat streams, and symlink-aware workspace confinement (`resolveSafe` in `src/services/tools.ts:153`).

The findings below are concrete defects, runtime hazards, security gaps, and structural debt verified directly in source.

---

## 2. P0 — High-Severity Bugs & Runtime Hazards

### P0-1. Tauri startup command blocks the main UI thread
- **Location:** `src-tauri/src/main.rs:848-876` (`get_api_endpoint`)
- **Finding:** `get_api_endpoint` is declared as a synchronous `#[tauri::command] fn` (not `async fn`) and loops `std::thread::sleep(Duration::from_millis(100))` for up to `STARTUP_TIMEOUT` (25 seconds).
- **Impact:** In Tauri 2, synchronous commands execute on the main UI thread, freezing the WebView2 window and message pump while waiting for the Bun sidecar to report ready.
- **Fix:** Change `get_api_endpoint` to `async fn` and wait off the main thread (using `tauri::async_runtime` / async sleep or a channel/notifier).

### P0-2. Synchronous `powershell.exe` spawns freeze the Bun event loop
- **Location:** `src/services/tools.ts:587` (`runPowershellJson` / `runProcesses`) and `src/services/tools.ts:620` (`runKill`)
- **Finding:** Both functions call `Bun.spawnSync(["powershell.exe", "-NoProfile", "-Command", ...])`.
- **Impact:** Cold-starting `powershell.exe` on Windows typically takes 300–1,000ms+, blocking the single-threaded Bun HTTP/SSE server and stalling every active AI stream, OpenCode SSE connection, and MCP heartbeat during execution.
- **Fix:** Convert `runPowershellJson`, `runProcesses`, and `runKill` to async `Bun.spawn` (consistent with `runBash` at `src/services/tools.ts:354`).

### P0-3. Existing `agent-browser` service shares one global session across all projects
- **Location:** `src/services/browser.ts:47-62` (wired via `src/tools/index.ts:44`)
- **Finding:** `resolveBrowserNamespace` derives a single `AGENT_BROWSER_NAMESPACE=tbai-<hash(DATA_DIR)>` for the entire TBAi install, with no per-project `--session` and no per-project `--profile`.
- **Impact:** Direct Chat browser tool calls in Project A and Project B share cookies, `localStorage`, tabs, and DOM state (guaranteed cross-project context mix). Sharing a profile across multiple sessions also triggers Chrome `DevToolsActivePort` collisions (`vercel-labs/agent-browser#896`).
- **Fix:** Replace/unify with the per-project `ProjectScopeKey` session manager (`--session tbai-<hash>` + unique `--profile <dataDir>/browser-profiles/tbai-<hash>`) defined in `docs/2026-12-16-unified-right-panel-plan.md`.

### P0-4. Redundant B-tree index on full message bodies
- **Location:** `src/db/index.ts:487`
- **Finding:** `CREATE INDEX IF NOT EXISTS idx_messages_conv_content ON messages(conversation_id, content)` indexes the entire multi-kilobyte `content` column of every message in a B-tree—right above `conv_fts` (FTS5, `src/db/index.ts:492`), which already owns full-text search.
- **Impact:** B-tree indexes do not accelerate `LIKE '%term%'` substring queries, roughly double SQLite database size for long conversations, and add write amplification to every message insert/update.
- **Fix:** Drop `idx_messages_conv_content` in an additive boot migration (`DROP INDEX IF EXISTS idx_messages_conv_content`).

### P0-5. Tauri CSP blocks WebSocket streams and `srcDoc` preview iframes
- **Location:** `src-tauri/tauri.conf.json:34`
- **Finding:** Current CSP is `connect-src 'self' http://127.0.0.1:* http://localhost:*;` with no `ws://` allowance and no `frame-src`.
- **Impact:** Packaged Tauri WebView2 will block both the upcoming `Browser` WebSocket proxy (`ws://127.0.0.1:*` / `ws://localhost:*`) and `Preview` `<iframe srcDoc>` rendering.
- **Fix:** Add `ws://127.0.0.1:* ws://localhost:*` to `connect-src` and `frame-src 'self' blob: data:` to CSP.

---

## 3. P1 — Medium-Severity Correctness, Security & Desktop Issues

### P1-1. Cross-origin CSRF write gap on mutating `/api/*` routes (especially `/api/tools/*`)
- **Location:** `src/routes/index.ts:58-107`, `src/config/cors.ts:65-70`, `src/routes/tools.ts:67-122`
- **Finding:** `cors.ts` correctly documents that CORS only prevents cross-origin *reads*, not *writes*. Because `toolHandler` parses JSON via `c.req.json()` without enforcing `Content-Type: application/json` or rejecting disallowed `Origin` headers on state-changing HTTP methods, an untrusted browser tab could issue a simple `text/plain` `POST` to `http://127.0.0.1:<port>/api/tools/bash`, `/delete`, `/kill`, or `/write`.
- **Fix:** Add a lightweight middleware on `/api/*` mutations (`POST`, `PUT`, `PATCH`, `DELETE`) that returns `403` whenever an `Origin` header is present and `!isAllowedCorsOrigin(origin, servedPagePorts())`.

### P1-2. `setInterval` cleaned up with `clearTimeout`
- **Location:** `web/src/features/scheduler/SchedulerPage.tsx:134-137`
- **Finding:** Line 134 registers `const timer = setInterval(poll, 5000)`, but line 137 cleans it up via `clearTimeout(timer)`.
- **Impact:** Works incidentally in browser timer ID pools, but is a semantic bug and fragile under non-browser timer mocks.
- **Fix:** Change line 137 to `clearInterval(timer)`.

### P1-3. Unvalidated port in Tauri `update_verified_port` command
- **Location:** `src-tauri/src/main.rs:879-893`
- **Finding:** `update_verified_port(app, port)` accepts any `u32` without checking `port == 0 || port > MAX_PORT` (`MAX_PORT = 65535` is already defined at line 43) or verifying the backend instance on that port.
- **Fix:** Validate `(1..=MAX_PORT).contains(&port)` and reject invalid ports with `Err(...)`.

### P1-4. Unbounded OS thread per asset request & wildcard CORS in Tauri asset handler
- **Location:** `src-tauri/src/main.rs:211, 239, 912-917`
- **Finding:** `register_asynchronous_uri_scheme_protocol("app", ...)` calls `std::thread::spawn` for every single `app://localhost` request, and `handle_asset_request` attaches `access-control-allow-origin: *` to every response.
- **Fix:** Use `tauri::async_runtime::spawn_blocking` (bounded thread pool) instead of raw `std::thread::spawn`, and remove the wildcard `access-control-allow-origin: *` header.

### P1-5. Silent `catch {}` blocks hiding scheduler interruption failures
- **Location:** `src/services/opencode/scheduledExecution.ts:422, 452` and `src/routes/scheduler.ts:133`
- **Finding:** Empty `catch {}` blocks swallow errors when interrupting an OpenCode session on cancel/timeout or resolving a workspace path.
- **Fix:** Log caught errors at `warn`/`debug` with `normalizeError(err)` so stuck OpenCode sessions are observable in `/api/logs`.

### P1-6. Concentrated `as any` debt in scheduler tools
- **Location:** `src/services/scheduler/schedulerTools.ts:99-143, 224-225`
- **Finding:** 12 of the entire codebase's 36 `as any` casts live in this single file due to unnarrowed union access between Direct and OpenCode scheduler fields.
- **Fix:** Narrow on `engine === "opencode"` using a discriminated union or typed helper schema.

---

## 4. P2 — Architecture, Bundle & Repository Hygiene

### P2-1. Oversized "god files" slowing maintenance and audits
Largest production source files:
- `web/src/features/opencode/v2ThreadController.ts` — **3,469 LOC** (single ~3,000-line `createV2ThreadController` closure)
- `web/src/features/appearance/theme-data.ts` — 2,713 LOC (static data)
- `src/services/opencode/serverManager.ts` — 1,665 LOC
- `src/services/mcp/manager.ts` — 1,580 LOC
- `web/src/features/opencode/v2Events.ts` — 1,444 LOC
- `src/services/chat-streams/sqliteResumableStore.ts` — 1,441 LOC
- `src/services/opencode/sessions.ts` — 1,367 LOC
- `src-tauri/src/main.rs` — 1,265 LOC

**Recommendation:** Do not big-bang refactor; extract cohesive sub-modules incrementally only when modifying those files.

### P2-2. All 11 `@fontsource` families imported eagerly
- **Location:** `web/src/styles/globals.css:5-22`
- **Finding:** Every weight and unicode subset of 11 font families (`inter`, `roboto`, `open-sans`, `source-sans-3`, `plus-jakarta-sans`, `outfit`, `figtree`, `lato` [5 weights], `jetbrains-mono`, `fira-code`, `source-code-pro`) is unconditionally `@import`ed into `globals.css`.
- **Impact:** Inflates `dist/web/assets/` and packaged Tauri bundle size even though only 1 UI font and 1 monospace font are active at a time.

### P2-3. Tracked log/build artifacts and `docs/` bloat
- `verify-output.txt` (187 KB) is tracked in git root and should be removed from git + ignored in `.gitignore`.
- `docs/` is **10 MB** (larger than `src/` [2.5 MB] + `web/` [4.4 MB] combined) due to old plan revisions (`Revision-23`, `Revision-24`) and PNG screenshots (`docs/ui-redesign/screenshots/before/`).
- Local working tree (`D:\Temp\ai-chat-app`) currently contains 6 modified files and 13 untracked files/directories from prior sessions that should be triaged or cleaned up when convenient.

---

## 5. Recommended Action Sequence

1. **Hardening pass (small, high-ROI, low blast radius):**
   - `P0-1` (`async fn get_api_endpoint`), `P0-2` (async `Bun.spawn` in `tools.ts`), `P0-4` (drop `idx_messages_conv_content`), `P1-1` (Origin guard on `/api/*` mutations), `P1-2` (`clearInterval`), `P1-3` (port bounds check), `P1-4` (`spawn_blocking`), and untrack `verify-output.txt`.
2. **Unified Right-Hand Panel (`docs/2026-12-16-unified-right-panel-plan.md`):**
   - Naturally resolves `P0-3` (per-project `agent-browser` isolation) and `P0-5` (Tauri CSP update).
3. **Incremental debt paydown:**
   - Clean up `P1-5`, `P1-6`, `P2-1`, and `P2-2` opportunistically when touching those subsystems.
