# Unified Right-Hand Panel Plan (`Preview` + `Browser` Tabs)

> **SUPERSEDED 2026-12-17.** The authoritative plan is `docs/TBAi-project-aware-workspace-plan-2026-12-16.md`. This document is kept as historical evidence; do not implement from it.

**Status:** Draft for review (fresh primary-source design — does not rely on older `docs/` plans)  
**Target branch:** `ui-foundation-upgrade`  
**Applies to:** Standalone Web UI (`http://localhost:3015` on Bun) **and** Tauri 2 Desktop (Windows WebView2), across **both** Direct Chat and OpenCode Chat.

---

## 1. Goals & Non-Negotiable Invariants

1. **One Unified Right-Hand Panel** with two tabs:
   - **`Preview`**: Instant sandboxed rendering of `html`, `svg`, `jsx`, and `tsx` artifacts from chat (Direct + OpenCode).
   - **`Browser`**: Live interactive Chromium viewport backed by Vercel `agent-browser` (`v0.45.0+` native Rust daemon + built-in WebSocket stream), shared with the active project's agents (OpenCode CLI + Direct MCP) and supporting user **"Point & Fix"** element inspection.
2. **Strict Project Awareness — Zero Context Mix**:
   - Every panel state (Preview artifacts, console logs, Browser session, Chrome profile/cookies/localStorage, URL, open tabs, Point & Fix target, and agent MCP/CLI session binding) is **strictly partitioned by `ProjectScopeKey`**.
   - Switching from Project A → Project B (or Global chat) immediately switches both Preview and Browser to Project B's isolated state and session. Cookies, URLs, preview artifacts, console logs, and agent browser commands **never** bleed across projects.
3. **Simple, Lean, Durable (No Security Overhead)**:
   - Local single-user app: no egress proxy, no URL-allowlist bureaucracy, no Dyad reverse proxy, no bolt.diy port orchestrator.
   - Keep only the 3 functional invariants that prevent breakage: (a) per-project `--session` + `--profile` so Chrome never collides (`agent-browser#896`) or mixes cookies, (b) Bun WS proxy so `agent-browser`'s `origin.rs` never returns `403`, and (c) `<iframe srcDoc>` sandbox without `allow-same-origin` so preview code never breaks TBAi's DOM.
   - Zero Sandpack, zero Tauri `unstable` multi-webview (`Window::add_child`).
   - Mounted as an `AppShell` sibling outside `DockviewWorkspace` and `VirtualizedTranscript` so chat scrolling or tab switching never reloads the `<iframe>` or drops the Browser WebSocket (avoids Cherry Studio `#18552`).

---

## 2. Primary-Source Research Findings (Open-Source Apps & Upstream Code)

Every architectural decision below is grounded in direct inspection of upstream code and TBAi's current codebase:

| Source Inspected | Verified Finding | How TBAi Applies It |
| :--- | :--- | :--- |
| **`vercel-labs/agent-browser`** (`docs/content/docs/streaming.mdx`, `cli/src/native/stream/origin.rs`, `cli/src/mcp.rs`, `packages/dashboard/src/components/viewport.tsx`) | 1. Every session starts a native WebSocket stream server on an OS-assigned port (`agent-browser stream status --json`).<br>2. Browser WS upgrades from another port (`localhost:3015` → `127.0.0.1:<port>`) get `403` because `origin.rs` enforces same-authority `Origin === Host`; **server-side clients with no `Origin` header are explicitly unrestricted**.<br>3. Supports `?pacing=ack&maxFps=30` with monotonic `seq` acks so slow clients never build a frame backlog.<br>4. Mouse coordinates MUST scale against `frame.metadata.deviceWidth` / `deviceHeight` (not `status.viewportWidth`), mapped through the letterboxed canvas draw rect.<br>5. `agent-browser mcp` delegates to the same daemon/session and inherits Windows Job Object lifetime. | Proxy WS through TBAi's Bun server (`/api/browser/ws?scopeKey=...`) with **no `Origin` header upstream**, forwarding client `ack` frames end-to-end. Scale canvas pointer events against `metadata.deviceWidth`/`deviceHeight`. Bind OpenCode CLI + Direct MCP to the active project's exact session & profile. |
| **`vercel-labs/agent-browser#896`** | Multiple `--session` daemons sharing one `--profile` silently collide on Chrome's `DevToolsActivePort` and steal tabs/time out. | **Hard rule**: Every project gets BOTH a unique `--session tbai-<hash>` **and** a unique `--profile <dataDir>/browser-profiles/tbai-<hash>`. Never share a profile directory across sessions. |
| **`CherryHQ/cherry-studio`** (`#18552`, `MermaidPreview.tsx`, `Artifacts`) | Inline virtualized previews remount on scroll and lose state; hoisting artifacts into a dedicated side panel eliminates remount flicker and keeps chat scroll smooth. | Mount `RightPanel` as a sibling pane in `AppShell.tsx` next to `<main>` (outside `DockviewWorkspace` / `VirtualizedTranscript`), keeping state in a scoped Zustand store. |
| **`vercel/streamdown`** & **`openchamber/openchamber`** | Clean separation between host chrome layout state and per-project/per-conversation workspace state prevents stale bleed when switching tabs or directories. | Keep panel visibility/width in `desktopLayout.ts`, and keep all Preview + Browser data in dedicated scope-keyed stores (`previewStore.ts`, `browserStore.ts`). |
| **TBAi `src-tauri/tauri.conf.json:34`** | Current Tauri CSP is `connect-src 'self' http://127.0.0.1:* http://localhost:*;` — **missing `ws://127.0.0.1:* ws://localhost:*` and `frame-src`**. Without updating CSP, Tauri WebView2 blocks the Browser WS proxy and `<iframe srcDoc>` preview. | Update `src-tauri/tauri.conf.json` CSP in Phase 1 to allow `ws://127.0.0.1:* ws://localhost:*` in `connect-src` and `frame-src 'self' blob: data:`. |
| **TBAi `src/services/server-listener.ts:126` & `src/index.ts:27`** | `Bun.serve(...)` currently has no `websocket` handler; Windows Job Object (`installBackendProcessJob`) already kills child processes on hard exit, and `handleProcessShutdown` runs on clean Tauri stdin shutdown. | Add Bun native `websocket` upgrade handler to `server-listener.ts` for `/api/browser/ws`, and register `browserSessionManager.shutdownAll()` in `handleProcessShutdown` so zero orphan Chrome daemons remain. |

---

## 3. Project Scope & Isolation Architecture (Zero Context Mix)

### 3.1 Canonical `ProjectScopeKey`
A single pure resolver (`web/src/features/right-panel/scopeKey.ts` + mirrored server validation in `src/services/browser/scopeKey.ts`):

| Active Context | `scopeKey` | Browser `--session` | Browser `--profile` |
| :--- | :--- | :--- | :--- |
| Conversation/tab belonging to a registered folder (`workspaceFolderId`) | `project:<folderId>` | `tbai-p-<shortHash(folderId)>` | `<dataDir>/browser-profiles/tbai-p-<shortHash(folderId)>` |
| Global / unassigned conversation (`workspaceFolderId == null`, real `conversationId`) | `global:<conversationId>` | `tbai-g-<shortHash(conversationId)>` | `<dataDir>/browser-profiles/tbai-g-<shortHash(conversationId)>` |
| Unsaved new draft (`ref === "new"`) with a selected folder in `foldersStore` | `project:<selectedFolderId>` | `tbai-p-<shortHash(selectedFolderId)>` | `<dataDir>/browser-profiles/tbai-p-<shortHash(selectedFolderId)>` |
| Unsaved new draft with no folder selected | `global:draft` | `tbai-g-draft` | `<dataDir>/browser-profiles/tbai-g-draft` |

> **Why this prevents all context mix:**
> - Session names match `agent-browser`'s strict rule (ASCII letters, digits, hyphens, underscores only — no spaces or path separators).
> - Every project has its own Chrome user-data-dir (`--profile`), so cookies, `localStorage`, IndexedDB, auth logins, open tabs, and URL history persist per project across restarts and **never** collide across projects (`agent-browser#896`).
> - Global/unassigned chats never inherit or pollute any project's browser or preview state.
> - When a conversation moves folders or is deleted, its old scope is cleanly detached; when a folder is deleted (`DELETE /api/folders/:id`), its browser session is closed and its profile directory is cleaned up.

### 3.2 Visual Scope Ownership in Panel Chrome
The right-hand panel header always displays:
- **Scope Pill**: Folder color dot + project name (e.g. `PM`) or `Global` (muted), so the user always sees which project owns the active Preview and Browser session.
- **Tab Switcher**: `Preview` | `Browser` (with subtle live-dot indicator when the current project's Browser daemon is connected).
- **Controls**: Collapse/close button (`RightEdgeChrome` gets a `PanelRight` toggle button next to `PanelBottom`, with keyboard shortcut e.g. `Ctrl+Shift+B` / `Ctrl+Shift+P`).

---

## 4. Shell Integration (`AppShell` + `desktopLayout`)

- **Placement (`web/src/app/layout/AppShell.tsx`)**:
  - Render `<RightPanel />` as a flex sibling right after `<main>` inside the main horizontal row (`ActivityBar | Sidebar | main | RightPanel`), sharing the exact resize-handle pattern used by `Sidebar`.
  - Never inside `DockviewWorkspace` or `VirtualizedTranscript`.
- **Layout & Sizing (`web/src/features/desktop/state/desktopLayout.ts`)**:
  - Add `rightPanelVisible: boolean` (default `false`), `rightPanelTab: "preview" | "browser"` (default `"preview"`), and device-local `rightPanelWidth: number` (default `520`, clamped `[340, 1100]`, persisted locally alongside `sidebarWidth`).
  - **Conversation width floor**: enforce `>= 400px` for chat; when the window is too narrow to fit `Sidebar + 400px chat + 340px panel`, float `<RightPanel />` over chat instead of crushing it.
  - **Orphan cleanup**: deleting a folder or conversation prunes its `byScope[scopeKey]` entries and closes/removes its browser profile.
- **Auto-focus (OpenHands pattern, minimal)**:
  - Expose a single tiny active-scope focus hook/tool (`focusPanel({ tab: "preview" | "browser" })`) so when the active project's agent opens a URL or produces a preview, the panel can focus it automatically—ignoring background projects so they never hijack the screen.
- **Tauri + Web parity (`src-tauri/tauri.conf.json`)**:
  - Add `ws://127.0.0.1:* ws://localhost:*` to `connect-src` and `frame-src 'self' blob: data:` so both `Preview` (`srcDoc`) and `Browser` (WS proxy) work identically in Web UI and Tauri Desktop.

---

## 5. `Preview` Tab Architecture (HTML / SVG / React `jsx`/`tsx`)

### 5.1 Rendering Pipeline
- **Transpiler**: Lazy-loaded `sucrase` (`transforms: ["jsx", "typescript"]`, `jsxRuntime: "automatic"`). Loaded on first `jsx`/`tsx` preview only — zero startup bundle cost.
- **Sandbox**: `<iframe srcDoc={html} sandbox="allow-scripts allow-forms allow-popups allow-downloads allow-modals" />` (deliberately omitting `allow-same-origin` so preview scripts cannot access TBAi's DOM, cookies, or storage).
- **Import Map (Fast + Offline-Capable)**:
  - Serve TBAi's own bundled ESM builds of `react`, `react-dom`, `react-dom/client`, and `react/jsx-runtime` from a tiny static endpoint on Bun (`/api/preview-vendor/*`) so React previews boot instantly even offline.
  - External bare imports (e.g., `lucide-react`, `recharts`, `clsx`) resolve via `https://esm.sh/<pkg>?external=react,react-dom` rewritten cleanly into the `<script type="importmap">`.
- **Runtime Bridge (`postMessage`)**:
  - Each `srcDoc` embeds a lightweight boot harness with a per-render `nonce`:
    - React `ErrorBoundary` + `window.onerror` + `window.onunhandledrejection`
    - `console.log` / `console.warn` / `console.error` forwarding (ring-buffered, capped at 200 entries)
    - Parent validates `event.source === iframe.contentWindow && event.data?.nonce === activeNonce`.
- **Chat Integration (`StreamdownCode`)**:
  - For settled `html`, `svg`, `jsx`, and `tsx` fences in both Direct Chat and OpenCode Chat, add a `"Preview"` button in the fence header.
  - Clicking `"Preview"` upserts the artifact into `previewStore.byScope[activeScopeKey]`, sets `rightPanelVisible = true`, `rightPanelTab = "preview"`, and focuses that artifact.
- **Toolbar**: Artifact selector dropdown (per scope), viewport preset (`Desktop 100%` / `Tablet 768px` / `Mobile 390px`), `Reload`, `Console` drawer toggle (with error badge count), `Download HTML`.

---

## 6. `Browser` Tab Architecture (`agent-browser` + Point & Fix + Agent Sync)

### 6.1 Backend Session Manager (`src/services/browser/sessionManager.ts`)
Owns all `agent-browser` daemon lifecycles on Bun:
- **One isolated daemon per active `scopeKey`**:
  - Launches with `AGENT_BROWSER_SESSION=tbai-<hash>`, `AGENT_BROWSER_PROFILE=<dataDir>/browser-profiles/tbai-<hash>`, and optional `--enable react-devtools` (for React inspection).
  - Queries `agent-browser stream status --json` to discover the daemon's bound `127.0.0.1:<streamPort>` (no hardcoded port collisions).
- **Resource Cap & Idle Hygiene**:
  - Max **4** concurrent live browser daemons (LRU-evicts the least recently used background project's daemon when a 5th project opens Browser; its `--profile` stays on disk so cookies/logins survive seamlessly when reopened).
  - Idle timeout (e.g. 20 minutes without user input or agent commands) closes inactive background daemons automatically.
  - Registers shutdown hook in `handleProcessShutdown` (`src/server.ts`) to close all managed sessions cleanly.
- **Bun WebSocket Proxy (`src/services/server-listener.ts` + `src/routes/browser.ts`)**:
  - Endpoint: `ws://localhost:<port>/api/browser/ws?scopeKey=<scopeKey>&maxFps=30`
  - Upgrades client WS, opens upstream `new WebSocket("ws://127.0.0.1:<streamPort>/?pacing=ack&maxFps=30")` with **no `Origin` header**, and pipes frames/status/url/tabs downstream and `ack`/mouse/keyboard/scroll events upstream.
  - Verifies `scopeKey` matches an active session; on scope switch, the frontend cleanly closes the old WS (halting screencast bandwidth for background projects) and opens the new scope's WS.
- **REST Control Endpoints (`src/routes/browser.ts`)**:
  - `POST /api/browser/session/ensure` — ensure daemon + stream port for `scopeKey` (returns `{ status, url, tabs, streamReady, reactDevtools }`).
  - `POST /api/browser/navigate` — `{ scopeKey, url }` (normalizes `localhost:3000` → `http://localhost:3000`).
  - `POST /api/browser/nav` — `{ scopeKey, action: "back" | "forward" | "reload" }`.
  - `POST /api/browser/tabs` — list / switch / open / close tabs for `scopeKey`.
  - `POST /api/browser/pick` — `{ scopeKey, x, y }` (CSS pixels) → resolves DOM element (`tag`, `id`, `classes`, `selector`, `text`, `rect`) + React component metadata (`agent-browser react tree` / `react inspect` when available) + optional small cropped element screenshot.
  - `POST /api/browser/session/close` — explicit stop/reset for `scopeKey` (with optional `clearProfile: boolean`).

### 6.2 Shared Live Session with OpenCode CLI & Direct Chat MCP
- **OpenCode Chat**: When spawning/provisioning an OpenCode session for a project (`src/services/opencode/`), inject `AGENT_BROWSER_SESSION=tbai-p-<hash>` and `AGENT_BROWSER_PROFILE=<dataDir>/browser-profiles/tbai-p-<hash>` into the project's environment. Any `agent-browser` command the OpenCode agent runs immediately drives **that project's live Browser tab** — the user watches it live in real time and can click/intervene seamlessly ("pair browsing").
- **Direct Chat MCP**: Register an optional project-scoped `agent-browser mcp` stdio client bound to the active conversation's `AGENT_BROWSER_SESSION` + `AGENT_BROWSER_PROFILE` so Direct Chat tool calls share the exact same isolated browser session for that project.
- **Zero Cross-Project Leak Guarantee**: Because both OpenCode and Direct MCP receive the session/profile derived from the conversation's own `scopeKey`, an agent working in Project A can never navigate, read, or mutate Project B's browser.

### 6.3 Frontend `BrowserPane.tsx`
- **Top Chrome**: Back / Forward / Reload + URL bar (auto-updates from WS `type: "url"` events) + Tab strip (from WS `tabs` updates) + **"Point & Fix"** picker button + Viewport preset (`Auto Fit` / `1280×720` / `390×844`) + Session menu (`Restart`, `Clear Cookies & Storage`).
- **Live `<canvas>` Viewport**:
  - Draws JPEG frames from WS `type: "frame"` via `createImageBitmap` and immediately sends `{"type":"ack","seq":frame.seq}` after paint (prevents frame lag).
  - Tracks letterboxed `DrawnFrame` rect; maps pointer `mousePressed`/`mouseReleased`/`mouseMoved`/`mouseWheel` to CSS pixels using `frame.metadata.deviceWidth` & `deviceHeight`.
  - Keyboard forwarding (`keyDown`/`keyUp`/`char` with `Alt=1, Ctrl=2, Meta=4, Shift=8` modifiers) when canvas is focused; never steals shortcuts while typing in the URL bar or chat composer.
- **"Point & Fix" Flow**:
  1. User clicks **Point & Fix** (crosshair icon) in Browser toolbar.
  2. Clicking on the canvas suppresses forwarding the click to the webpage and instead calls `POST /api/browser/pick` with the exact CSS `(x, y)` coordinates.
  3. Backend returns structured element info (selector, outer text snippet, bounding box, React component name + source file/line if available).
  4. Frontend attaches a compact, removable **"Picked Element"** context pill to the active chat composer (works in both Direct Chat and OpenCode Chat) so the user can type *"make this button larger"* or *"fix this alignment"* and send immediately.
- **Missing Binary Graceful State**: If `agent-browser` isn't installed or Chrome isn't downloaded yet, show a clear, actionable setup card (`agent-browser` status + install command) instead of a broken blank screen.

---

## 7. Phased Implementation Plan

### Phase 1 — Right-Hand Panel Shell + Project Scope Foundation
- **Files**:
  - `web/src/features/right-panel/scopeKey.ts` (canonical `ProjectScopeKey` resolver + unit tests)
  - `web/src/features/desktop/state/desktopLayout.ts` (`rightPanelVisible`, `rightPanelTab`, `rightPanelWidth`)
  - `web/src/components/RightEdgeChrome.tsx` (`PanelRight` toggle button)
  - `web/src/features/right-panel/RightPanel.tsx` (resizable host, scope ownership badge, `Preview` | `Browser` tab switcher)
  - `web/src/app/layout/AppShell.tsx` (mount `<RightPanel />` outside `DockviewWorkspace`)
  - `src-tauri/tauri.conf.json` (add `ws://127.0.0.1:* ws://localhost:*` and `frame-src 'self' blob: data:`)
- **Exit gate**: Panel opens/resizes/persists cleanly in Web UI + Tauri; switching between Project A, Project B, and Global updates the scope badge with zero state leak; `bun run verify` green.

### Phase 2 — `Preview` Tab (HTML / SVG / React `jsx`/`tsx`)
- **Files**:
  - `src/routes/previewVendor.ts` (serves local ESM `react`, `react-dom/client`, `react/jsx-runtime`)
  - `web/src/features/right-panel/preview/previewStore.ts` (strictly `byScope[scopeKey]`)
  - `web/src/features/right-panel/preview/compilePreview.ts` (lazy `sucrase` + Import Map + `srcDoc` builder + error/console bridge)
  - `web/src/features/right-panel/preview/PreviewPane.tsx` (sandboxed `<iframe>`, device presets, reload, console drawer, artifact picker)
  - `web/src/components/assistant-ui/elements/streamdownCode.tsx` (`Preview` action button for `html`/`svg`/`jsx`/`tsx`)
- **Exit gate**: HTML, SVG, and React TSX with `lucide-react` render in `<150ms` in both Web UI and Tauri; runtime errors and `console.log` appear in the console drawer; switching Project A → Project B switches preview state cleanly with zero bleed; scrolling chat never reloads the iframe.

### Phase 3 — Backend `agent-browser` Session Manager + Bun WS Proxy
- **Files**:
  - `src/services/browser/scopeKey.ts` (validation & deterministic `tbai-*` session/profile naming)
  - `src/services/browser/sessionManager.ts` (per-scope daemon lifecycle, unique `--profile`, stream port discovery, 4-daemon LRU cap, idle reaper, shutdown hook)
  - `src/routes/browser.ts` (REST control endpoints + WS upgrade handler)
  - `src/services/server-listener.ts` & `src/server.ts` (wire Bun native `websocket` proxy without upstream `Origin` header + `shutdownAll()` on exit)
- **Exit gate**: Two projects run simultaneously with isolated cookies/localStorage/URLs (verified by automated test: setting `localStorage.setItem('k','A')` in Project A is invisible in Project B); WS proxy streams frames with `ack` pacing and zero `403` origin errors; clean shutdown leaves zero orphan `agent-browser`/Chrome processes.

### Phase 4 — Frontend `Browser` Tab + Live Canvas + Input Forwarding
- **Files**:
  - `web/src/features/right-panel/browser/browserStore.ts` (strictly `byScope[scopeKey]`)
  - `web/src/features/right-panel/browser/BrowserPane.tsx` (URL bar, nav buttons, tab strip, `<canvas>` frame renderer, `ack` pacing, `DrawnFrame` pointer/wheel/keyboard mapping, setup fallback state)
- **Exit gate**: Interactive browsing (click, type, scroll, tabs, back/forward, `localhost` dev servers) works smoothly in both Web UI (`http://localhost:3015`) and Tauri Desktop; switching projects swaps live streams cleanly without leaking URLs or frames.

### Phase 5 — "Point & Fix" Element Picker + Agent Session Sync (OpenCode + Direct MCP)
- **Files**:
  - `src/routes/browser.ts` (`POST /api/browser/pick` using DOM hit-test + `agent-browser react tree`/`inspect`)
  - `web/src/features/right-panel/browser/BrowserPane.tsx` (crosshair pick mode + composer attachment dispatch)
  - `src/services/opencode/` (inject project-scoped `AGENT_BROWSER_SESSION` + `AGENT_BROWSER_PROFILE` into OpenCode environment)
  - Direct Chat MCP wiring (bind `agent-browser mcp` per conversation scope)
- **Exit gate**: Clicking an element in Point & Fix drops a structured selector/React component pill into Direct Chat and OpenCode composers; an OpenCode agent running `agent-browser open/click` in Project A visibly drives Project A's Browser tab while Project B's Browser tab remains completely untouched.

---

## 8. Verification Checklist (Must Pass Before Sign-Off)

1. **Isolation proof (automated + live)**: Open Project A and Project B simultaneously. Load different HTML previews and different URLs + `localStorage` values in Browser. Switch rapidly between A, B, and Global — zero stale frame flash, zero cookie/storage bleed, zero preview artifact bleed.
2. **Dual-runtime proof**: Verify both `Preview` (HTML + TSX with `esm.sh` import) and `Browser` (live WS stream + click/type + Point & Fix) in **both** standalone Web UI (`http://localhost:3015`) and Tauri 2 Desktop (Windows WebView2).
3. **Dual-chat proof**: Verify `Preview` button, Point & Fix composer attachment, and shared agent browser control in **both** Direct Chat and OpenCode Chat.
4. **Lifecycle proof**: Verify virtualized chat scrolling does not remount `Preview` or drop `Browser` WS; verify closing TBAi leaves zero orphan `agent-browser` / Chrome processes.
