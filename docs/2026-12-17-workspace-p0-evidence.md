# Workspace P0 evidence - Dockview feasibility (item 3)

Date: 2026-12-17. Branch `ui-foundation-upgrade`, HEAD `a24a5da`.
Scope: P0 item 3 of `docs/TBAi-project-aware-workspace-plan-2026-12-16.md` only.
No production code was changed.

## What was run

| Command | Result |
|---|---|
| `bun test --isolate --preload ./tests/setup/dom-preload.ts tests/dom/workspace/dockview-feasibility.spike.test.tsx` | **5 pass, 0 fail**, 74 `expect()` calls, 1 file, ~0.36 s |
| `bun run typecheck` | **exit 0** (root, tests backend, tests web, web, web node) |
| `bun run lint` | **exit 0** - 1444 files checked, 1 pre-existing info: `tests/dom/components/streamdown-mermaid-multi.test.tsx:284` `lint/complexity/noUselessFragments` (file unmodified in this tree; last touched by ancestor commit `8f778aa`). `biome check` on the new spike file alone exits 1 only because that info-level diagnostic counts in check mode; the repo gate is `bun run lint`, which passes. |
| `bun run format:check` | **exit 0** after formatting the new file |

Environment: bun 1.4.5, happy-dom 21.0.3, dockview-react **8.9.1** (declared by
`web/package.json`; installed in `web/node_modules` over bun's isolated store,
with dockview / dockview-core 8.9.1 resolved beside it).

## The test

`tests/dom/workspace/dockview-feasibility.spike.test.tsx` mounts the **real**
`DockviewReact` in happy-dom and asserts API/identity facts, not pixels:

1. **Two groups + serialize/restore.** One instance holds `chat:a` (center) and
   `tool:right` (right group). `api.toJSON()` yields two distinct grid leaves
   with chat's `activeView` still `chat:a`, and panel params intact.
   `api.fromJSON(saved, { reuseExistingPanels: true })` restores both panels,
   both groups, chat's id/params, and the **same chat host DOM node** - the chat
   host React mount count stays 1 with 0 unmounts.
2. **Control (version-specific characterization).** The same `fromJSON`
   *without* `reuseExistingPanels` remounts the host (mounts 2, unmounts 1), so
   the preservation proof above is discriminating, not a stuck counter.
3. **Live host across layout mutation.** Starting from chat only, the chat host
   mount count stays 1 across: adding the tool panel as a right group,
   activating it, `toolGroup.api.setSize({width: 320})`, moving the tool panel
   into the chat group, and moving it back out to a new right group. The chat
   panel object and its host DOM node keep their identity, and the chat group id
   never changes.
4. **Focus isolation.** With a small external store modelling the chatTabs
   active key (only chat-panel activations write it): activating the tool panel
   makes it Dockview's `activePanel`/`activeGroup`, sets chat `isActive` false,
   fires exactly `["tool:right"]`, and leaves the chat store and the chat host's
   rendered active key at `chat:a`. Activating chat afterwards fires `["chat:a"]`
   - the contract is live in both directions.
5. **Hoisted sibling RightPanel.** A plain `<aside>` sibling of the Dockview
   container changes width 240 -> 420 px and toggles to `position: absolute`.
   Across both changes the `DockviewApi` object, the `.dv-dockview` element, the
   chat host DOM node, the chat group id and the active panel are unchanged;
   mount count stays 1 with 0 unmounts.

Type note: `dockview-react` is resolvable at runtime only through
`web/node_modules`, and its `dockview` types are not resolvable from the root
test project (a known repo limitation). The test therefore declares the small
API surface it uses, copied from the installed dockview-core 8.9.1 declarations
(not guessed); the real library is exercised at runtime, so a drifted
declaration fails the test rather than the compiler. The serialized-layout type
is derived from the production `layoutPersistence` signature.

## What happy-dom cannot prove

happy-dom has no layout engine: `getBoundingClientRect` is zero, splitters
cannot be dragged, and a sibling's CSS width does not resize the Dockview
container. Therefore this spike does **not** prove real pixel geometry, real
splitter drags, or that a real Direct/OpenCode runtime (streams, composer,
OpenCode session) survives - only that its React host component is not
remounted. The chat host here is a stand-in component that counts mounts; the
Dockview content-lifetime contract it proves is host-agnostic.

## Exact real-browser step that remains (Playwright e2e)

Add to `tests/e2e/workspace/dockview-workspace.spec.ts`:

1. Seed two Direct conversations, add both to shared tabs, open one panel.
2. Split the second into a right-hand group via a real drag, then assert
   `boundingBox()` of the chat group and the tool group are non-zero, do not
   overlap, and sum to the Dockview container width.
3. Tag the `[data-testid="direct-chat-host"]` element for the chat panel, drag
   the splitter, activate the right group, and assert the tagged element is the
   same node (`evaluate` identity) with unchanged `data-thread-id`, while chat's
   composer draft and an in-flight response survive.
4. Mount the hoisted RightPanel beside `<main>`, resize it via its handle, and
   assert the `.dv-dockview` element and the tagged chat host are the same
   nodes, chat tab still active, and the chat group's bounding box narrowed by
   exactly the RightPanel width delta.

## Assumptions to confirm

- The "right tool panel" inside Dockview is a spike stand-in for the future
  workbench, which the plan actually hoists OUTSIDE Dockview. Keeping it inside
  for this spike is deliberate: it is the harshest case for layout mutations.
- "Preserves a live Direct/OpenCode host" is interpreted as React host identity
  (mount count + DOM node), not runtime state, which happy-dom cannot drive.

## P0 item 7 - profile persistence probe (2026-12-17)

Live check with the installed `agent-browser 0.45.1` in a throwaway namespace
(`AGENT_BROWSER_NAMESPACE=tbai-p0-probe`, session `p0probe`, profile under the
temp dir):

| Step | Observed |
|---|---|
| `agent-browser --session p0probe --profile <tmp> open about:blank` | launched; profile directory created (12 entries) |
| `agent-browser --session p0probe close` | `Browser closed` |
| reopen with the SAME `--profile` | launched; profile reused (12 entries, no collision) |
| `close --all` | `No active sessions` |

Conclusion: the `--profile` directory persists and is reused across daemon restarts. The
`agent-browser#896` same-profile collision and the `--allowed-domains` incompatibility are
upstream-documented and were NOT reproduced here; the posture (one profile per scope,
no allowlist) is decided in the plan, so this item verifies mechanics only.

## P0 item 1-2 - baseline record (2026-12-17)

- Local: full `bun run verify` exit 0 on the current code (6523 unit+integration pass, 1150 DOM pass); the commits since are docs-only.
- Remote CI: chronically red - `Verify` runs #277-#301 all failed (latest #301 = `6ef58ba`). Must be classified as environment/fixture vs code regression before workspace implementation; the local-vs-CI divergence points at the CI OpenCode binary (2.2.6 < required 2.5.1) and the tauri/e2e environment.

## P0 item 6 - install facts, dev side (2026-12-17)

`agent-browser doctor --json --quick --offline`: exit 0, 5 pass / 1 warn / 0 fail.

- CLI `0.45.1 (windows x86_64)` at `C:\Users\RTPC\.bun\bin\agent-browser.exe` (PATH).
- Chrome for Testing `159.0.8154.59` at `C:\Users\RTPC\.agent-browser\browsers\chrome-159.0.8154.59\chrome.exe` (cache `C:\Users\RTPC\.agent-browser\browsers`).
- State/socket dir `C:\Users\RTPC\.agent-browser`; no active daemons.
- warn: ffmpeg missing (only needed for `record`); info: no encryption key (auto-generated on first auth save).

**Packaged Tauri (proven 2026-12-17):** the toolchain exists on this PC (`rustc`/`cargo` 1.100.1, `tauri-cli` 2.12.3), the packaged build succeeds (`tauri build --target x86_64-pc-windows-msvc` -> `tbai-desktop.exe`), and the portable folder assembles exactly as the release workflow does: `TBAi-windows-x64-portable` = `TBAi.exe` (6.1 MB) + `tbai-server.exe` (119.8 MB) + loose `web/` + `build-info.json` = **140.7 MB** total. Smoke: launching `TBAi.exe` brings up the backend (`/api/server/instance` answered with an instanceId on port 3000) and the port is released after shutdown. Still open: the G1 WebView-origin check (`verify:packaged-origin`) needs `tauri-driver` + `msedgedriver`, which are not installed here.

## P0 item 8 - preview process probe (2026-12-17)

`Bun.serve` bound to `127.0.0.1` on an OS-assigned port (63205), answered `preview-ok`, stopped deterministically, and the same URL was refused afterwards. This proves loopback-only bind + deterministic stop/restart at the mechanism level; the managed supervisor itself ships in a later phase.

## P0 item 9 - OpenCode browser tool path (2026-12-17)

Spike files (test-only): `tests/fixtures/opencode-plugin/spike-session-context/index.ts`, `tests/integration/opencode/plugin-session-mapping.spike.test.ts`. Verified locally: **11 pass / 0 fail / 28 `expect()` calls**.

Plugin API facts (official OpenCode V2 docs + this repo):
- A custom tool's `execute(input, context)` receives the session identity from **context** (`context.sessionID`, `context.agent`, `context.messageID`, `context.signal`, `context.progress`) - never from model-supplied input.
- The plugin is a **directory** under `DATA_DIR` listed in the merged `OPENCODE_CONFIG_CONTENT` (`src/services/opencode/genuiProvisioning.ts:100-166`, `serverManager.ts:786-805`); a single-file path is skipped by OpenCode.
- `@opencode/client@2.5.1` (installed) is only the HTTP client; the in-process plugin SDK is `@opencode/plugin` (not a TBAi dependency). V1 plugins do not run in V2.
- Live load on the installed `opencode.exe 2.6.1`: `opencode plugin list --standalone` with the fixture directory logged `loading plugin ... entrypoint=file:///.../index.ts` - the directory form is accepted. `setup` execution (tool registration + invocation) needs a real model turn and is deferred.

Mapping (the load-bearing part):
- `(service owner, session id)` -> conversation through `conversationService.findByOpenCodeSession` (`src/services/storage/conversations.ts:246-275`) over the UNIQUE index (`src/db/index.ts:374-378`); owner canonicalized (`src/services/opencode/historyBoundary.ts:123-134`, null/legacy = `local`).
- Tests: two pairs resolve to their own rows; the same session under two owners resolves per owner; unknown id -> null despite an active conversation; subagent/child id -> null (never the parent); stale id after rebind -> null; wrong owner -> null; imported session -> its own row; a duplicate `(owner, session)` insert is refused by the index.

Deferred: a live turn invoking the tool (requires a provider/model), and scope derivation (`resolveWorkspaceScopeRef` does not exist in `src` yet - P1 work).

## P0 items 4-5 - browser stream relay spike (2026-12-17)

Scope: item 4 (the backend reads the stream port, connects upstream
server-side, serves a TBAi-owned loopback WebSocket relay with a capability
token and Origin allowlist plus negative tests, and never sends the upstream
port to the renderer) and item 5 (real page tabs, stream status, pointer input,
the message model and the actual frame payload). Test-only: no production code
changed.

Test: `tests/integration/workspace/p0-browser-relay.spike.test.ts`

| Test name | Result |
|---|---|
| `relays frames, status and url; forwards acks; keeps the upstream port private` | pass, 18 assertions |
| `rejects a downstream upgrade without the capability token` | pass (exact HTTP 401) |
| `rejects a downstream upgrade from a foreign Origin even with a valid token` | pass (exact HTTP 403) |
| `accepts a downstream upgrade from the allowed dev Origin (positive control)` | pass (exact HTTP 101) |

### What was run

| Command | Result |
|---|---|
| `$env:TBAI_P0_SPIKE_TMP='...'; bun test tests/integration/workspace/p0-browser-relay.spike.test.ts` | **4 pass, 0 fail**, 21 `expect()` calls, 1 file, **4.39 s** (JUnit report; 0 skipped) |
| `bun run typecheck` | **exit 0** (root, tests backend, tests web, web, web node) |
| `bun run lint` | **exit 0** - 1445 files, only the pre-existing info `tests/dom/components/streamdown-mermaid-multi.test.tsx:284` (unmodified here) |
| `bun run format:check` | **exit 0** - 1445 files |

Environment: Windows, bun 1.4.5, `agent-browser 0.45.1` on PATH, Chrome for
Testing 159.0.8154.59 (agent-browser's managed download), throwaway namespace
`tbai-p0-ws-spike`, a fresh `--profile` directory per run under the approved
temp dir. The suite runs `agent-browser doctor --json` at load and
`describe.skipIf` skips every test when the binary or `chrome.installed` is
missing - a CI machine without a browser stays green instead of failing.

### Observed stream protocol (live, 0.45.1)

Collected downstream message types in one run, in arrival order:
`status, tabs, status, frame, command, url, result, tabs`. The `command`/`result`
pair mirrors CLI activity into the stream; nothing here relies on it.

| Message | Payload |
|---|---|
| `status` | `{connected:true, engine:"chrome", recording:false, screencasting:false, viewportWidth:1280, viewportHeight:720}` - a second status flips `screencasting` to true |
| `tabs` | `[{active:true, keep:"throttled", label:null, tabId:"t1", targetId:"<32 hex>", title:"about:blank", type:"page", url:"about:blank"}]` |
| `frame` | `{type:"frame", seq:1, data:"<base64 JPEG, ~6 KB>", metadata:{deviceWidth:1264, deviceHeight:569, ...}}` - keys are exactly `data, metadata, seq, type` |
| `url` | `{type:"url", url:"http://127.0.0.1:<relay>/page?n=1", timestamp:<epoch ms>}` after navigation |

The frame metadata really differs from the status viewport (**1264x569** vs
**1280x720**): live proof for the plan's rule that input mapping must use the
frame's `deviceWidth`/`deviceHeight`, never the configured viewport.

`stream status --json` returned
`{"success":true,"data":{"connected":true,"enabled":true,"port":<n>,"screencasting":false,...},"error":null}` -
the stream auto-started on an OS-assigned port. The test's `stream enable`
fallback exists but was not exercised on this run.

### The relay proof

The test starts `Bun.serve` on 127.0.0.1 with `fetch(req, server)` +
`server.upgrade()` + `websocket` handlers (a plain Hono route cannot upgrade).
The upstream client is a server-side `new WebSocket("ws://127.0.0.1:<port>/?pacing=ack&maxFps=10")`;
Bun's WebSocket client sends no Origin header by default (checked against a
throwaway `Bun.serve` that echoed the upgrade headers: `origin: null`), which is
why the upstream accepts it. One downstream test client connects through the
relay.

Discriminating assertions (one test):
- with an unacked frame in flight, navigating the page produces **no second
  frame for 1.5 s** (ack pacing holds), while the `url` message still arrives on
  the separate ordered channel;
- after `{"type":"ack","seq":N}` is forwarded, the replaced newer frame arrives
  with a greater `seq` - the ack really crossed the relay;
- a relayed `{"type":"input_mouse","eventType":"mouseMoved","x":80,"y":60}`
  moves the real page's marker to `80,60`;
- every frame carries a positive `deviceWidth`/`deviceHeight`, a base64 JPEG
  (`/9j/`) payload and a strictly increasing `seq`;
- no downstream message contains `:<upstreamPort>` or
  `127.0.0.1:<upstreamPort>` (the frame image and capture timestamp are redacted
  before the scan - a digit run in base64 is not an address).

Guard-failure proof: with the relay's ack forwarding temporarily removed, the
test fails with `timed out after 20000ms waiting for a stream message; saw:
status, tabs, status, frame, command, url, result, tabs`; restored, 4 pass. The
upgrade negatives are asserted as exact HTTP status (401 / 403 / 101), so a
removed token or Origin check flips a test rather than passing quietly.

### What could not be proven

- The packaged Tauri webview Origin. Only `http://localhost:5173` (the Vite dev
  origin) is exercised. The relay allows a request with no Origin because the
  token is the auth for server-side callers; requiring an Origin
  unconditionally needs the real packaged origin observed in P0 - still open.
- Tab-ref reconciliation across a daemon restart (`t<N>` vs CDP target id).
  Both ids were observed on one tab; no restart was performed in this bounded
  spike.
- Reconnect/crash recovery, multi-client fan-out, backpressure under a slow
  client, and the `AGENT_BROWSER_STREAM_MAX_WIDTH`/`MAX_HEIGHT` caps.

### Assumptions to confirm

- The capability token travels as a query parameter in the spike. Its
  production shape (short-lived, bound to the resolved `WorkspaceRef` and the
  app instance, presented at upgrade) is a P3 decision.
- The relay's no-Origin acceptance is a spike simplification, not a final
  security posture.

## P3c - G1 packaged-origin verification status (2026-12-19, HEAD e8b1876)

**G1 status: GATED, not run.** `bun run verify:packaged-origin` drives the
packaged Tauri WebView through `tauri-driver` paired with the `msedgedriver`
that matches the installed WebView2 runtime. Neither is installed on this
machine, so the live origin observation stays skipped by decision 8; nothing
was installed for it.

What is verified in process instead (`tests/unit/config/`):

- `packaged-origin-allowlist.test.ts` (10 tests) - `PACKAGED_APP_ORIGINS` is the
  exact set the CORS policy trusts when no page port is served: it contains
  `EXPECTED_PACKAGED_ORIGIN` (`http://app.localhost`, imported from the G1 script
  so the allowlist and the verifier cannot drift), every entry is a bare
  localhost origin with no wildcard/path/query/fragment, every entry is accepted
  by `isAllowedCorsOrigin(origin, [])`, a loopback origin is trusted only for a
  served port, and foreign origins (`https://evil.example`,
  `http://app.localhost.evil.example`, `http://app.localhost:80`,
  `http://app.localhost/evil`, an opaque `null`, an empty Origin) are refused.
- `tauri-csp.test.ts` (4 tests) - parses `app.security.csp` from
  `src-tauri/tauri.conf.json` into directives and asserts, tolerant of
  formatting/order, that no directive is declared twice; `connect-src` allows
  `'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*`
  (the Browser relay WS, with no bare `ws:`/`*`); `frame-src` allows
  `'self' blob: data:` (the sandboxed Artifact iframe); and `img-src` allows
  `http://127.0.0.1:* http://localhost:*` (the screenshot media route
  `/api/workbench/screenshots/:id`).

| Check | Result |
|---|---|
| `bun test --isolate tests/unit/config/packaged-origin-allowlist.test.ts tests/unit/config/tauri-csp.test.ts` | **14 pass, 0 fail**, 68 `expect()` calls, 2 files |
| Guard-failure proof: same tests in a scratch detached worktree with `http://app.localhost` removed from the allowlist and `ws://localhost:*`, `frame-src data:` and the `img-src` loopback pair removed from the CSP | exactly those 4 tests fail (**10 pass / 4 fail**); worktree removed afterwards |
| `bun run typecheck` | **exit 0** |
| `bun run lint` | **exit 0** - 1553 files, 1 pre-existing info: `tests/dom/components/streamdown-mermaid-multi.test.tsx:284` |
| `bun run format:check` | **exit 0** - 1553 files |

What a future G1 run must do, once the drivers exist (Windows machine with a
packaged app):

```
bun run verify:packaged-origin
```

With defaults it drives `TBAi-windows-x64-portable/TBAi.exe`; otherwise pass
`--app=<exe>`, `--driver=<tauri-driver>` and `--native-driver=<msedgedriver>`
(or `TAURI_DRIVER` / `EDGEDRIVER`). It must observe the WebView origin exactly
`http://app.localhost`, read `GET /api/server/instance` from inside that
origin, and match its instance id against the direct `127.0.0.1` read.

## P3c - OpenCode browser plugin delivery probe (2026-12-19, HEAD e8b1876)

Finding 1 of the P3c audit: the delivery path through the merged
`OPENCODE_CONFIG_CONTENT` was not proven end to end - the automated suites
import the emitted module directly - and the recorded evidence was
contradictory (`plugin list --standalone` printed "No plugins found" while the
debug log showed `loading plugin`). This probe closes that with a REAL
isolated `opencode serve` started with the exact env TBAi's managed child gets.

### Command and environment

Binary: `D:\Coding\OpenCode\opencode.exe`, **`opencode v2.6.3`** (the server's
`/api/info` also reports `"version":"2.6.3"`). Scratch script outside the repo
(nothing added to the tree), bun 1.4.5, Windows.

- `DATA_DIR` = a fresh temp dir. The script imports
  `browserPluginProvisioningEnv()` and passes the resulting
  `OPENCODE_CONFIG_CONTENT` to the child. In the chained run it first calls
  `genuiProvisioningEnv()` and merges the browser plugin ONTO that value,
  exactly as `serverManager.ts` does.
- Isolated `OPENCODE_CONFIG_DIR`, `OPENCODE_DATA_DIR`, `OPENCODE_CACHE_DIR`,
  `XDG_{CONFIG,DATA,CACHE,STATE}_HOME` under the same temp dir.
- Inherited `OPENCODE_CONFIG`, `OPENCODE_PASSWORD`, `OPENCODE_SERVER_PASSWORD`,
  `OPENCODE_CLIENT`, `OPENCODE_SESSION_ID`, `OPENCODE_LOG_DIR`,
  `OPENCODE_TERMINAL` and every `OPENCHAMBER_*` variable are REMOVED from the
  child env. Without that, the host agent's own OpenChamber config loads its
  plugins instead - the first attempt did exactly that and proved nothing.
- Command: `opencode serve --hostname 127.0.0.1 --port <n> --print-logs --log-level debug`,
  then `GET /api/plugin` (Basic auth, password printed by the server) to boot
  the location.

### Observed

Plain run, the child's `OPENCODE_CONFIG_CONTENT`:

```json
{"plugins":["<tmp>\\tbai-data\\opencode-browser-plugin"]}
```

Chained run (what a managed start really builds):

```json
{"instructions":["<tmp>\\tbai-data\\opencode-genui\\genui-compact.md"],"skills":{"paths":["<tmp>\\tbai-data\\opencode-genui\\skills"]},"plugins":["<tmp>\\tbai-data\\opencode-browser-plugin"]}
```

Server log in both runs:

```
msg="loading plugin" id="<tmp>\\tbai-data\\opencode-browser-plugin"
  entrypoint=file:///<tmp>/tbai-data/opencode-browser-plugin/index.ts
```

The directory form IS loaded through `OPENCODE_CONFIG_CONTENT.plugins`; no
alternate delivery form is needed. `GET /api/plugin` still answered
`200 {"location":{...},"data":[]}`, and `opencode plugin list --standalone`
still printed `No plugins found` in the same env that logged `loading plugin` -
so the contradiction is resolved: those surfaces enumerate PACKAGE plugins
only; a local directory plugin is loaded without being listed. The
`loading plugin` line is the load evidence, not the list.

Setup execution: a variant run appended a marker write AFTER
`ctx.tool.transform(...)` resolved in the emitted entry point. The marker
appeared, so `setup()` completed and both tool registrations were accepted by
2.6.3's transform contract. That run answers "did setup execute" only; the
delivery proof above is the unmodified module.

### Binary version vs the plan (minor finding 3)

The plan pinned `opencode.exe 2.6.1`; the installed binary is **2.6.3**. Repo
policy is a minimum version, not a pin: `OPENCODE_CONFIG.minimumVersion` is
`2.5.1` with no upper bound for stable releases (`src/config/opencode.ts:76-84`).
**2.6.3 is explicitly accepted** for this evidence. No 2.6.1 binary is available
on this machine to re-probe, and pinning the plan to a version older than the
installed one would prove less, not more.

### What the automated tests prove

`bun test --isolate` over the five affected files - **45 pass, 0 fail, 191
`expect()` calls, 5 files, exit 0**:

- `tests/unit/opencode/browser-plugin-provisioning.test.ts` - the merge is
  non-destructive (user plugins and unrelated keys kept; invalid JSON, non-array
  `plugins` refused), the emitted directory is idempotent and import-free, the
  env chain keeps GenUI's keys, the bridge pointer follows the listener port
  change, and the token is never logged.
- `tests/integration/opencode/browser-plugin-dispatch.test.ts` - the emitted
  module, imported with a fake plugin context, registers exactly `browser` and
  `browser_action`, builds payloads from trusted context only, asserts
  permission before acting, and re-reads the pointer per call.
- `tests/integration/browser/opencode-bridge-route.test.ts` and
  `opencode-bridge-cross-scope.test.ts` - the bridge route's bearer-token auth,
  non-loopback refusal, unmapped-pair refusal, and per-conversation project
  scope isolation.
- `tests/integration/opencode/browser-bridge-pointer-lifecycle.test.ts` - a
  real listener boot writes the pointer and shutdown deletes it.

None of these exercises OpenCode's own loader; that is what this probe adds.

### Still unproven

- A **live model turn** invoking `browser` / `browser_action` from OpenCode and
  the result flowing back through the bridge into TBAi's browser session (needs
  a configured provider/model).
- The real **permission prompt** for `browser_action` (a rule resolving to
  `ask` and the user's answer), including the deny/reject path.

## P4b note (2026-12-20, branch `ui-foundation-upgrade`, HEAD `af838bf`)

The compiled-binary transpile proof is now durable instead of manual:
`scripts/verify-compiled-transpile.ts` builds `dist/tbai-server.exe` from the
current source (`bun build src/index.ts --compile`), starts it on a free
loopback port with a disposable `DATA_DIR`/`WORKSPACE_DIR`, waits for
`/api/health`, and POSTs a TSX artifact to `/api/workbench/artifacts/transpile`.

Run result: **PASS** - HTTP **200**, 259 chars of ESM importing
`react/jsx-runtime` with exports `["App"]`; the negative control (invalid TSX)
was refused **400/syntax**. The server tree was stopped and the temp data
directory removed by the script. This proves the compiled executable retains
the bundler/transpiler path the artifact preview depends on, not just the
source-run server.
