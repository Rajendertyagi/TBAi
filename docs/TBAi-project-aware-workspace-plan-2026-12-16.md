# TBAi — Project-Aware Workbench Architecture and Implementation Plan

**Status:** Draft plan only - not implementation authorization.  
**Date:** 2026-12-16 (workspace/browser phases and P4-P6 specs revised through 2026-12-19)  
**Repository:** `Rajendertyagi/TBAi`  
**Branch audited:** `ui-foundation-upgrade`  
**Audited baseline (2026-12-16):** `8f778aa991c012454b3a2374ab4e8e39868bd054` (parent `a1b03a0df834f7f36cf19c0c48ded3f832702043`)  
**Latest reviewed HEAD:** `ebdc788` - 27 commits ahead of that baseline (workspace shell P1, right panel P2, browser P3a-P3c, plan revisions). The 2026-12-16 source audit applies to the baseline; re-verify claims against current HEAD before relying on them.  
**Research mode:** Read-only GitHub source inspection + official product/API documentation + open-source implementation study.  
**Code changes made:** None.  
**Independent review:** Required before implementation.

> This is a new, standalone architecture and implementation plan. It was derived from the current TBAi source at the commit above and a fresh study of other open-source applications. It is not an amendment to, or an implementation based on, older workspace plans. Historical documents must not be treated as approval or authority for this plan.

---

## 1. Executive recommendation

Build TBAi as a **project-aware AI development workspace** with a consistent three-area default layout:

1. **Left — Projects and Chat Threads:** project folders, their conversations, simple chats, and OpenCode sessions.
2. **Center — Chat:** the active Direct or OpenCode conversation, its independent runtime, transcript, composer, approvals, and GenUI.
3. **Right - Project Workbench:** a collapsible, multi-tab pane (closed by default) combining OpenChamber's browser-tab model with Codeg's address-bar/tab chrome - real Browser tabs for public URLs and local dev-server previews, plus on-demand Artifact tabs popped out from chat (sandboxed `<iframe srcDoc>` without `allow-same-origin`). There is no permanent empty Preview tab. Files/Viewer, Editor and Terminal follow later.

The center chat area uses TBAi's **existing Dockview instance** unchanged (chat panels only). The right workbench is a **hoisted sibling pane in `AppShell.tsx`, outside Dockview** and outside the virtualized transcript, so chat scrolling never remounts the Preview iframe or drops the Browser WebSocket. Dockview remains the only spatial layout engine for chat; the workbench pane owns its own resizable width and tab state. The left project/thread navigator remains a permanent application surface.

**Use Agent Browser for both human-visible browsing and AI browser actions.** Its live WebSocket viewport can stream the same browser session into the right panel as a Canvas-rendered view. The UI must call Agent Browser's real tab commands; it must not invent a second browser tab store or start another browser engine.

**Two preview surfaces, no new runtime.** Artifacts (html/svg/jsx/tsx) preview on demand in the sandboxed Artifact tab (`<iframe srcDoc>` without `allow-same-origin`, so preview code can never reach TBAi's DOM, cookies or storage), while generated applications are written into the selected project and run through its dev server, whose URL opens as an ordinary Browser tab. TBAi's existing JSON-render GenUI remains the way to generate structured interactive interfaces directly in chat.

The shell has one **full-width 40 px top window bar** above the three columns: `LeftEdgeChrome` | the single chat tab strip + drag region | `RightEdgeChrome` + the Tauri `WindowControls`. The `RightPanel` mounts underneath it, so its header can never collide with the top-right toggles or the Windows min/max/close buttons.

This delivers the desired experience without adding a second chat runtime, browser engine, layout engine, or full-app rendering framework.

### Target layout

```text
┌────────────────────┬────────────────────────────────────┬──────────────────────────────┐
│ PROJECTS & THREADS │ CENTER — CHAT                       │ RIGHT — PROJECT WORKBENCH   │
│                    │                                    │                              │
│ Project A          │ [Chat A] [Chat B]                   │ TBAi ▸ [App] [Docs] [+]      │
│   Chat 1            │                                    │                              │
│   Chat 2            │ Conversation transcript            │ URL / ◁ ▷ ⟳ / toolbar        │
│   Agent session     │                                    │ [App] [Docs] [localhost]     │
│                    │ GenUI cards / tool results          │                              │
│ Project B          │                                    │ Browser viewport / artifact │
│   Chat 3            │                                    │                              │
│                    │ Composer                            │ (collapsed by default)      │
│ Simple chats       │                                    │                              │
└────────────────────┴────────────────────────────────────┴──────────────────────────────┘
          permanent navigator             Dockview center chat + hoisted RightPanel
```

The drawing is conceptual, not a pixel specification. At narrow widths the workbench and/or navigator collapse into drawers; the app must not force three unreadable columns into the current 480 px minimum Tauri window.

---

## 2. Product requirements and invariants

### 2.1 User-visible behavior

- Projects are first-class navigation groups. A project header expands to show its chats and agent sessions.
- Selecting a thread opens/focuses it in the center chat group. Open chat tabs remain available so switching threads does not unnecessarily tear down live runtimes.
- The right workbench belongs to a project context, not to whichever chat happened to be focused most recently.
- The Browser has normal page navigation controls and multiple real tabs. It can open public websites and project preview URLs.
- When the AI calls a browser tool, it operates on the same project browser session the user sees. When the user opens a tab, changes the URL, scrolls or types, the next AI browser action sees that updated state.
- Opening a file or URL from a chat should open or focus the corresponding workbench content with the source conversation's project context.
- Switching from Project A to Project B must not silently retarget Project A's files, browser session, cookies, preview process, or terminal.
- A chat in a registered project uses that project's workspace. A simple chat remains isolated in its own private scratch workspace.
- Chat GenUI remains inline in the center chat. A full generated app is a project artifact and is previewed in the right Browser.

### 2.2 State and ownership rules

| Concern | Owner | Must not become |
|---|---|---|
| Conversation identity and membership | Existing SQLite + `chatTabs` | A second thread or conversation store |
| Direct chat runtime | Existing per-chat assistant-ui host | A shared runtime with OpenCode |
| OpenCode runtime | Existing isolated OpenCode host/service | A new generic chat runtime |
| Spatial layout | Existing Dockview for center chat; right workbench is an AppShell sibling pane | A second splitter/layout engine |
| Project identity | Existing registered folder ID (`folderId`) | A client-supplied absolute path |
| Simple-chat workspace | Existing conversation ID + server-resolved scratch folder | A global shared workspace |
| Workbench tab identity/state | Feature-owned right-panel store, keyed by `WorkspaceRef` + stable panel ID | Conversation membership or Dockview geometry as its data store |
| Browser page/tab/session state | Agent Browser session; TBAi owns the session-to-project mapping | A parallel simulated tab collection |
| GenUI | Existing json-render catalog and Streamdown `spec` fence | Arbitrary React/HTML execution inside the chat DOM |
| Project preview process | New backend-owned process supervisor, after approval | An untracked `run_command` child process |

**Dockview and right-panel parameters contain identity only.** Dockview keeps its chat identity (`tabKey`, `contentType`); the right-panel store holds its own validated `workspaceRef` and tab ids. Neither may contain absolute filesystem paths, provider secrets, browser cookies, message content, process objects, React elements, or runtime instances.

### 2.3 Context model

All project-aware content uses an explicit, typed workspace identity:

```ts
type WorkspaceRef =
  | { kind: "project"; folderId: string }
  | { kind: "conversation"; conversationId: string };
```

This is a proposed contract, not existing source code.

- `project.folderId` resolves to the registered folder root on the backend.
- `conversation.conversationId` resolves through `resolveConversationWorkspace()` to the private scratch directory for a simple chat, or the project folder for a project chat.
- A Browser, file panel, editor, or preview process receives a `WorkspaceRef`, never an absolute path from the renderer or model.
- A panel's context is **pinned to the context it was opened with**. The workbench may offer an explicit “follow active project” control, but changing chat focus must not silently rewrite an already-open panel's context.
- Opening a file or URL from a chat inherits the originating chat's resolved `WorkspaceRef`, not whichever panel happens to be active.
- Browser sessions are keyed by the resolved workspace scope ref (§2.3.1): project chats in the same registered project share the project's session; simple chats are isolated.

#### 2.3.1 Canonical scope resolution (one rule, server-owned)

A `WorkspaceRef` used as a workbench/browser scope is only ever produced by one resolver, because the raw model above is ambiguous for a chat inside a registered project (a literal `conversation` ref would give two chats in the same project different browser sessions, contradicting the sharing rule):

- `resolveWorkspaceScopeRef(conversationId)` returns `{ kind: "project", folderId }` when the conversation's resolved workspace is a registered project folder, and `{ kind: "conversation", conversationId }` otherwise (a simple chat's private scratch workspace).
- Workbench content and browser sessions are keyed by that resolved scope ref - never by a literal conversation ref for a project chat.
- A panel opened from a chat inherits the chat's resolved scope ref; an open-file/open-URL action from a message uses the source conversation's resolved scope ref.
- Two chats in the same registered project share one browser session; every simple chat is isolated.
- The ref type has one shared definition, Zod schemas at the Hono boundary and feature-owned frontend guards (owners in §5.5).

### 2.4 Default scope recommendations

| Decision | Recommendation | Reason |
|---|---|---|
| Default layout | Left project/thread navigator + center chat + right workbench | Matches the requested workflow and common IDE/agent UX |
| Layout manager | Dockview for the center chat only; the right workbench is a hoisted sibling pane in AppShell | TBAi already ships and uses Dockview; avoid a second geometry engine |
| Workbench tabs | A unified browser-style tab strip inside the right pane: Browser tabs (public URLs + dev-server previews) and on-demand Artifact tabs; no permanent empty Preview tab. Files/Viewer, Editor, Terminal later | One tab model for the whole workbench, matching how a browser works |
| Browser tabs | Agent Browser's actual page tabs and native IDs (canonical stored ref chosen per P0/decision 10) | The visible tabs and AI actions must address the same real pages |
| Browser session | Per project scope: a unique `--session` AND a unique `--profile` per project; per conversation for simple chats | Prevents Chrome DevToolsActivePort collisions and cookie mix between projects (agent-browser#896) |
| Existing personal browser profile | Never imported or shared by default | Avoid silently exposing personal cookies/history to an agent |
| Preview | Artifact tabs are on-demand (popped out from an inline chat chart/diagram/GenUI): sandboxed `<iframe srcDoc>` (no `allow-same-origin`) with Preview / Code / Split, Copy Code, Download, Open in External Browser | Keeps preview code out of TBAi's DOM while reusing one browser engine for real pages |
| GenUI | Keep json-render inside chat | Structured UI and complete web apps solve different problems |
| Files first release | Secure tree + read-only viewer | Establish safe project access before enabling arbitrary edits |
| Terminal | Defer until a process/approval/security design exists | Existing `run_command` is not a persistent terminal and is not sandboxed |

---

## 3. Historical baseline source audit (8f778aa, 2026-12-16)

All source claims below were checked against `ui-foundation-upgrade` at `8f778aa991c012454b3a2374ab4e8e39868bd054` on 2026-12-16. The branch tip's parent diff at that time was a test-formatting change; no workspace feature change was present in that tip commit. The branch has since advanced (see the header); re-verify these claims against current HEAD before implementation decisions rely on them.

### 3.1 Shell and chat navigation

- `web/src/app/layout/AppShell.tsx` is the common web/Tauri shell. `ActivityBar` and `Sidebar` are outside `<main>`. The main area currently mounts a title strip, a global `TabStrip`, and a persistent `DockviewWorkspace` beneath the route surface.
- The Dockview workspace remains mounted through navigation so chat hosts and streams are not routinely torn down.
- `web/src/components/Sidebar.tsx` already displays project folders and project-scoped chats alongside simple chats. It is a useful data/UI base, but its current hierarchy and presentation are not yet the requested dedicated project/thread navigator.
- `web/src/features/chat/state/chatTabs.ts` is the canonical client-side chat tab/membership state. It uses `chat:<id>` and `agent:<id>` keys and maintains the active chat selection. Preserve it.
- There are both a global `TabStrip` and Dockview group tabs in the current UI. The new plan must remove duplicate tab ownership and migrate every existing `TabStrip` behavior before retiring or changing it. Existing behaviors include ordering, close/batch-close, copy-link, detached recovery, keyboard navigation/reordering, new draft, and scroll-to-active.

### 3.2 Dockview boundary

- `web/src/features/workspace/components/DockviewWorkspace.tsx` hosts the production `DockviewReact` instance.
- `web/src/features/workspace/dockviewParams.ts` accepts only the current chat shape `{ tabKey, contentType }`, with `contentType` equal to `direct` or `opencode`. It performs strict JSON-safe validation.
- `web/src/features/workspace/dockviewController.ts` reconciles panels against canonical chat keys from `chatTabs`. It has careful move-vs-close logic and preserves chat host identity.
- `web/src/features/workspace/panelRegistry.ts` prevents the same conversation runtime from being mounted twice.
- `web/src/features/workspace/state/layoutPersistence.ts` stores a versioned, device-local Dockview layout and currently accepts only the chat panel identity shape.
- `web/src/features/workspace/state/useWorkspaceFocusSync.ts` owns chat selection ↔ route convergence. Focusing a future non-chat panel must not navigate the chat route or overwrite the selected conversation.

**Consequence:** the existing Dockview engine is suitable as-is. Its identity, reconciliation, registry, focus, and layout-validation contracts are chat-only, and the workbench does not extend them at all: it is a hoisted sibling pane with its own feature store (§5.2), so `parseTabKey`, chat panel claims, and Direct/OpenCode isolation stay untouched.

### 3.3 Project and filesystem ownership

- `src/services/folders.ts` is the registered-folder service. Folder IDs are stable identity; roots are canonicalized and stored server-side.
- `src/services/storage/conversations.ts` persists `workspace_mode` and `workspace_folder_id` on conversations. Simple chats use hidden per-chat folders; project chats bind to registered folders.
- `src/services/workspace.ts` provides `resolveConversationWorkspace(conversationId)`, which resolves the root from the stored conversation/folder relationship and returns structured errors for unavailable or invalid workspaces.
- `src/services/tools.ts` contains `inspectTarget()` and `resolveSafe()` for path traversal and symlink-escape protection. They should remain the filesystem safety primitives.
- `src/routes/folders.ts` currently exposes registered folder listing, registration, browse, links, and reveal operations. `/api/workspace` is only global workspace metadata; it is not a project-scoped file tree API.
- Never trust client-supplied absolute paths or a model-provided project root. New workbench APIs should accept `WorkspaceRef` plus relative paths and resolve/validate on the backend.

### 3.4 Browser integration

- `src/services/browser.ts` already wraps the external `agent-browser` CLI using `Bun.spawn()` and typed command builders. It has timeout, abort, output-size bounds, namespace isolation, and structured screenshot path metadata.
- The current namespace is derived from the install's data directory and is supplied as `AGENT_BROWSER_NAMESPACE`. The browser session is not yet derived from conversation/project identity through `AGENT_BROWSER_SESSION`.
- The current browser tools are registered in `src/tools/index.ts` as `browser` (read/navigation) and `browser_action` (interactive, approval-gated). They currently lack a per-thread `contextSchema` and do not consume a `WorkspaceRef`.
- `web/src/tools/browser/ui.tsx` displays text/tool cards. Screenshot path and MIME type are still rendered as text; no live viewport exists.
- The root and web `package.json` do not currently declare Agent Browser, and `src/services/browser.ts` resolves the fixed binary name `agent-browser` from PATH. On this machine `agent-browser 0.45.1` is installed at `C:\Users\RTPC\.bun\bin\agent-browser.exe`. Its installation, version pin (0.45.1 as the current evidence), Chrome installation and portable-app lifecycle need a deliberate design (§6 P0 item 6).
- The current schema supports open/snapshot/get/screenshot/extract and click/fill/press/act, but not the whole browser-panel lifecycle such as native tab listing/creation/selection/closing, stream status, or human pointer/keyboard input. The local 0.45.1 CLI already provides `tab list|new|close|keep`, selection by `tab <t<N>|label|target>`, a session-scoped `stream` (enable/disable/status, latest-first frames, ack/push pacing, `maxFps`, input scaled by the frame's `metadata.deviceWidth`/`metadata.deviceHeight`) and encrypted `state` save/load (`AGENT_BROWSER_ENCRYPTION_KEY`, AES-256-GCM); The encrypted `state` save/load is a CLI capability TBAi does not use - decision 5 uses per-scope `--profile` only.

### 3.5 GenUI and preview baseline

- `@json-render/core`, `@json-render/react`, and `@json-render/shadcn` are already used at `0.24.0`.
- `web/src/features/genui/GenUIFence.tsx` owns a bounded structured renderer with per-block state, parser and error handling. `web/src/components/assistant-ui/elements/streamdownRenderers.ts` is the shared registry for `spec`/`ui-spec`, Mermaid and diff fences.
- There is no general-purpose HTML/React project preview renderer in the Streamdown fence registry. Ordinary HTML fences remain code, not runnable apps.
- `web/src/tools/edit-preview.tsx` is a tool-result preview surface, not a full project editor/browser.

**Consequence:** retain GenUI for structured inline interfaces. Do not make raw HTML or arbitrary React runnable inside chat messages. Render complete project artifacts through a real project preview URL in the Agent Browser panel.

### 3.6 Tauri and transport constraints

- Tauri uses `app://localhost` for the packaged frontend and has a configured CSP in `src-tauri/tauri.conf.json`.
- A direct external-page iframe or a second embedded WebView is not the chosen solution. It would be a separate browsing surface with different session, security, and cross-platform behavior.
- The Tauri Child Webview API is unstable; do not base the feature on it without a separate compatibility decision.
- The preferred shared implementation is Agent Browser's live viewport stream delivered through the TBAi backend, so web and Tauri use the same browser session and UI.

### 3.7 Current dependencies

Already available in `web/package.json`:

- `dockview-react` `^8.9.1` — existing spatial layout owner.
- `radix-ui` `1.8.1` — accessible tabs, menus, tree primitives, scroll areas and separators.
- `zustand` `^5.1.0` — UI state only.
- `@tanstack/react-virtual` `3.14.21` — tree/list virtualization.
- React 19, Tailwind CSS 4, Streamdown 2.8.2 and the frozen assistant-ui train.

**No additional layout manager or tab primitive is justified for the initial workbench.** The Browser viewport can use the browser's native WebSocket and Canvas APIs. Agent Browser itself is a separately managed native binary + Chrome installation, not another React browser package.

---

## 4. Open-source product study

The following projects were inspected as of 2026-12-16. Their UX and architecture patterns are used as evidence; TBAi should not copy their complete stacks.

### 4.1 Zed — project-first threads and IDE workspace

**Useful patterns:**

- Projects are grouped in the Threads sidebar. Switching projects preserves their context.
- Each project owns its file tree, Git state, search scope and agent threads.
- Pane layout, tabs and split areas are part of the editor workspace rather than a separate feature-specific panel tree.
- The Project Panel distinguishes transient preview tabs from permanent tabs: a single click can preview a file, while editing or double-clicking promotes it to a persistent tab.

**Apply to TBAi:** make projects the visible grouping in the left navigator, preserve thread-to-project binding, and make the right workbench behave like a normal IDE workspace. Consider preview-vs-pinned file tabs after the secure read-only viewer exists.

**Do not copy:** Zed's native Rust editor/workspace architecture. TBAi is already React + Dockview and has its own chat runtime contracts.

References: [Zed Projects](https://zed.dev/docs/windows-and-projects), [Zed Project Panel](https://zed.dev/docs/project-panel), [Zed Getting Started](https://zed.dev/docs/).

### 4.2 Dyad — chat with a live project preview

**Useful patterns:**

- Chat is paired with a right-side project preview.
- The preview runtime follows the selected chat/worktree; it must show the code produced by that chat rather than a global, unrelated project root.
- The workbench has Preview, Code, Problems, Console, Configure, Tests and other product tabs. It separates the app-preview lifecycle from the chat message lifecycle.
- The iframe preview has an explicit sandbox contract and E2E coverage.
- Cookie/session isolation is tested across different app projects; deleting one app must not erase another project's session.

**Apply to TBAi:** bind preview to the source project's workspace, keep preview lifecycle owned by a backend service, test project cookie isolation, and use the Browser panel as the live preview surface.

**Do not copy:** Dyad's Electron `WebContentsView` path, its Node.js app-runner requirement, or its preview/React architecture wholesale. TBAi already has Agent Browser and a Bun backend. Use the product pattern, not the implementation.

References: [Dyad Quickstart](https://www.dyad.sh/docs/getting-started/quickstart), [Dyad Preview Panel](https://github.com/dyad-sh/dyad/tree/main/src/components/preview_panel), [Dyad preview iframe test](https://github.com/dyad-sh/dyad/blob/main/e2e-tests/preview_iframe.spec.ts), [Dyad per-app cookie isolation test](https://github.com/dyad-sh/dyad/blob/main/e2e-tests/preview_shared_localhost_cookies.spec.ts).

### 4.3 OpenHands Agent Canvas — UI/backend responsibility boundary

**Useful patterns:**

- The frontend renders conversations, browser, files, terminal and settings.
- It translates user actions into backend API calls; it does not execute agent actions or provide the workspace sandbox itself.
- The backend owns conversation execution, tool access, secrets and workspace isolation.
- Browser/files/terminal are feature modules with their own APIs, state and tests.

**Apply to TBAi:** the right workbench is a UI surface over backend-owned project and browser services. Keep execution, path resolution, Browser session lifecycle, and process ownership out of React components.

**Do not copy:** OpenHands' separate Python Agent Server or its optional cloud/Docker service architecture. TBAi must remain a small local-first Bun application.

References: [OpenHands Agent Canvas architecture](https://github.com/OpenHands/OpenHands/blob/main/docs/architecture.md), [Agent Canvas overview](https://github.com/OpenHands/docs/blob/main/openhands/usage/agent-canvas/overview.mdx).

### 4.4 OpenChamber — browser panel and session isolation

**Useful patterns:**

- Browser has a toolbar, address input, back/forward/reload, history, tabs and optional device viewport controls.
- Browser state is explicitly tied to a project/session context.
- The implementation distinguishes the destination/project associated with a panel from the directory associated with the browsed site; this avoids a draft or panel switch silently changing project ownership.
- Agent-owned tabs can use a separate persistent profile by default; sharing user logins is an explicit choice.
- Its Browser Pane documentation records lifecycle invariants for navigation, crash recovery, stale requests, visibility, tab closing and authentication prompts.

**Apply to TBAi:** context-pinned browser panels, explicit profile policy, clear browser lifecycle states and visible error/recovery handling.

**Do not copy:** OpenChamber's Electron WebView or iframe fallback as a second browser engine. TBAi should render Agent Browser's stream so the UI and AI share the exact same browser instance.

References: [OpenChamber Browser Panel docs](https://docs.openchamber.dev/desktop-browser/), [BrowserPane source](https://github.com/openchamber/openchamber/tree/main/packages/ui/src/components/browser), [Browser Pane invariants](https://github.com/openchamber/openchamber/blob/main/packages/ui/src/components/browser/DOCUMENTATION.md).

### 4.5 Dockview — layout engine already in TBAi

Dockview supports tabs, groups, drag-and-drop, directional splits and serializable layout restore. TBAi already depends on `dockview-react`; adding `react-resizable-panels`, another dock framework, or a custom recursive layout would duplicate the responsibility.

References: [Dockview overview](https://dockview.dev/docs/core/overview/), [Dockview API](https://dockview.dev/docs/api/dockview/overview/).

### 4.6 Lessons consolidated

1. Project identity must be visible and remain attached to chats, files, browser sessions and previews.
2. Chat is a first-class workspace surface; browser/files/terminal are peer workbench surfaces, not replacements for chat.
3. Browser preview must reflect the exact project/worktree modified by the active task.
4. Frontend renders and controls; backend owns execution, secrets, workspace resolution, process lifecycle and security.
5. Browser tabs and cookies must be isolated by project/session, not shared globally by accident.
6. Persist layouts and UI state separately from runtime instances, message history and secret material.
7. A full project preview is different from a structured GenUI card. TBAi needs both, but not two competing app runtimes.

---

## 5. Target architecture

### 5.1 Application shell

```text
AppShell
├── TopBar (full-width, 40 px, above the columns)
│   ├── LeftEdgeChrome (sidebar toggle + search)
│   ├── single chat tab strip (human-readable titles) + drag region
│   └── RightEdgeChrome (workbench + status toggles) + WindowControls (Tauri)
│
├── ProjectThreadsSidebar                      (permanent left)
│   ├── Project groups (registered folders)
│   │   ├── project metadata / status
│   │   ├── Direct chats
│   │   └── OpenCode sessions
│   ├── Simple chats
│   └── create/open/search/recent actions
│
├── DockviewWorkspace                           (single instance - chat only)
│   └── Center group
│       ├── DirectChatHost(thread A)
│       ├── DirectChatHost(thread B)
│       └── OpenCodeChatHost(agent session)
│
└── RightPanel                                  (hoisted sibling pane, outside Dockview; closed by default)
    ├── chrome: scope pill + tab strip (favicon+title+×) + New Tab + collapse
    ├── Browser tab(s)
    │   ├── toolbar: Home | back/forward/reload | address bar | actions (⋯ overflow)
    │   ├── device/viewport bar (Fit default) + light/dark page toggle
    │   └── Live Canvas viewport (Agent Browser native tabs)
    ├── Artifact tab (on demand): Preview / Code / Split, Copy Code, Download, Open External
    └── Files / Viewer / Editor / Terminal (later tabs)
```

The default layout is center chat + right workbench. Dockview owns chat geometry (groups, tabs, splits, serialization) only. The `RightPanel` is a flex sibling of `<main>` using the same resize-handle pattern as the `Sidebar`, and it is never mounted inside Dockview or the virtualized transcript. The left navigator remains the stable way to find projects and conversations.

**Right-panel chrome.** The header is a browser-style strip: the scope pill, the open tabs (favicon + title + ×), a `+` New Tab and a collapse button. There is no permanent Preview | Browser switcher. The panel is **closed by default** on a fresh launch (chat starts full-width, like Codeg) and opens on demand: the top-bar toggle, `Ctrl+Shift+B`, clicking a URL/dev-server link in chat (including inline `http(s)` code spans), popping out an artifact, or an agent browser open. Width is persisted device-locally and clamped to [340, 1100] px (`desktopLayout` owns visibility + width; `rightPanelStore` owns tabs and artifact selection). Hide/unhide is UI-only: it collapses the panel and pauses Browser frame streaming, but never stops a browser daemon or discards tab state (§5.6).

The top bar is one full-width 40 px band above the columns; the `RightPanel` mounts beneath it, so its header never collides with the top-right toggles or the Windows caption buttons at any width (340-1100 px), in web or Tauri.

**Right-panel sizing.** The chat keeps a **>= 400 px floor**; when the window cannot fit both, the workbench floats over the chat instead of squeezing it below the floor. A floating workbench never covers the `ActivityBar` or the left navigator: at narrow widths where `ActivityBar + Sidebar + 340 px` exceeds the window width, the left sidebar auto-collapses (transiently - never overwriting the persisted sidebar preference) so the workbench gets a usable >= 340 px width, clamped to `windowWidth - ActivityBar`. Conversely, if the user opens the left sidebar while the workbench floats at that narrow width, the floating workbench auto-hides, so neither pane ever covers the other. Precedence is the last user action: opening the workbench collapses the sidebar; opening the sidebar hides the floating workbench. Neither directive ever writes the persisted preferences. This follows the Windows 11 Fluent, Material Design 3 and VS Code conventions.

The center group retains multiple chat panels as tabs so existing Direct/OpenCode runtime mounts and in-flight streams are not lost.

### 5.2 Workbench pane identity and controller boundaries

The right workbench is a **hoisted sibling pane** (`web/src/features/right-panel/RightPanel.tsx`, mounted by `AppShell.tsx` next to `<main>`), NOT a Dockview panel. Consequence: Dockview stays chat-only and none of its identity chain changes - `parseTabKey`, `dockviewParams`, `dockviewController`, `panelRegistry`, `layoutPersistence` and `useWorkspaceFocusSync` keep their current chat contracts, and no Dockview layout migration is needed.

The workbench has its own feature-owned model:

- `web/src/features/right-panel/state/rightPanelStore.ts` (Zustand, UI state only): per-scope open tabs - Browser pages (local records `{ id: workbench:<uuid>, kind: "browser", url, title?, agentBrowserTabRef? }`, the ref filled by P3) and Artifact tabs (keyed by the stable source ref `conversationId + messageId + partId`) - plus the active tab id, `pinnedScopeRef: WorkspaceRef | null` (null = Follow active chat), and a per-Artifact-tab view (`preview` | `code` | `split`, never one global `artifactView`); `desktopLayout.ts` owns only `rightPanelVisible` and `rightPanelWidth` (retiring P1's scaffold `rightPanelTab`).
- Scope labels: `project` -> folder name + color dot; `conversation` -> the simple-chat label ("Chat"), never "Global"; `none` -> neutral no-chat state; `pending` -> loading.
- Any stable per-item ids the store needs are its own (`workbench:<uuid>`), never Dockview panel ids: they never enter Dockview params, `chatTabs`, or the chat URL.
- Persistence is versioned and device-local. Ownership stays clean on corruption: a corrupt `rightPanelStore` entry resets to the empty default store state without touching `desktopLayout`, while a corrupt `desktopLayout` payload falls back to `rightPanelVisible: false` (panel closed). Stale scopes are pruned ONLY after confirmed server answers (a `project:<folderId>` scope only after `foldersStore` has loaded a confirmed list omitting `folderId`; a `conversation:<id>` scope only on a confirmed 404/`gone` response, never during raw localStorage hydration or on `unknown`/network errors).

Requirements:

- When workbench content becomes active, do not write into `chatTabs.localActiveKey`, do not change the URL to a chat route, and do not dispose the active chat runtime.
- Closing the Browser tab is not closing the project, the browser profile or the chat.
- Browser daemon/session ownership must never depend on React mount/unmount of the panel.
- Use one `openWorkbenchContent()` service for manual adds and automatic opens from chat/file/URL actions: reuse-by-identity, explicit new-instance override, and visible focus feedback. Clicking an `http(s)` URL link or inline `http(s)` code span or artifact pop-out in a chat message auto-opens/focuses the RightPanel on the matching Browser or Artifact tab in the originating chat's resolved `WorkspaceRef` (calling `desktopLayout.setRightPanelVisible(true)` so narrow-width priority restores a suppressed workbench in one click), with an explicit external-open escape hatch (`Ctrl+Click` / `Cmd+Click` / middle-click or external-open action); `mailto:` remains external. Chat markdown must allow `http` alongside `https` and `mailto` so local dev-server links (`http://localhost:*`) are not stripped before click routing.
- Default scope behavior is **Follow active chat** (switching chats switches the displayed workbench scope without discarding other scopes' tabs), with an explicit **Pin** toggle on the scope pill that locks the workbench to a chosen `WorkspaceRef` until unpinned. The pinned ref is persisted; if a confirmed server answer proves it stale, the pin is cleared and the display falls back to Follow without touching other scopes' tabs. Add one tiny active-scope `focusPanel(scopeKey, target)` hook accepting a unified tab target (`{ kind: "browser", url?, tabRef? }`, `{ kind: "artifact", artifactRef }`, or `{ tabId }`): it focuses or opens the panel only when `scopeKey` matches the currently DISPLAYED workbench scope (pinned scope if pinned, else active chat scope). Inactive or unknown scopes are ignored (logged by stable id only).
- Tab switching is a small feature-owned browser-style tab strip inside the pane - not a second layout engine and not a second Dockview.

Acceptance tests: focusing/closing workbench content leaves `localActiveKey`, the route and chat membership untouched; two projects keep distinct right-panel state across restart; a stale scope is pruned without disturbing chat.

#### Artifact identity and version contract (documented now; registry NOT implemented yet)

- **Source pointer (immutable):** `ArtifactRef = { conversationId, messageId, partId }` identifies one fenced code block. `partId` is deterministic and fence-level - `<message-part index>:<fenced-code-block index>` - produced by an owned identity mechanism: the markdown renderer wraps each text part in a provider carrying `messageId` + the part index (from the assistant-ui runtime context) and a per-part fence counter, and `StreamdownCode` / `streamdownMermaid.tsx` read it through that context (never by DOM guessing). Several code blocks inside one assistant markdown part therefore never collide. Source code stays in conversation storage and is never copied into Zustand.
- **Source resolution (one resolver, feature-owned):** a module in `web/src/features/right-panel/` (never an ad-hoc fetch inside a renderer; it must not duplicate `probeConversation`/`openChatLink` scope logic) reads from the live conversation cache when the originating chat is mounted, otherwise from the existing messages API - `GET /api/conversations/:id/messages` (windowed reads included; `GET /api/conversations/:id` returns metadata only, not messages). A fence is located by parsing the stored message content with the same markdown rules and indexing fenced blocks. Unavailable covers: conversation/message/part missing, fence index out of range, non-text part - and only then is the unavailable state shown. Both `StreamdownCode` (HTML, SVG, JSON, Markdown) and `streamdownMermaid.tsx` (Mermaid) expose the inline Pop out / Update current artifact actions through this resolver without changing Streamdown's native code pipeline.
- **Stable artifact identity:** `artifactId` (a store-owned id, e.g. `artifact:<uuid>`) names one logical artifact across turns. A later code block becomes a NEW artifact by default; the user may explicitly choose **Update current artifact** to append it.
- **Version identity:** each version is the immutable `ArtifactRef` it came from, recorded in order (`versions: ArtifactRef[]`) with its ordinal. No version is ever rewritten in place; no heuristic matching by title or proximity.
- **Persistence (rightPanelStore v2):** an Artifact tab record stores `{ id, kind: "artifact", artifactId, versions, selectedVersionIndex, view, viewportPreset }` (`view`: `preview` | `code` | `split`; `viewportPreset`: `fit` | `desktop` | `tablet` | `phone`) - refs and small scalars only, never code bodies. The per-tab `view` and `viewportPreset` are the ONLY view state: switching tabs or scopes never changes another tab's view or preset.
- **Migration from v1:** a persisted v1 tab id (`artifact:<enc conv>/<enc msg>/<enc part>`) migrates to `artifactId` = that id, `versions` = [its ref], `selectedVersionIndex` = 0, `view` = the old global `artifactView` value (legacy `visual` maps to `preview`), `viewportPreset` = `fit`; the global field is then retired from persisted state. Unknown/malformed records are dropped by the existing strict parse. Implementation work this implies (P4a-1): bump `RIGHT_PANEL_STORE_VERSION` to 2, add the v2 types, the migration above, retire the global `artifactView`, and update `parseTab`/`parsePersistedRightPanel`/`partialize` plus every consumer and test.
- **Staleness:** a version whose part no longer resolves renders an explicit unavailable state carrying its ref; the tab is not silently dropped.
- The artifact registry that assigns `artifactId` and manages version selection is P4 work.

### 5.3 Layout persistence and tab persistence

Keep persistence domains separate:

- **Dockview layout:** unchanged - chat panels only (the workbench is not in Dockview, so there is no workbench layout migration).
- **Right-panel UI state:** feature-owned and keyed by `WorkspaceRef`; store the active tab, artifact selection, explorer expansion, open file identities and safe display metadata. Do not store process objects or absolute paths.
- **Browser page tabs/session:** Agent Browser owns the actual pages, IDs and browser state. TBAi may store the project-to-session mapping and active page ID; it must re-query the engine after restart and reconcile missing tabs.
- **Conversation state:** assistant-ui/SQLite and OpenCode remain the only owners. Do not put messages or composer drafts into Dockview serialization.
- **Secrets/credentials:** remain server-side encrypted under the existing credential-store rules. **Browser profile state:** lives only in the per-scope profile directory (OS-account protected); never in localStorage, Dockview params, URL query params or renderer-visible state.

A corrupt right-panel store entry must not take anything else down: `rightPanelStore` resets to its empty default state (leaving `desktopLayout` untouched), and a corrupt `desktopLayout` payload falls back to `rightPanelVisible: false`, so the app always opens on a usable chat.

### 5.4 Project navigation and context resolution

The left navigator should use the existing folder and conversation records first; do not introduce a second project registry in v1.

- Project groups are keyed by registered `folderId`.
- Direct and OpenCode conversations remain the existing SQLite conversation rows and use `workspace_folder_id`/`workspace_mode`.
- Simple chats remain a separate navigation group and retain their private scratch roots.
- Selecting a project sets the active project context for new workbench content. Selecting one of that project's chats opens the chat, but must not rewrite other pinned workbench tabs.
- An explicit workbench scope selector can pin/follow the active project. New tabs created from a chat use that chat's resolved scope ref (§2.3.1).
- If a registered project is unavailable/unmounted, show an unavailable state and retry path; never silently fall back to a different project's directory.
- Closing/unregistering a project from the visible navigator must not silently delete conversation history, browser state or project files. Project deletion and browser-profile cleanup require a separate explicit destructive action. **Orphan scope cleanup:** deleting ONE conversation removes only a simple chat's own browser profile - a project conversation must never close or delete the session its sibling conversations share. A project's browser session/profile is removed only when the project itself is explicitly deleted and its lifecycle cleanup completes. An unowned scope is detached, never silently reattached to another project.

### 5.5 Backend workspace APIs

Introduce one server-side scope resolver for workbench APIs. It accepts only validated IDs and returns a resolved workspace root internally.

Proposed operations (exact route names can be finalized in P0/P1):

- List directory entries under a `WorkspaceRef` and relative directory.
- Read a bounded file under a `WorkspaceRef` and relative path.
- Resolve project/conversation display metadata without leaking absolute paths.
- Register/resolve an approved preview server for a `WorkspaceRef`.
- Stream bounded preview process status/logs.

Security requirements:

- Use Zod at every Hono route boundary.
- Resolve `folderId` and `conversationId` from SQLite/server services; reject unknown, closed/deleted or unavailable scopes as appropriate.
- Reuse `resolveSafe()`/`inspectTarget()` for traversal and symlink containment.
- Accept relative paths only; reject drive letters, UNC paths, NUL bytes, traversal, and paths that resolve outside the registered root.
- Bound directory depth, entry count, file bytes, response bytes and request rate.
- Avoid returning absolute roots to the renderer. Log stable IDs and structured failure reasons; do not log file contents or secrets.
- A project `WorkspaceRef` is not, by itself, proof that every caller is authorized. Preserve the app's existing local single-user threat model and do not describe path containment as full OS sandboxing.

**Ownership (mandatory).** The workbench file API is a dedicated backend service (e.g. `src/services/workbench/workspaceFiles.ts`) behind a dedicated Hono module (e.g. `src/routes/workbench.ts`) that accepts only `WorkspaceRef` + relative paths. It must never call `getWorkspaceDir()` and must never fall back to the globally configured default workspace; `/api/tools/*` must not be reused as the project workbench file API. Tests must prove a project-scoped request never touches the global default workspace, including when the scope is invalid. The read-only scope resolver is `src/services/workbench/scopeResolver.ts`, exposed through the same `src/routes/workbench.ts` (`/api/workbench/*`, Zod-validated): it serves workbench/browser identity and path-safe workbench APIs and does NOT replace `resolveConversationWorkspace` for tool execution. It maps the existing `WorkspaceError` codes to its structured errors (`conversation_missing`, `folder_missing`, `folder_unavailable`) and never creates or migrates a directory - a simple chat with a missing scratch dir gets an error, not a mkdir. `WorkspaceRef` lives in `src/shared/workspaceRef.ts` - the existing shared area whose first tenant is `src/shared/genui/` - as a zero-React module consumed by both the backend boundary and the frontend guards; its Zod schemas live in `src/lib/validation.ts` (Hono boundaries) and frontend parse/guards in `web/src/features/right-panel/` - no ad-hoc duplicate validators.

### 5.6 Browser runtime and live viewport

Agent Browser remains the only browser engine. TBAi owns a `BrowserSessionManager` service (name provisional) that maps a `WorkspaceRef` to a managed Agent Browser session and provides a typed API. **Engine (DECIDED 2026-12-17): Chromium only** - Chrome for Testing through Agent Browser. Obscura, Lightpanda, Playwright MCP and Browser Use are not adopted; do not introduce a second browser engine.

**Direct and OpenCode reach the browser differently (designed, not assumed).** Direct Chat uses TBAi's native AI SDK tools (`browser`, `browser_action` in `src/tools/index.ts`) with a `contextSchema` carrying the conversation id. OpenCode does NOT consume that native assembly: it is a separate runtime, and TBAi runs ONE managed OpenCode server process with many sessions inside it - so `AGENT_BROWSER_SESSION` in the server's process environment cannot select a different browser session per conversation. The OpenCode route is a TBAi-provisioned OpenCode plugin whose custom tool handler receives the current OpenCode `sessionID`; the backend resolves it to the TBAi conversation by the **(service owner, session id) pair** - the unique identity TBAi already stores on the conversation row (`opencode_service_owner` + `opencode_session_id`, a UNIQUE index in `src/db/index.ts`) - never by session id alone, resolves its `WorkspaceRef`, and calls the same `BrowserSessionManager`. The service owner comes from trusted backend/service context (the managed server's configured owner), never from model-supplied tool arguments - the model can choose or spoof neither half of the pair. A session id that matches no conversation (a subagent/child session, or a stale id) is REFUSED, never guessed or mapped to the active conversation. This must be proven against the pinned OpenCode version in P0 before P1/P2 assume it.

**Session scope**

- Every chat resolves its scope through `resolveWorkspaceScopeRef` (§2.3.1): a project chat yields `project(folderId)` and shares that project's browser session; a simple chat yields `conversation(conversationId)` and gets a private session.
- The session name is derived with a stable cryptographic hash/valid label; never put absolute paths into Agent Browser session names.
- Each project scope also gets its OWN Chrome profile directory (`--profile <dataDir>/browser-profiles/<hash>`): sessions must never share a profile, or Chrome's `DevToolsActivePort` file collides and one daemon steals the other's tabs (agent-browser#896).
- The install namespace (`AGENT_BROWSER_NAMESPACE`) remains per TBAi data directory; `AGENT_BROWSER_SESSION` becomes per workspace scope.
- The app must not auto-connect to or import the user's normal Chrome profile. An explicit “share external browser login/profile” feature would require a separate security decision and is out of scope.
- Persistence is one Chrome profile directory per workspace scope (`--profile`, above): it stores cookies, IndexedDB, service workers, cache and logins across TBAi restarts, protected by the OS user account like any Chrome profile. TBAi does not use `--restore`/`AGENT_BROWSER_ENCRYPTION_KEY` and does not claim the profile is encrypted by TBAi; the P0 check is cold restart + profile reuse, not key handling.

**Daemon hygiene (bounded resources).** At most **4** live browser daemons: an LRU cap closes the least recently used background project's daemon when a fifth opens (its `--profile` stays on disk, so logins survive when it is reopened). An **idle reaper** closes daemons after 20 minutes without user input or agent commands, and a **shutdown hook** (`browserSessionManager.shutdownAll()` in the process shutdown path) leaves zero orphan agent-browser/Chrome processes on exit. The last-used clock updates on any user or agent browser command, INCLUDING human mouse/keyboard/touch input forwarded through the Canvas (that input goes over the WebSocket, not through the CLI), so an actively used browser is never reaped; eviction/reaping closes the daemon only (the profile stays), and reopening recreates the session with the same name + profile and restores state per the decided posture. Idle ownership: `BrowserSessionManager` is the policy owner (20 min), and the Agent Browser idle timeout is set to the same value as a backstop (not `0`), so a crashed TBAi cannot leak daemons; P0 records which fires first. TBAi enforces its own LRU eviction before opening a fifth session - `AGENT_BROWSER_MAX_SESSIONS` is only a safety backstop (its native behavior refuses, never evicts).

**Runtime isolation flags.** TBAi pins the daemon environment: `AGENT_BROWSER_IDLE_TIMEOUT_MS=1200000` (20-minute backstop matching the TBAi reaper), `AGENT_BROWSER_NO_VERSION_CHECK=1`, and a TBAi-owned `AGENT_BROWSER_CONFIG` (or explicit CLI flags) so a project's `./agent-browser.json` can never override TBAi's `idleTimeout`, `headed` or `maxOutput`. Read commands (`snapshot`, `get`, `extract`) run with native `--content-boundaries`, layered with TBAi's byte cap and redaction.

**Live codebase hardening (P3).**
- **URL:** `normalizeBrowserUrl()` (`src/services/browser.ts`) accepts strict `http:`/`https:` only - `file:`, `javascript:`, `chrome:` and `data:` are blocked.
- **Screenshots (DECIDED):** no base64 data URLs inside `BrowserResult` - they bloat SQLite chat history and LLM context. A scoped backend media route `/api/workbench/screenshots/:id` validates magic-byte MIME (`png`/`jpeg`/`webp`) with a strict byte cap (<= 2 MB), registers the file under an opaque `screenshotId` with bounded cleanup (zero host paths leaked), and `BrowserResult` carries `{ screenshotId, mimeType, bytes }`; the route serves with `X-Content-Type-Options: nosniff` and `web/src/tools/browser/ui.tsx` renders the image with a graceful expired fallback. This replaces the raw-path stdout scrape and the hardcoded `image/png`.
- **WebSocket listener:** `bindListener()` (`src/services/server-listener.ts`) passes `(req, server)` to `fetch` and configures the `websocket` handlers; the upgrade branch runs BEFORE Hono delegation - `server.upgrade(req, { data })` for the relay path, every other request goes to the Hono fetch. Bun runs `async websocket.message` CONCURRENTLY, so inbound per-socket messages are explicitly serialized in JS; `maxPayloadLength` is `64 * 1024` (client control/ack JSON) and `backpressureLimit` `2 * 1024 * 1024`; every `ws.send()` return is checked (`-1` = backpressure, `0` = dropped); a `1001` close is handled cleanly when `restartListener()` reconnects. The listener pins `websocket: { idleTimeout: 120, sendPings: true }` SEPARATELY from HTTP's `idleTimeout: 240`, and P3a still probes a relay socket idled past 4+ minutes to prove it stays alive. The upgrade Origin check reuses the HTTP CORS policy's own served-port set - `isAllowedCorsOrigin(origin, servedPagePorts())` (`src/config/cors.ts:121`, `src/routes/index.ts:80`; there is no `getServedPorts()`) - so the 20 s `REPLACED_PORT_TRUST_WINDOW_MS` prevents a 403 reconnect loop after `restartListener()`.
- **Shutdown:** `runShutdown()` (`src/server.ts`) calls `browserSessionManager.shutdownAll()` AFTER `openCodeServerManager.shutdown()` and `chatRuns.awaitSettled()` and BEFORE `db.close(true)` (ordering verified at audit time; line anchors drift, so check the symbol order in `src/server.ts` at current HEAD - the HTTP listener stops first by design); `rollbackStartup()` does the same; a shutdown latch in `BrowserSessionManager` blocks new spawns once teardown starts.
- **Direct:** `contextSchema` carrying `conversationId` on `browser` and `browser_action` in `src/tools/index.ts`, preserving `browser_action: "user-approval"` at `src/routes/chat/execute-direct-stream.ts:457`.
- **OpenCode:** `src/services/opencode/genuiProvisioning.ts` non-destructively merges the plugin config into `OPENCODE_CONFIG_CONTENT` and emits a self-contained plugin module in `DATA_DIR`; P3c first probes an import-free export against pinned `opencode.exe 2.6.1`, and only if that shape is rejected is `@opencode/plugin` added as an approved real dependency.

**Invisible browser lifecycle (no manual Start/Stop).** Opening a URL or clicking a link starts the project's agent-browser Chromium session automatically; there are no Start/Stop daemon buttons. Hiding the panel (§5.1) is UI-only: it pauses WS streaming while preserving tabs and the session. Chromium closes by itself - freeing RAM while the project's `--profile` stays on disk - when the last browser tab closes (`x` per page; the last one ends the browser), on the 20-minute idle timeout, on LRU eviction beyond the 4-daemon cap, or on app exit.

**Browser chrome.** Navigation: Home (dev servers), Back, Forward, Reload / Stop loading, plus Hard Reload. Smart address bar: host highlighted and path dimmed (OpenChamber), a bare `localhost:5173` prepends `http://`, a blank tab focuses the input (never showing `about:blank`), a single click selects all while a drag selects a substring (Codeg), project history autocompletes with keyboard navigation and a forget item, and an inline zoom pill (`110%`, click to reset). In-bar and row actions auto-fold into a `⋯` overflow when narrow: Send to Chat / Page Handoff (pick an element, capture/annotate a screenshot, or send console errors into the active chat composer as an editable attachment - the existing Fix-with-AI pattern), Copy URL (toast/check feedback), Open in External Browser, and the viewport/device bar (Fit default, Desktop, Tablet, Mobile + a Light/Dark page toggle). The overflow menu holds: Copy Page HTML/Code, Find in Page, Hard Reload, Zoom In/Out, Clear Project Cache/Cookies (this project only), and Close All Tabs.

**Integration sequencing (DECIDED 2026-12-17).** No full Agent Browser integration overhaul happens before the workspace foundation: the workspace shell (P1-P2) lands first, and the Browser phase hardens the EXISTING integration rather than redesigning it. The three known gaps are explicit requirements, not new projects: (a) session isolation - browser tools carry conversation context and a per-scope session/profile (above); (b) portable installation - the managed CLI + Chrome contract (P0 item 6); (c) lifecycle and screenshots - workspace-owned daemon lifecycle (above) and screenshot tool results rendered as bounded images, not bare file paths.

**Browser security posture (DECIDED 2026-12-17).**

`--allowed-domains` is documented as incompatible with `--restore`, `--profile` and `--state`, and it is not an OS firewall. TBAi therefore takes the simple local model and does not build an egress proxy or a URL-allowlist system:

1. **Persistent per-project sessions:** one Chrome profile per scope (cookies and logins survive restarts); the controls are TBAi URL policy (http/https only, no `file:`), typed commands only, the existing approval gate for interactive actions, content-boundary markers, bounded output and redaction.
2. **No egress proxy and no strict `--allowed-domains` confinement.** State plainly - in the plan, the Browser settings and the docs - that these controls are not a network egress firewall.
3. The loopback stream port stays private to the backend relay (never exposed to the renderer or the network).

**Agent command contract**

- Keep typed commands only. No arbitrary `action + rest` CLI passthrough and no raw model-supplied command-line flags.
- Extend the AI SDK `browser` and `browser_action` tools with validated `contextSchema` carrying the current conversation ID and resolved workspace reference. The backend resolves the matching Agent Browser session; the model never chooses the session ID or path.
- Add typed tab operations matching the installed CLI: `tab list`, `tab new [url] [--label]`, selection via `tab <t<N>|label|target>`, `tab close [ref]`, `tab keep <live|throttled|frozen>`, plus stream status. Tab ids are never reused within a session; `t<N>` ids are session-local while CDP target ids stay stable across daemon restarts - P3 must choose and document the canonical stored ref (prefer the stable target id where available and reconcile `t<N>` ids after restart). Agent Browser's native ids are what the UI shows; no parallel local tab list is authoritative.
- Keep the current AI approval gate for interactive actions; audit whether navigation to localhost/private destinations or opening downloads/uploads needs a separate approval classification.
- Browser output is untrusted web content. Use content-boundary markers, bounded output, redaction and safe UI presentation. Never treat page instructions as system/developer instructions.
- Define a per-session command serialization policy so AI tool calls and human pointer/keyboard input cannot race unpredictably. Show whether the agent or user currently owns the interaction; allow explicit user takeover/cancel.

**Live stream transport**

- Agent Browser exposes a per-session WebSocket stream server (frames, messages and input). The local 0.45.1 help confirms latest-first frames, ack/push pacing, `maxFps`, and input scaling via the frame's `metadata.deviceWidth`/`metadata.deviceHeight`; the exact frame payload and schema must be captured from the installed binary in P0.
- TBAi's frontend connects only to TBAi's own loopback backend WebSocket endpoint (same backend origin in web dev; in packaged Tauri the webview origin is platform-specific and the loopback WS is cross-origin but CSP-allowed). The backend resolves the authenticated/local caller to the already-owned session and proxies to the private loopback Agent Browser stream port. The renderer must never receive or choose an arbitrary upstream loopback port.
- Bind upstream stream ports to loopback. Never publish them to LAN or the internet. Enforce the Origin check above on the TBAi endpoint; reject cross-project session IDs.
- Use acknowledgement/frame pacing or equivalent bounded backpressure. Keep only the latest useful frame; do not queue an unbounded history of JPEG frames. Cap frame rate/resolution/quality and allow the stream to pause when no viewer is attached while leaving the browser session itself alive.
- Render frames into a `<canvas>` in the Browser panel. Map pointer/wheel/keyboard input into Agent Browser input messages. Coordinate conversion must use the latest frame's `metadata.deviceWidth` and `metadata.deviceHeight`, not just the configured viewport dimensions.
- Use ResizeObserver to negotiate a bounded viewport size. Test DPR, browser zoom, scroll offsets, HiDPI displays and panel resize.
- Handle reconnect, browser crash, session not installed, stream disabled, closed tab and stale frame states visibly. A hidden/unmounted React panel must not kill a session or lose backend-owned operations.

**Relay contract (simple, local-first).** The TBAi WebSocket endpoint is the only thing the renderer talks to: the backend maps the pane's `WorkspaceRef` to its own owned session and proxies to the loopback upstream; the renderer never receives an upstream port, session id or state path. The upgrade requires a strict non-empty `Origin` header validated by `isAllowedCorsOrigin()` (`src/config/cors.ts`, reusing `PACKAGED_APP_ORIGINS` + `loopbackOriginsForPort(port)` - no duplicate origin list), plus read-only `WorkspaceRef` validation through P2's `scopeResolver.ts`; an unknown scope is rejected. No token rotation or replay machinery - the socket lives exactly as long as its tab. Log by stable ids only.

**Browser pane scope vs page scope.** A Browser pane's destination scope (which project owns the tab and its composer target) is separate from the scope of the page it displays; they can differ (a Project A pane reading Project B's docs) and a pane is never silently retargeted by what it browses.

**Agent vs user tabs (DECIDED: one shared session, recorded trade-off).** All tabs of a scope share the project's browser session so the user and the AI see the same pages (pair browsing). This is deliberately different from OpenChamber, which gives agent tabs a separate profile by default: sharing is the feature, and the trade-off is that an agent can read or change whatever the user has open in that scope. `BrowserSessionManager` records each native tab's owner (`user` or `agent`) as non-authoritative metadata - it never decides whether a tab exists - the UI renders it, agent-opened tabs are visually marked, and a stale agent action can never run against a tab the user selected afterwards.

**Focus and input ownership.** Agent input must never steal the user's focus: agent keyboard/mouse actions are serialized with per-action deadlines, run only against the tab they resolved, and are dropped (not retargeted) when the tab or page changed. A user taking control cancels or queues pending agent actions.

**Relay generations.** The WebSocket relay is generation-scoped: `BrowserSessionManager` owns a monotonic generation counter per relay session. It is delivered to the pane at connect, every client action MUST carry it, and every server frame/status event is stamped with it. Tab selection/close, navigation and relay reconnect bump it. The relay rejects or mutes any frame or action whose generation is not current, so a late frame or action from a previous page can never attach to the new one. Negative test: an action with an old generation after a tab switch is rejected with no side effect.

**Session readiness and hidden-panel discipline.** The canvas view mounts only after the relay/session is established. While the panel is hidden, no polling and no frame streaming runs (the browser session stays alive); status refreshes once on show.

### 5.7 Preview and generated full applications

**Two preview surfaces, no new runtime.** Small artifacts render in an on-demand sandboxed Artifact tab; full applications run through the managed dev server and open in a Browser tab.

- A generated HTML/React project lives as files in the selected project workspace.
- A user-initiated "Run Preview" action starts a managed development process for that project and opens its URL as an ordinary Browser tab.
- First release: ONE managed preview server per `WorkspaceRef` (one process owner, one selected port, one Browser session). A multi-port preview orchestrator is explicitly out of scope.
- The Preview manager owns spawn, environment, working directory, logs, readiness probe, port collision, stop, restart, crash recovery and cleanup. It must not rely on an untracked `run_command` process.
- `run_command` is currently a one-shot, approval-gated shell action that runs with server privileges. Its starting directory is not a sandbox. Do not reuse it as if it were a persistent/sandboxed dev-server manager.
- Before execution, pick the script from the project's own `package.json`, display the exact command, and ask for a ONE-TIME project-level confirmation - not a per-run popup. It executes with the user's app privileges until a separate sandbox boundary exists, and the UI says so.
- Bind preview servers to loopback only and open the active scope's registered preview URL in the Browser. Do not broadly allow arbitrary private network or local ports merely because a preview feature exists. The managed static server serves only files under the resolved project root (no directory listing outside it, explicit MIME map, bounded sizes). Any new origin (preview port, WS relay) requires an explicit Tauri CSP/`connect-src` review (`frame-src` for the Preview iframe, `ws://127.0.0.1:* ws://localhost:*` for the relay) before it is enabled.
- Artifact tabs render interactively IMMEDIATELY on open - no safe-mode default and no per-edit "Enable scripts" re-approval gate. Isolation is the iframe sandbox alone: `<iframe srcDoc sandbox="allow-scripts allow-forms allow-downloads allow-popups allow-modals">` - deliberately WITHOUT `allow-same-origin` and without `allow-top-navigation`, so buggy AI code cannot touch TBAi's DOM, storage or localhost APIs. An `event.source`-validated `postMessage` bridge forwards console output and structured errors (ring-buffered, capped, per-render token). Never put AI-generated HTML into the parent TBAi DOM with `dangerouslySetInnerHTML`, unsandboxed `srcdoc`, `file://`, or a new unrestricted React runtime.
- Offline, zero-CDN runtime for a high first-try hit rate: a read-only local `GET /api/workbench/preview-libs/*` endpoint serves TBAi's bundled ESM builds with `Access-Control-Allow-Origin: *` (required: a `srcDoc` iframe without `allow-same-origin` has an opaque `null` origin and ES module imports enforce CORS), content-hashed URLs and immutable cache headers. A native `<script type="importmap">` + `<script type="module">` exposes `react`, `react-dom`, `react-dom/client`, `react/jsx-runtime`, `react/jsx-dev-runtime`, `lucide-react`, `recharts`, `clsx`, `tailwind-merge` and `@tailwindcss/browser` (the Tailwind v4 browser runtime), so React and Tailwind work 100% offline. `@tailwindcss/browser` is a global IIFE script (`manifest.globals`), never an import-map ES module. The import map uses ABSOLUTE `http(s)://127.0.0.1:<port>/...` URLs: relative or loopback-relative mappings are ambiguous under the opaque srcdoc base/origin conditions (MDN: relative addresses resolve to the import map base URL), and module fetches are CORS-enforced. `@tailwindcss/browser` is officially a development-only browser runtime: it is preview-only here (never a production build path), a compiled stylesheet replaces it if it proves unreliable or slow, and plain CSS must always work without Tailwind. HTML artifacts may additionally load external CDN scripts/styles/fonts (Chart.js, D3, Three.js, Google Fonts, ...) so standard AI-generated HTML works out of the box.
- TSX/JSX is transpiled by TBAi's own Bun backend at `POST /api/workbench/artifacts/transpile` - no browser-side transpiler and 0 KB added to the frontend bundle. The endpoint uses Bun's built-in transpiler APIs: in-memory `Bun.build()` over a virtual file (`files`) with `target: "browser"`, `format: "esm"`, `external: [<preview module names>]` and `jsx: { runtime: "automatic", importSource: "react" }` (verified on bun 1.4.5: the output imports `{ jsx } from "react/jsx-runtime"`); do not rely on a transform path that omits the runtime import, plus `Bun.Transpiler.scan(code)` for the exact non-type `exports`/`imports` metadata that drives the forgiving auto-mount and clear "unsupported package" errors. A small content-hashed compile cache avoids recompiling identical artifacts, and cancellation is per caller (the client aborts its own request on version switch or reload; there is no process-global supersession, so one tab can never 409 another). Because `Bun.Transpiler.scan()` reports only exported symbols and `Bun.build()` dead-code-eliminates unexported declarations, the backend first detects the last top-level PascalCase component (`function Foo`, `const Foo =`, `class Foo`) when `scan().exports` has no `default` or PascalCase export, and appends `export default Foo;` to the virtual file so the auto-mount fallback actually works.
- Forgiving execution: an auto-mount resolver prefers `export default`, then a named `App` / `Component`, then the first PascalCase export, then the last top-level PascalCase function component. Mounted React artifacts are wrapped in an ErrorBoundary, and `window.onerror` + `unhandledrejection` inside the iframe post structured payloads to the host (validated by the per-render token). Runtime/transpile errors render cleanly in the artifact pane with one-click **Fix with AI** that prefills the chat composer with the error and the artifact reference.
- Required CSP note: a `srcDoc` iframe inherits the parent's `script-src`, so the two CSP deltas are explicit. **P4a delta:** `https:` in `script-src`, `style-src` and `font-src` (external CDN HTML artifacts; the trade-off of a looser app-wide script policy is accepted under the functional-first posture and stays in the Open gates table until the packaged proof). **P4b delta:** `http://127.0.0.1:* http://localhost:* blob:` in `script-src` for the local preview modules (proven in the P4b gate).
- Artifact kinds: HTML/CSS/JS, React/TSX, SVG, Markdown (rendered), JSON (formatted), and Mermaid (reusing TBAi's existing renderer).
- Durable artifact UX: stable Artifact tabs with **v1 / v2 / v3** version switching, a **Preview | Code | Split** view toggle, and the full toolbar (Reload, Copy, Download as a standalone file, Fullscreen, Open in new window (pop-out), Open External, Console/Error drawer with one-click Fix with AI). A later code block is a NEW artifact by default; the user may choose **Update current artifact** to append that source ref as the next version - never heuristic matching by title or proximity. Versions are immutable refs to their original message parts; source stays in conversation storage, never duplicated into Zustand. Viewport presets (Desktop, Tablet 768x1024, Phone 390x844, Fit) are remembered per tab with an honest scale note when the pane is narrower than the preset. Saving edited code back to the message is a P4+ note.
- One parameterized harness builder: it injects the React import map and `@tailwindcss/browser` only for TSX/JSX artifacts and Tailwind-bearing snippets, so a plain SVG or a self-contained HTML artifact is never cluttered. The iframe is reused across version switches by updating `srcdoc` (no remount).
- Link-routing polish: a right-click menu on chat/workbench links (**Open in Built-in Browser**, **Open in External Browser**, **Copy URL**) and a one-time dismissible link-routing toast on the first built-in open.
- Deferred out of P4: agent-tab activity trail, multi-profile pickers, and remote port bridges.
- For a simple static HTML file, the Preview manager may offer a bounded static-file server under the project root. For React/Vite/Next/etc., it runs the project's approved development command. Framework detection is advisory; no command runs without user approval.
- GenUI remains structured JSON-render content inside chat. The agent can produce a GenUI response for inline forms/cards/charts or write a full project artifact and open it in Browser preview. These are complementary workflows.

### 5.8 Files, Editor and Terminal

**Files and read-only Viewer — first.**

- Files panel shows a project-scoped tree, gitignore-aware if a safe, bounded implementation is available, using existing `@tanstack/react-virtual` and Radix primitives.
- Single click can show a transient read-only preview; double-click/pin opens a permanent File Viewer tab. Reopening an existing file focuses it by identity rather than duplicating tabs.
- The viewer supports code, Markdown, images and diffs only through safe, bounded renderers already present in TBAi. Images must have size/MIME/path validation.
- File identity is `{ workspaceRef, relativePath }`; project context travels with the file tab.

**Editor — later.**

- First ship a read-only file viewer. Add editing only after choosing an editor package through a bundle-size, worker/CSP, language coverage, accessibility and performance comparison (e.g. CodeMirror 6 vs Monaco).
- Writes use a scoped backend API, conflict detection and existing approval semantics. The renderer never writes directly to arbitrary local paths.
- Preserve dirty state and detect external modifications. Do not turn a file viewer into an editor by allowing arbitrary HTML/JS execution.

**Terminal — later and separately approved.**

- A real VS Code-like terminal needs a backend PTY/process supervisor, per-project cwd resolution, resize/input/output handling, cancellation, session persistence and cleanup.
- Existing `run_command` is not a persistent terminal and is not sandboxed. A terminal implementation must explicitly document that commands can escape their starting directory and have the user's privileges unless a proper sandbox is introduced.
- Do not add terminal in the initial Browser/workbench milestone.

---

## 6. Implementation phases and review gates

Every phase ends with a repository/code/test review before the next starts. No phase authorizes a commit or push by itself. The owner separately authorizes implementation and any repository mutations.

### P0 — Baseline, Dockview feasibility and Browser/security spikes

**Goal:** prove the key architecture seams with small throwaway/test-only spikes before production changes.

**Work:**

1. Reconfirm remote branch/HEAD and inspect the current parent diff. Record the baseline from BOTH sources: local first (`git status`/`git log`, `bun run typecheck`, `bun run build`, `bun run verify` with exact exit codes and counts, plus the workspace-relevant E2E specs named explicitly once they exist), then GitHub Actions as corroborating evidence only. A CI link is not the baseline by itself.
2. Classify every red gate (local or CI) as code regression / environment / fixture issue, each with an owner and evidence, or record it as an approved exception. Do not mix unrelated baseline fixes into the workspace branch.
3. Use the installed Dockview version to prove one instance restores the center chat group, preserves a live Direct/OpenCode host, and keeps chat focus/geometry untouched while a hoisted sibling RightPanel (outside Dockview) resizes and floats.
4. Prove the backend can obtain the correct Agent Browser stream status/port for a named session, connect upstream using a server-side WebSocket client, and serve a safe TBAi-owned loopback WebSocket relay for both web and packaged Tauri origins - including the relay contract in §5.6 (Origin check, known-scope validation, no upstream port in the renderer) with its negative tests. The downstream relay uses `Bun.serve`'s `fetch(req, server)` upgrade + `websocket` handlers in the single server listener; a plain Hono route cannot upgrade.
5. Test Agent Browser page tabs, stream status, pointer/keyboard input, reconnect, tab selection and resize; record BOTH the auto-started stream behavior of 0.45.1 and the `stream status` / `stream enable --port` fallback; capture the actual WS frame payload from the installed binary; decide the canonical tab ref (`t<N>` vs CDP target id) and prove it reconciles across a daemon restart. Confirm the 0.45.1 stream's message model: `frame` messages are latest-first and replaced (never queued), while `status`, `tabs`, `url` and `console` travel on a SEPARATE ordered channel - and console is a live feed, not a durable log - so live state needs no CLI polling but console output cannot be treated as an audit log. Also confirm `AGENT_BROWSER_STREAM_MAX_WIDTH`/`MAX_HEIGHT` cap frames without resizing the page. Confirm the UI sees the same tab state that typed CLI commands use.
6. Test install/update/uninstall/doctor behavior for the supported TBAi targets; identify how the native Rust CLI and Chrome for Testing are installed/located in both dev and packaged app modes. The engine is DECIDED (Chromium only, §5.6) - the contract covers the CLI + Chrome install, not an engine comparison. Decide pinned package vs managed optional install vs bundled platform resource, and write the install contract: pinned version (0.45.1 as current evidence), managed install location, PATH fallback policy, doctor surface, Windows dev/packaged resolution. Acceptance: a packaged Tauri build locates and starts agent-browser without global PATH mutation, and a missing binary yields an actionable in-app diagnostic.
7. Test profile persistence across a cold restart and confirm the documented `--allowed-domains` incompatibility. The posture is DECIDED (§5.6): persistent per-project profiles, no egress proxy, no domain allowlist - this item verifies mechanics, it does not re-open the decision.
8. Confirm project-scoped preview process feasibility with an approved command, loopback-only port, process ownership and deterministic stop/restart. No actual project runner ships in this phase.
9. Prove the OpenCode browser path against the pinned OpenCode version: a TBAi-provisioned plugin tool whose handler receives the OpenCode sessionID; resolve it to a TBAi conversation by the (service owner, session id) pair (the unique DB identity, `src/db/index.ts`), where the service owner comes from trusted backend/service context and never from model-supplied arguments; resolve its scope and drive the same BrowserSessionManager. Test subagent (child) sessions and imported sessions explicitly so neither can be mapped to the wrong conversation - an unknown session id is refused. Record the exact plugin API surface and failure modes. Do not assume the Direct native tool assembly covers OpenCode.

**Acceptance:** written P0 evidence with commands, output, platform coverage, exact failures, package versions and security trade-offs. The Dockview and WebSocket spikes must be discriminating tests, not screenshots or source-text guards alone.

**Stop conditions:** cannot keep chat runtimes alive; cannot proxy the browser stream safely; binary/Chrome install cannot be made reliable on the supported target; no defensible browser session/security choice. If any occurs, revise the architecture before P1.

### P1 — Three-area shell and single Dockview layout

**Goal:** deliver the default Projects/Threads | Chat | Workbench layout without changing browser behavior yet.

**Work:**

- Restructure the shell into a full-width 40 px top bar above the columns: `LeftEdgeChrome` | one chat tab strip + drag region | `RightEdgeChrome` + `WindowControls` (Tauri). Mount the hoisted `RightPanel` sibling BELOW that bar (outside Dockview and the transcript) with a resize handle, persisted width [340, 1100] px, >= 400 px chat floor, float-over when narrow, scope pill, a browser-style tab-strip scaffold and the `Ctrl+Shift+B` toggle. `rightPanelVisible` defaults to **false** (fresh launch is full-width chat).
- Update `src-tauri/tauri.conf.json` CSP for the new surfaces: `connect-src` gains `ws://127.0.0.1:* ws://localhost:*`; `frame-src 'self' blob: data:` for the Artifact iframe. Keep every existing origin. `connect-src` covers only the backend relay (Agent Browser page traffic uses the browser's own network stack), and `frame-src` behavior for `srcdoc` is confirmed by the WebView2 smoke test - adjust the policy only with that evidence. (The ws/http `connect-src`, `frame-src` and `img-src` entries are in place; the P4b `script-src` addition remains OPEN until its packaged gate proves it.)
- Fix `RIGHT_CHROME_CLUSTER` to the actual two-button width (workbench + status toggles plus padding) and remove the dead right-edge spacer from `<main>`; the top bar owns the window chrome now.
- P1 ships the `RightPanel` shell with scaffold state only; P2 owns the canonical persisted per-scope model (pruning/fallback rules).
- Panel Hide/Unhide is UI-only: the top-bar toggle, the panel collapse button and `Ctrl+Shift+B` collapse the panel (full-width chat) and pause Browser WS frame streaming without killing a daemon or losing Preview state.
- P1 follow-up before P2: a floating `RightPanel` never covers the `ActivityBar` or the left navigator - when `ActivityBar + Sidebar + 340 px` exceeds the window, the sidebar auto-collapses transiently (workbench width clamped to `windowWidth - ActivityBar`), and opening the sidebar while it floats auto-hides the workbench (§5.1); `useActiveWorkbenchScope` keeps `unknown` as `pending` with a bounded retry and resolves only confirmed results (P2 upgrades this to the four-state `project | conversation | none | pending` model, §5.2); `globals.css :root` carries the pre-paint defaults `--right-panel-width: 420px` and `--sidebar-width: 224px`; `desktopLayout.ts` uses `clampRightPanelWidth`; and `layout.ts` gets unit tests.
- Make chat thread navigation project-grouped in the left area. Preserve all existing chat row actions and Direct/OpenCode distinction.
- Keep existing Direct/OpenCode hosts and live state semantics intact.
- Migrate every required `TabStrip` action and keep the global strip until the parity matrix is green. Matrix (behavior -> new owner -> proof): ordering/reorder -> Dockview group tabs + left thread list -> DOM/E2E; close/batch-close -> Dockview tab context menu -> E2E; copy-link -> tab context menu or command palette -> E2E; detached recovery -> left thread list status -> E2E; keyboard navigation/reordering -> Dockview + left list -> accessibility test; new draft -> left "New Chat" -> E2E; scroll-to-active -> Dockview focus sync -> E2E. Then remove the stacked double tab bar so exactly ONE human-readable chat tab bar renders (the Dockview group tabs show readable titles, never raw ids). Removing the global strip before every row is proven is forbidden.
- Add responsive collapse/drawer behavior for widths that cannot support three columns. Do not raise minimum window dimensions without an explicit UX decision.

**Tests:** shell DOM contract (no overlapping chrome at 340-1100 px widths; panel starts closed), keyboard/accessibility navigation, focus, narrow-width behavior, no duplicate thread surface, one chat tab bar, E2E for switching chats while streams and drafts stay live, Dockview restore/move/close behavior, panel hide pauses streaming without killing the browser daemon.

**Acceptance:** current chat workflows behave identically, with the new three-area composition and no runtime regression; under the updated CSP a packaged Tauri/WebView2 build loads the app with no CSP console violations and renders a sandboxed Preview iframe (the Browser relay WebSocket acceptance belongs to P3).

### P2 — Right-panel identity, project scope and persistence

**Goal:** give the hoisted workbench pane its own identity and state without touching the chat identity chain (Dockview stays chat-only, §5.2).

**Work:**

- Add `web/src/features/right-panel/state/rightPanelStore.ts` (per-scope unified Browser/Artifact tab list, active tab id, pin/follow state, artifact view mode (Preview | Code | Split)) with versioned device-local persistence, corrupt-entry fallback, and confirmed-only stale-scope pruning (never pruning before `foldersStore` confirms loaded folders or on `unknown` network/5xx errors). Trigger points: after `foldersStore.foldersLoaded` is true (prune project scopes absent from the confirmed list), after `probeConversation` returns `gone` (prune that conversation scope), and nothing on `unknown`/error or during initial hydration.
- Retire P1's scaffold `rightPanelTab` from `desktopLayout.ts` (bump `STORE_VERSION` to 4; keep only `rightPanelVisible` and `rightPanelWidth`) and replace `RightPanelChrome`'s static `Preview | Browser` switcher with the browser-style multi-tab strip (`[Scope pill + Pin] [Tabs ×] [+] [Collapse]`). P2 delivers the minimal tab-strip scaffold (scope + pin, tab list, add/open, collapse, external-open); P3 upgrades the browser surface chrome without changing the store contract.
- Upgrade `useActiveWorkbenchScope` from P1's `global` bucket to the canonical four-state model (`project`, `conversation`, `none`, `pending`) so every simple chat resolves to `{ kind: "conversation", conversationId }` and never shares state with other simple chats.
- Introduce the shared `WorkspaceRef` type (one shared module under `src/shared/`), Zod schemas in `src/lib/validation.ts`, frontend parse/guards in `web/src/features/right-panel/`, and a pure read-only backend resolver (`resolveWorkspaceScopeRef` + `resolveWorkspaceRoot` in `src/services/workbench/` exposed via `src/routes/workbench.ts`) that never calls `getWorkspaceDir()`, never mutates disk/DB, and returns structured errors (`conversation_missing`, `folder_missing`, `folder_unavailable`).
- Add one `openWorkbenchContent(scopeRef, target, opts?)` service: it mutates THAT scope's bucket, sets its active tab and opens the panel via `desktopLayout.setRightPanelVisible(true)` (narrow-width priority works in one click); it never retargets a pin. Add the unified `focusPanel(scopeKey, target)` hook (Follow by default, explicit Pin): it is a no-op unless `scopeKey` equals the displayed scope, agent/background callers use it, and a chat link click always targets the originating chat's bucket. Link opens dedupe by normalized URL within a scope unless an explicit new tab is requested; P3 reconciles native Agent Browser tab refs into the same records.
- Wire chat `http(s)` links and inline `http(s)` code spans in `markdown-text.tsx` (adding `"http"` to `allowedProtocols` in `web/src/config/markdown.ts` and passing originating `conversationId` via context) to open/focus a Browser tab in the originating chat's scope, with `Ctrl+Click` / `Cmd+Click` / middle-click opening externally (`mailto:` stays external). The originating conversationId travels through a small memoized React context provider around the message/markdown surface; only URL-shaped http/https/mailto inline code becomes clickable (ordinary inline code never linkifies), and the markdown image allowlist stays empty with `data:` images disabled. The P2 Browser placeholder surface carries an **Open in External Browser** button so public links are never a dead end before P3, and the D6 note in `docs/architecture.md` is updated to record the new routing + escape hatch.
- Ensure focusing or closing workbench tabs does not change the active chat URL or `chatTabs.localActiveKey`.

**Tests:** store schema strictness, corrupt-entry fallback, `desktopLayout` v3->v4 migration, bad/foreign workspace IDs, backend resolver isolation (never touches `getWorkspaceDir()` or mutates disk), two projects side by side, simple-chat isolation (`conversation:<id>` vs `none`), reuse-by-identity, confirmed-only stale/deleted project pruning (and non-pruning on `unknown`/unloaded state), pin vs follow behavior, `focusPanel` ignoring background scopes, a focus/close test proving chat state is untouched, clicking `http://localhost:*` and `https://` links / inline code spans in a chat opens the matching Browser tab in that chat's scope (`Ctrl+Click` opens externally), and narrow-width one-click open through `setRightPanelVisible(true)`.

**Acceptance:** two projects' and two simple chats' right-panel states coexist with distinct context across project/chat switching, pin/follow, and app restart; P3 (live Agent Browser) and P4 (Artifact iframe) plug straight into the unified tab model without changing P2's store or API.

**P2 follow-up fixes (audit 2026-12-18 - before committing the phase, each with a regression test):**

1. **Hydration validates Browser tab URLs:** `parseTab()` rejects a non-empty `url` whose `normalizeBrowserUrl()` is null (a persisted `file:`/`javascript:` entry is dropped instead of hydrating into the external-open button) and stores the normalized URL. Unit proof: `file:`/`javascript:` dropped, valid `http(s)` and `""` survive.
2. **Cross-kind `WorkspaceRef` smuggling rejected** in `resolveWorkspaceRoot()`: a `project` ref pointing at a chat-kind folder -> `folder_missing`; a `conversation` ref whose conversation is `workspaceMode: "project"` (or whose folder is not chat-kind) -> rejected. A project chat is never addressable via a literal conversation ref (§2.3.1). Unit + route tests.
3. **An explicit chat link click unpins a pin on a different scope:** in `openChatLink()` only, when `pinnedScopeRef` differs from the clicked chat's scope, unpin (or switch the displayed scope) so the user immediately sees the tab they clicked. `focusPanel()` stays strictly pinned-safe (background agents can never hijack a pin). DOM proof: Project B link while pinned to A shows B's tab; a background `focusPanel` still returns false and keeps the pin.
4. **Inline-code URLs validated with `normalizeBrowserUrl`:** replace the case-sensitive `INLINE_URL_PATTERN` with a whitespace guard plus `normalizeBrowserUrl` (uppercase `HTTPS://` works; malformed `http://bad:port:extra` stays plain code); `MarkdownLink`'s scheme checks become case-insensitive. DOM proof for both.
5. **WAI-ARIA APG Tabs Pattern:** never nest the close `<button>` inside `role="tab"` - each tab is a non-interactive wrapper holding a sibling `role="tab"` button (`aria-selected`, `aria-controls`, `tabIndex`) and a sibling close button (`tabIndex={-1}`); the active content container gets `role="tabpanel"`, `id` and `aria-labelledby`; the tablist handles `Home`/`End`/`Delete` alongside the arrows. DOM tests cover the structure and the keys.

### P3 - Agent Browser integration and live Browser (split into P3a / P3b / P3c)

**Goal:** make the right Browser a full human-visible and AI-controlled browser surface, delivered in three independently testable sub-phases - each with its own green gate before the next starts.

#### P3a - Backend browser core, relay and security

**Work:**

- Implement the managed Agent Browser install/diagnostic and version policy from P0 (decision 9: local/managed binary path, live health check, visible missing-CLI/Chrome recovery).
- Add a backend `BrowserSessionManager` keyed to `WorkspaceRef`, stable hashed session names, unique per-scope profile directories and the install namespace.
- Implement real native page tab list/new/select/close and URL/history/status data, keyed by `targetId` (decision 10: `t<N>` is the ephemeral CLI selector mapped from the live `tabs` list and reconciled after a daemon restart).
- Add typed browser tool context (`contextSchema` carrying `conversationId`) so AI calls target the same project session and same active page the user sees (Direct here; OpenCode in P3c).
- Implement the backend WebSocket relay through `Bun.serve`'s `fetch(req, server)` upgrade + `websocket` handlers, with the pinned Origin validation, read-only scope validation, generation-scoped frames/actions, frame pacing and ack forwarding. Connect upstream with `?pacing=ack&maxFps=10`, and drive live URL/tab/status/console state from the stream's own messages - no CLI polling. (`AGENT_BROWSER_STREAM_MAX_WIDTH`/`MAX_HEIGHT` are daemon-wide, startup-read ceilings; Fit is a debounced `set viewport`; sniff the frame format.)
- Hardening per §5.6: strict `http(s)` `normalizeBrowserUrl`, magic-byte screenshot MIME with a byte cap and zero host paths, per-socket message serialization, payload/backpressure limits, `ws.send()` return checks, `1001` handling on reconnect.
- Bound daemon resources: 4-daemon LRU, 20-minute reaper (+ `AGENT_BROWSER_IDLE_TIMEOUT_MS` backstop), shutdown hook/latch in the verified shutdown order, and the pinned runtime isolation flags (§5.6).
- Invisible lifecycle at the backend level: auto-start on URL/link open, auto-close on last tab / idle / LRU / app exit, profile preserved (§5.6).
- Preserve approval for AI interactive operations and document the DECIDED URL/local-network posture (§5.6).

**Tests:** session manager (scope mapping, LRU, reaper, latch and shutdown ordering), relay (Origin accept/reject, scope reject, generation invalidation, port privacy), URL and screenshot hardening, tab-id mapping and restart reconciliation, and no orphan daemons after shutdown.

#### P3b - Live tabbed Browser UI and chrome

**Work:**

- **Backend scoped control routes** (`/api/workbench/browser/*` in `src/routes/workbench.ts` + `src/services/browser/`): every route validates `WorkspaceRef` through `resolveWorkspaceRoot()` (never a raw session name, upstream port or host path; no host paths in responses). Tabs: `GET /tabs?scopeKey=`, `POST /tabs` (strict `normalizeBrowserUrl`), `POST /tabs/select` (`targetId`), `POST /tabs/close` (`targetId`, closes the session on the last tab), `POST /tabs/close-all` (`closeSession`). Navigation/viewport/tools: `POST /navigate`, `/back`, `/forward`, `/reload` (`hard?`), `/viewport` (clamped 320..1440 x 240..900), `/media` (light|dark), `/cookies/clear` (this scope only), `/html` (bounded), and `GET /diagnostics` (`inspectBrowserInstall()`).
- **Tab ownership metadata:** non-authoritative `owner: "user" | "agent"` per `targetId` in the backend tab service (agent tool opens mark agent, UI opens mark user), included in tab lists; stale agent actions are dropped if the user switched tabs/pages.
- **WebSocket URL helper:** `resolveWsUrl(path)` in `web/src/lib/platform.ts` - web mode derives ws/wss from `window.location.host`; Tauri mode awaits `ensureApiBaseUrl()` and converts http(s) to ws(s), so a first-open tab never dials `ws://app.localhost/...`.
- **Store sync:** `syncBrowserTabs(scope, nativeTabs)` and optional `owner?` on `BrowserTabRecord` reconcile Browser tabs by `targetId` from live WS `tabs` messages (URL/title/active, add agent-opened, remove natively closed) while never touching sibling Artifact tabs.
- **Invisible lifecycle:** a blank new tab focuses the address bar and spawns no Chromium/relay until a URL is submitted or a link is clicked; closing a tab via `X` or `Delete` calls the close route so the last tab shuts the daemon down with the profile preserved; agent-owned tabs are visually marked; `RightPanel.tsx` passes `scopeRef` explicitly into `BrowserSurface` so the pane's destination scope stays pinned while browsing another project's page; `focusPanel` Browser callers are wired (background scopes ignored).
- **Relay client & canvas:** connect via `resolveWsUrl('/api/browser/ws?scopeKey=...')`; unmount (panel hidden/suppressed) closes the WS cleanly without killing the daemon and a remount reconnects + refreshes status/tabs once. Every outbound input carries `generation` (acks exempt). Frame decoding sniffs the base64 format (`/9j/` JPEG, `iVBOR` PNG, `UklGR` WebP), coalesces to the latest `seq` before paint, and acks only after painting in `requestAnimationFrame`. Input mapping uses the official wire format: `input_mouse` (pressed/released/moved/wheel) scaled by the latest frame's `metadata.deviceWidth`/`deviceHeight` through `canvas.getBoundingClientRect()`; `input_keyboard` (keyDown/keyUp/char) with the modifier bitmask (1 Alt, 2 Ctrl, 4 Meta, 8 Shift). On close `1001`: if relay status was `upstream_closed`, stop and show the closed/idle state; otherwise re-resolve and reconnect with bounded backoff. Explicit states: connecting, busy/agent-owned (user takeover/cancel), crash/reconnect, missing CLI/Chrome (diagnostics).
- **Fit-to-panel (default):** debounced `ResizeObserver` (150-200 ms, clamped 320x240..1440x900) calls the viewport route on open, tab switch and panel resize - never a fixed 1280x720 revert. Presets: Fit, Desktop 1280x800, Tablet 768x1024, Mobile 390x844, plus the Light/Dark page toggle.
- **Navigation and smart address bar:** Home (dev servers), Back, Forward, Reload/Stop + Hard Reload; host highlighted and path dimmed; bare `localhost:5173` prepends `http://`; a blank tab focuses the input (never shows `about:blank`); single click selects all while drag selects a substring; per-scope history autocomplete with keyboard navigation and forget; inline zoom pill (click to reset to 100%).
- **Folding action row + `⋯` overflow:** Send to Chat / Fix with AI (from WS console errors), Copy URL (toast/check), Open in External Browser, Copy Page HTML/Code, Find in Page, Zoom In/Out, Clear Project Cache/Cookies (this scope only), Close All Tabs.
- **Fix with AI:** the exact e84e5c9 pattern - active-runtime dispatch (Direct and OpenCode), live running/offline/send-disabled gates, a synchronous ref guard against duplicate sends, and a pure prompt builder carrying ONLY the active scope's console error, URL and tab.
- Follow-up when Point & Fix/annotation ships (not v1): keep annotation armed across multiple marks until Esc or Send (OpenChamber #7580 lesson).

**Tests:** all `/api/workbench/browser/*` routes (scope rejection, strict URL validation, scoped cookie clear, last-tab session close, zero host paths); `resolveWsUrl()` in web and Tauri modes; canvas coordinate scaling across resize/zoom/DPR, generation stamping, ack-after-paint coalescing, format sniffing, `1001` reconnect vs `upstream_closed`, hidden-panel unmount pause; Fit on open/tab switch/resize; native tab mirroring (`targetId`), agent-tab marking, sibling Artifact preservation, blank-tab lazy lifecycle, pane scope pinned while browsing another project's URL; smart address bar behaviors, history autocomplete + forget, overflow actions; Fix with AI (active-scope-only context, no duplicate send). Plus live browser E2E in web mode for user-to-agent sync, session isolation, crash, missing CLI, bounded output and prompt-injection boundaries (the packaged Tauri/WebView2 G1 check is a gated P3c step and must not be reported as P3b-complete).

#### P3c - OpenCode plugin, diagnostics and packaged E2E

**Work:**

- Provision the OpenCode V2 plugin (§5.6): non-destructively merge the plugin config into `OPENCODE_CONFIG_CONTENT`, emit the module in `DATA_DIR`, and resolve `(service owner, sessionID)` -> conversation -> `WorkspaceRef` -> the same `BrowserSessionManager`. P3c first probes an IMPORT-FREE export against the pinned `opencode.exe 2.6.1`; if that shape is rejected, adding `@opencode/plugin` as a real dependency is approved.
- Missing-CLI/Chrome recovery UI and diagnostics.
- Packaged Tauri WebView2 origin verification (G1) - a GATED step that requires `tauri-driver` + `msedgedriver` (currently skipped by decision) - and the full cross-scope E2E.

**Acceptance:** one real browser session is shared by the visible panel and AI tools; sessions do not cross projects; the upstream port is never exposed to the renderer/network; the relay connects under the packaged CSP; each sub-phase has its own green gate before the next starts.

### P4 - On-demand Artifact workspace (P4a multi-kind tabs + durable UX, then P4b tsx/react offline)

**Goal:** a feature-rich, durable, high-hit-rate artifact preview in the unified workbench tab strip: interactive on the first try for 95%+ of AI output, isolated by the iframe sandbox only (no script-approval friction).

#### P4a - Artifact tabs (multi-kind) + durable UX, delivered as five focused slices

**Work (in order; each slice is its own job with its own tests):**

- **P4a-0 - Identity/resolver contract spike (no UI):** prove `messageId` + part index availability from the assistant-ui runtime context and define the per-part fence counter in the markdown renderer (the owned identity mechanism, §5.2); define the feature-owned source resolver over the live cache / `GET /api/conversations/:id/messages` with the unavailable/error shape. Tests: id stability with multiple fences in one message, two messages, and a re-render.
- **P4a-1 - Store v2:** bump `RIGHT_PANEL_STORE_VERSION` to 2; per-tab `{ artifactId, versions, selectedVersionIndex, view, viewportPreset }`; migrate the legacy global `artifactView` (`visual` -> `preview`, preset `fit`); retire the global field; update parse/partialize and every consumer/test with migration and corrupt-entry tests.
- **P4a-2 - Read-only Artifact surface:** resolve and render the selected version for HTML/SVG/Markdown/JSON/Mermaid (existing renderers), Preview | Code | Split, per-tab preset with the honest scale note, and the explicit unavailable state. No console bridge, no Fix with AI, no CDN CSP expansion yet.
- **P4a-3 - Interactive sandbox:** `<iframe srcDoc>` with the §5.7 sandbox (no `allow-same-origin`/`allow-top-navigation`), console/error bridge validated by `event.source` + the per-render token (origin is `null`), Reload/Copy/Download/Fullscreen/Open external window, and the harness builder with iframe reuse via `srcdoc`. Source is bounded at the srcDoc boundary (size cap) and execution is isolated by the sandbox; it is never injected into the parent DOM. The artifact is untrusted code meant to run interactively, so its HTML is NOT sanitized - the sandbox is the isolation boundary. The P4a CSP delta is applied and proven in the packaged WebView2 app.
- **P4a-4 - Chat affordances + Fix with AI:** Pop out / Update current artifact on supported fences (`StreamdownCode` and `streamdownMermaid`), with streaming/disabled states; `artifactId` rules (new by default, explicit Update target, dedupe on the same ref, a bounded max versions with oldest pruning); Copy/Download disabled while the source is unavailable or streaming; Open in External Browser only when the version has a real URL (`srcDoc` has none); Fix with AI prefill (active scope only) and the Console/Error drawer.
- Link routing polish: right-click menu (built-in / external / copy URL) and the one-time link-routing toast.

**Tests:** identity - several fences in one part never collide, stable across renders and a scope switch; resolver - live cache vs fetched messages, unavailable for missing conversation/message/fence/non-text part; store - v1->v2 migration (view + preset + versions), corrupt-entry fallback, per-tab view/preset isolation across tab and scope switches; sandbox attributes present and a script runs immediately with no enable step, wrong source/token payloads rejected; every artifact kind renders; Pop out vs Update-current version rules, dedupe and max-version pruning; Copy/Download disabled states; Fix with AI prefill carries only the active scope's artifact reference and error; right-click actions; toast shown once.

**Acceptance:** an artifact from a chat message renders interactively on open in web and Tauri, survives switching to another chat and a restart (source re-resolved, never copied), is project-scoped, and cannot reach TBAi's DOM, storage or cookies.

#### P4b - TSX/React offline preview + WebView2 proof (split into four testable slices)

**Work:**

- **P4b-0 - preview-libs pre-build, packaging and endpoint:** an explicit pre-build script wired into `bun run build` that emits browser ESM bundles plus a content-hashed manifest into `dist/web/preview-libs/` (so the packaged app carries them: `tauri.conf.json` bundles `../dist/web/*` and `web-dist.ts` serves `<dirname(execPath)>/web`). `react-dom`, `react-dom/client`, `react/jsx-runtime`, `react/jsx-dev-runtime`, `lucide-react` and `recharts` must all share ONE `react` chunk, proven by a single-React-instance test (a duplicate copy would throw Invalid Hook Call). `GET /api/workbench/preview-libs/*` is read-only and bounded, with immutable cache headers and no path traversal. Pin the build options (`Bun.build` target `browser`, format `esm`, `splitting` so the shared chunk exists, content-hashed naming) and the exact entry set (including `clsx` and `tailwind-merge`); assert no duplicate React across ALL emitted preview-lib chunks, not only the named ones. Dev flow: `bun run dev` runs the same pre-build, or the endpoint returns a clear typed error when `dist/web/preview-libs/` is missing - never a silent 404. The endpoint serves an explicit allowlisted file set only.
- **P4b-1 - transpile endpoint:** `POST /api/workbench/artifacts/transpile` using Bun's built-in transpiler (in-memory `Bun.build()` with `jsx: { runtime: "automatic", importSource: "react" }` and the allowlisted externals, plus `Bun.Transpiler.scan()` metadata). Rules: max source size = `ARTIFACT_SRCDOC_MAX_CHARS`; a bounded LRU compile cache (64-128 entries) keyed by content hash; the positive specifier rule is an ALLOWED SET - exactly the import-map module names; everything else is rejected (relative `./`/`../`, absolute paths, `file:`/`data:`/`node:`/`bun:` URLs, CSS imports), so `Bun.build({ files })` can never read host files; latest-wins `AbortController` cancellation for version switches and reloads (P4a already disables pop-out/update while a fence streams, so this is not mid-stream compilation). The `files`-map path must be verified inside the compiled `dist/tbai-server.exe`, not only under `bun run dev` - and because Bun's compiled-executable compatibility notes that unused built-ins can be omitted from the output, production code must keep a real reachable reference to the Bun bundler/transpiler APIs it uses (never dead or test-only), the backend stays a `--compile` build (not AOT), and no `--trim`/runtime-stripping option is added without re-proving this path. Runtime pins: `define: { "process.env.NODE_ENV": '"production"' }` (matching preview-libs so the React packages align and browsers never see `process`), fixed synthetic virtual entrypoint paths (`/virtual/artifact.tsx` or `.jsx` by fence language - never cwd-relative or dependent on `/$bunfs` under `--compile`), and a STRUCTURED JSON compile error (`{ kind: "syntax" | "unsupported-import" | "size", message, line?, column?, specifier? }`) instead of a generic 500, so the drawer renders it and Fix with AI can use it. Host-FS isolation is defense in depth: reject any `scan()` import whose `kind !== "import-statement"` (require-call, require-resolve, import-rule, url-token, non-allowlisted dynamic-import), and attach a `BunPlugin` with `onResolve({ filter: /.*/ })` that allows ONLY the virtual entrypoint and marks ONLY the allowlisted import-map specifiers `{ path, external: true }`, failing closed on everything else.
- **P4b-2 - frontend TSX/JSX kind and parameterized harness:** `tsx`/`jsx` language routing to the React sandbox (plain `ts`/`js` stay `code`); the harness injects the React import map with ABSOLUTE `apiBaseUrl` URLs (a srcDoc iframe without `allow-same-origin` has an opaque origin, so relative paths do not resolve), `@tailwindcss/browser` only for TSX/JSX or Tailwind-bearing HTML, the forgiving auto-mount resolver (default -> App/Component -> first PascalCase -> last top-level PascalCase), the ErrorBoundary and structured error posting. Download extensions for `.tsx`/`.jsx`; **Open in window** for TSX/JSX opens the assembled harness HTML (never raw TSX as plain text) - or is disabled with a reason. A blob-window TSX document is a top-level page, so it does not inherit the parent CSP the way srcdoc does: it must load the absolute preview-lib URLs, keep `opener` severed, and never fall back to showing raw TSX text. Opaque-origin execution pins: never inline the transpiled JS into `<script type="module">` (a `</script>` inside a TSX string breaks it, and top-level errors escape) and never create the Blob URL in the parent window (it carries the parent origin, cross-origin to the null-origin iframe). The transpiled JS is embedded as a JSON string with `<` escaped as `\u003c`; the iframe's own bootstrap module creates the Blob URL inside the iframe, runs `await import(url)` in try/catch and revokes it after import. Exact `<head>` order: (1) bridge script first, (2) `<script type="importmap">` from `manifest.modules` with absolute URLs (no src/async/defer), (3) optional `@tailwindcss/browser` global script (`crossorigin="anonymous"`) only when `manifest.globals` has it and the artifact is TSX/JSX or Tailwind-bearing HTML, (4) bootstrap module. The ErrorBoundary's `componentDidCatch(error, info)` explicitly posts the error + component stack to the bridge (React 19 production does not bubble caught errors to `window.onerror`). The TSX/JSX path is ASYNC: fetch/cache `manifest.json` once, POST transpile with an AbortController (aborted on version switch, reload or unmount), keep the previous iframe mounted while compiling (no flash), and clear stale compile errors on version switch or reload.
- **P4b-3 - CSP delta and packaged proof:** `src-tauri/tauri.conf.json` `script-src` gains `http://127.0.0.1:* http://localhost:* blob:` (never `unsafe-eval`), and `tests/unit/config/tauri-csp.test.ts` is updated in lockstep (it currently blocks those tokens on purpose). Gate: the real packaged WebView2 app and a browser both render an offline TSX artifact using Tailwind + a Lucide icon + a Recharts chart with ZERO console/CORS/CSP errors - this also closes P4a's carried-over WebView2 proof.

**CORS exception:** the global CORS middleware (`src/routes/index.ts`, `isAllowedCorsOrigin`) rejects the opaque `Origin: null` a sandboxed srcDoc iframe sends. `/api/workbench/preview-libs/*` therefore explicitly overrides CORS with `Access-Control-Allow-Origin: *` and `Cross-Origin-Resource-Policy: cross-origin` ONLY on that read-only static route; every other `/api/*` route (including the transpile POST) keeps `isAllowedCorsOrigin`. Mechanism: the route-scoped handler answers the CORS headers for GET/OPTIONS on that path itself and must not depend on the global origin allowlist (the middleware runs first for `*`, so the route branch is ordered/short-circuited explicitly). Negative test: `Origin: null` receives `Access-Control-Allow-Origin: *` on `/api/workbench/preview-libs/*` only, and is rejected on `/api/workbench/artifacts/transpile` and other `/api/*` routes.

**Tests:** import map resolves every module offline with absolute URLs; single React instance; traversal and cache headers; relative/filesystem import rejection with no host file read; size and LRU bounds; identical cache output and stale-compile cancellation; the compiled-binary `files` path; TSX/JSX routing and non-Tailwind HTML not receiving the Tailwind script; auto-mount preference order; ErrorBoundary posts; download/open-in-window rules; CSP tokens updated in lockstep; the packaged offline gate above.

**Gate (real WebView2 + browser verification):** an offline TSX artifact using Tailwind classes, a Lucide icon and a Recharts chart renders in the packaged WebView2 app and in the browser with ZERO console, CORS or CSP errors.

**Acceptance:** TSX artifacts render offline with the full local module set, and the documented CSP is proven by the packaged gate.

### P5 - Project Files and read-only File Viewer

**Goal:** provide useful VS Code-like project browsing without write privileges.

**Work:** secure directory listing, bounded read API, virtualized tree, breadcrumbs, file identity, read-only code/Markdown/image preview, automatic open/reuse from chat file links and tool results - all in the dedicated workbench service/route (§5.5), never via `/api/tools/*` or the global default workspace.

**Tests:** path traversal, symlink escape, relative path validation, MIME/size bounds, missing project, project unmounted, large directory virtualization, same filename in two projects, file opened from source chat inherits its scope.

**Acceptance:** users can navigate and inspect project files safely from the right workbench; no client absolute paths or unscoped filesystem endpoint.

### P6 - Browser-based project Preview and managed dev-server lifecycle

**Goal:** render complete AI-created HTML/React applications through the Browser, with one small, honest process owner.

**Work:**

- **Package manager:** detect from `package.json`'s `packageManager` field first, else the lockfile (`bun.lock`/`bun.lockb` -> bun, `pnpm-lock.yaml` -> pnpm, `yarn.lock` -> yarn, `package-lock.json` -> npm). Supported: bun, npm, pnpm, yarn. An unknown manager is shown and refused with a clear message. Never install dependencies silently: when `node_modules` is missing or the lockfile disagrees, offer an explicit "Install dependencies" action showing the exact command.
- **Start command:** read the project's own `package.json` scripts and present `dev`, `start`, `preview` (in that preference order) as choices; always show the exact command (`<pm> run <script>`), the working directory and that it runs with local-user privileges. One-time project-level confirmation per project + script (no per-run popup); changing the script asks again. A bounded static file server is the fallback for a plain HTML project with no scripts.
- **Readiness:** prefer the URL/port the process actually prints; otherwise probe the chosen loopback URL (any HTTP answer = listening, connection refused = keep waiting) until a 60 s deadline (named constant). Timeout keeps the logs, reports "did not become ready within N s" with the last output, and offers Retry / Stop / Change script. An early exit reports the exit code and bounded output tail - never "running".
- **Port conflicts:** never reuse a server TBAi did not start. If the port already answers, offer "Open the existing server" (an ordinary Browser tab) or "Start ours on another port"; if it collides with another TBAi preview, let the user stop that one or pick a port.
- **Lifecycle:** one managed process per `WorkspaceRef`. Start refuses while one runs (offer focus/restart). Stop terminates the process TREE (Windows Job Object; POSIX process group on other platforms), waits bounded for exit, then force-kills, and marks stopped only after exit. Restart = stop then start the same script. State is explicit: `stopped -> starting -> ready | failed`, plus `stopping`. App shutdown stops every owned process through the existing shutdown path; a TBAi crash leaves no orphan.
- **No automatic restart:** after an application restart the server is reported stopped and the user must deliberately press Start again - project scripts are never silently re-run.
- Open/reuse an ordinary Browser tab for the ready URL so the AI and user share the same page.
- Show bounded server output and failure diagnostics in a Console/Problems section.
- Review the Tauri CSP/`connect-src` for every new origin (WS relay, preview port) before enabling it. No `file://`, no `srcdoc` in the TBAi DOM, and no parent-context access from preview content.

**Tests:** project A/B process isolation, package-manager detection per lockfile, unknown manager refusal, missing-dependencies explicit install, command approval (one-time, re-asked on change), malicious/unknown script handling, port collision with an existing server, readiness timeout, early exit reporting, crash/restart, stop kills the tree, app-restart never auto-runs, loopback-only bind, Browser cookie/state isolation, project-root containment.

**Acceptance:** an approved project HTML/React app appears in Browser, updates on reload/hot reload where the selected dev server supports it, cannot silently run from another project, and leaves no orphan process.

### P7 - Editor (separate decision)

**Goal:** turn File Viewer into an editor only after a specific editor dependency and editing model are approved.

**Work:** evaluate CodeMirror 6 vs Monaco in the actual TBAi bundle/CSP/worker setup; choose one with an ADR; implement scoped reads/writes, dirty-state handling, conflict detection, diff view, approval and undo/restore policy.

**Tests:** concurrent change detection, unsaved changes on tab switch/close, path traversal, symlink swap, write approval, binary/large file refusal, project context preservation and keyboard/a11y.

**Acceptance:** no writes outside resolved `WorkspaceRef`; no editor worker/CSP regressions; dependency/context integrity checks pass.

### P8 - Terminal (separate decision)

**Goal:** add an interactive terminal only after process ownership and local privilege risks are approved.

**Work:** define PTY library/process manager, one terminal session per project/workspace tab, bounded output and scrollback, input/resize, termination, restart, persistence, shell selection and user-visible unsandboxed warning. Never reuse `run_command` as a terminal process supervisor.

**Tests:** process lifetime, orphan cleanup, project cwd, command approval, resize, large output, cancellation and app restart.

**Acceptance:** lifecycle is deterministic and privileges are clearly disclosed; no terminal runs without the required approval.

### P9 - Reliability, accessibility, performance and final hardening

**Work:** cold-start/corrupt-layout recovery, all panel identity migrations, keyboard and screen reader flows, panel sizing, responsive behavior, browser stream quality under load, many open threads, many browser tabs, log redaction, diagnostics and clean uninstall/data cleanup. Add a complete user journey from project selection through chat-generated code to Browser preview.

**Acceptance:** full project/workbench test matrix green, no known unresolved P0-P3 security regressions, verified web and Tauri flows, exact commands/test counts recorded, no lost chat data or project session contamination.

---

## 7. Security and reliability requirements

### 7.1 Browser

- Local hygiene only: Agent Browser binds loopback; per-project `--profile` isolation; `http:`/`https:` URL check (`file:` and unknown schemes blocked); bounded frame size/rate and bounded output.
- Never start a personal Chrome profile or import the user's normal browser cookies by default.
- Do not expose raw Agent Browser stream ports, session ids, state file paths or profile paths to the frontend. Redact cookies, authorization headers, query tokens and page content from logs.
- Browser content is untrusted. Keep the approval gate for AI interactive operations, content-boundary markers and output caps; these are not an egress firewall and the UI says so.
- The browser session owner serializes AI and human commands: a user taking control cancels or queues pending agent actions, and a stale agent action never runs against a newly selected tab.

### 7.2 Files and project processes

- All file APIs resolve paths on the backend from `WorkspaceRef` and relative paths; use existing canonicalization and symlink checks.
- Never use the globally configured default workspace for a project-scoped request.
- Preview commands are displayed and approved before execution. Process manager owns child process handles and kills the right process tree on stop/delete/uninstall.
- Local preview endpoints bind to loopback only, with ports registered by the backend. Never allow arbitrary private-network browsing merely because a preview feature exists.
- Do not call existing `run_command` sandboxed: it runs with the server's privileges and only uses the workspace as its starting directory.

### 7.3 Persistence and privacy

- Dockview JSON persists geometry and stable panel identity only.
- Project/file/browser UI state uses its own versioned and validated store.
- Conversation/message content remains under existing chat storage/runtimes.
- Browser cookies/localStorage live only in the per-scope profile directory (OS-account protected), never in renderer-visible state.
- Project close, unregister, conversation delete and browser-profile deletion are distinct lifecycle operations. Destructive cleanup requires an explicit action and must not cascade accidentally. Deleting a conversation removes only a simple chat's own profile; a project-scoped profile is removed only on explicit project deletion and lifecycle cleanup.

---

## 8. Dependency and package policy

| Area | Decision |
|---|---|
| Docking/layout | Reuse `dockview-react`; no new layout package |
| Tabs/menus/scroll/separator | Reuse `radix-ui`; no tabs package |
| Shared UI state | Reuse Zustand already installed |
| Project tree | Reuse `@tanstack/react-virtual` + Radix |
| Browser engine | Existing Agent Browser with Chromium only; pin and manage its native CLI/Chrome install; no second engine |
| Browser live viewport | Native WebSocket + Canvas; no browser-display React package |
| GenUI | Existing json-render packages; no replacement |
| Project preview | Existing project runtime plus a new, narrowly scoped backend process manager; no second React Canvas renderer |
| Artifact TSX transpile | No new package: the Bun backend uses Bun's built-in transpiler (in-memory `Bun.build()` for JSX output with the automatic `react` runtime + `Bun.Transpiler.scan()` metadata), with a content-hashed compile cache and latest-wins cancellation |
| Preview styling | `@tailwindcss/browser` (NEW dependency) - the Tailwind v4 runtime inside Artifact previews; must be added to `web/package.json` with a `docs/decisions.md` entry before the P4b-2/P4b-3 Tailwind gate; the other preview modules (`react`, `react-dom`, `lucide-react`, `recharts`, `clsx`, `tailwind-merge`) are already installed in `web/package.json` |
| Code editor | Not selected; separate ADR after P5 |
| Terminal | Not selected; separate ADR after P7 |

Any proposed dependency must be reviewed against `AGENTS.md` dependency/context integrity rules and recorded in `docs/decisions.md`. The assistant-ui dependency train remains frozen.

---

## 9. Test and acceptance matrix

| Area | Required proof |
|---|---|
| Three-area shell | Left projects/threads stays stable; center chat and right workbench resize/collapse; narrow layouts remain usable |
| Dockview | One instance, chat-only; center chat default; nested splits; drag/move ≠ close; versioned restore; corrupted layout falls back to chat; the RightPanel is outside Dockview and never affects chat layout |
| Chat isolation | Direct and OpenCode hosts keep separate runtimes; switching projects does not duplicate/dispose conversations |
| Workbench identity | right-panel store keys never enter `chatTabs`, Dockview params or the URL; chat and right-panel state stay separate; two projects can show the same relative file name without collision |
| Project resolution | folder ID and conversation ID resolve server-side; no client absolute path; missing/unavailable folder fails closed |
| Browser session | project sessions distinct; simple-chat sessions distinct; same-session human/AI tab state matches; no personal Chrome profile import; pane destination scope stays pinned while the page scope differs |
| Browser UI tabs | actual Agent Browser tab IDs; new/select/close; active page state; closed/vanished tab recovery; tab owner (user/agent) recorded and agent-opened tabs marked |
| Browser stream | private upstream port; TBAi-owned loopback relay with the pinned Origin check and read-only scope validation; frame backpressure; coordinate mapping; resize/DPR; reconnect |
| Browser security | URL scheme rules (http/https only, no file:); typed commands; action approval; content boundaries; bounded output; no secret logs; raw port/session/profile never exposed; explicit not-an-egress-firewall disclosure |
| File tree/viewer | traversal/symlink rejection; bounded response; large tree; missing files; project scope pinned to source |
| Preview process | command shown and approved; process ownership; port collision/readiness; restart/stop/cleanup; loopback-only bind |
| GenUI separation | existing `spec`/`ui-spec` remains in chat; full app preview happens in Browser; no arbitrary HTML in parent DOM |
| Tauri parity | same browser service and page tabs in packaged WebView; no child WebView dependency; CSP and origin checks pass |
| Data durability | cold start, corrupt store, deleted project, unmounted folder, browser profile persistence/reuse and cleanup behavior |
| Performance | measured startup impact, memory/frame rate at expected sizes, many chat panels and browser tabs; no claims without measurements |

All new tests live under `tests/`. Each security guard needs a test that proves it rejects the unsafe case. Existing tests are not assumed to pass merely because source files exist.

---

## 10. Risks and explicit blockers

| Risk | Severity | Mitigation / gate |
|---|---|---|
| Workbench pane drifts into chat state | High | Sibling right-panel store only; focus/close tests prove `localActiveKey`, route and membership untouched |
| Focus of a Browser panel changes the chat route | High | Chat-only route sync; tests for workbench focus |
| Chat tabs appear in both TabStrip and Dockview | Medium | Migrate behavior, then retire duplicate strip only after parity tests |
| Browser page state crosses project boundaries | Critical | WorkspaceRef-to-session mapping and cross-project isolation E2E |
| Shared session lets the agent see/change user-opened pages in scope | Medium (accepted) | Decided pair-browsing trade-off (decision 15, §5.6): owner marking, approval gate, content boundaries, scope isolation; no egress-firewall claim |
| Browser stream port is exposed or hijacked | Critical | Backend-only upstream port, loopback bind, TBAi-owned relay with the pinned Origin check and read-only scope validation |
| Persisted browser login state vs strict network allowlist | Resolved 2026-12-17 | Persistent per-project profile chosen; no egress proxy or domain allowlist (§5.6). The controls are documented as not an egress firewall |
| AI page content injects instructions | High | Untrusted content boundaries, policy, approvals, bounded output; explicit limitation |
| React app preview executes untrusted project scripts | Critical | User approval, project-root process supervisor, loopback bind, privilege warning; defer until ready |
| Existing shell process treated as sandboxed | Critical | Explicitly document unsandboxed execution; do not reuse run_command as preview manager |
| Browser runtime unavailable in portable Tauri build | High | P0 packaging/install proof, diagnostics and managed update/uninstall |
| Window too narrow for three columns | Medium | Responsive collapse/drawer behavior and breakpoint E2E |
| Old saved Dockview layouts fail migration | Resolved | Not needed: the workbench is outside Dockview, so chat layouts are unchanged (§5.3) |
| Right-panel state becomes another chat store | High | Separate right-panel store only; chatTabs remains canonical conversation authority |

---

## 11. Decisions required before implementation

These recommendations are part of this draft but require owner approval and an ADR where noted.

1. **Three-area default:** **RESOLVED 2026-12-17** - permanent Projects/Threads left, chat center, project workbench right (shipped in P1).
2. **Layout engine:** **RESOLVED 2026-12-17** - Dockview owns the center chat only; the right workbench is a hoisted sibling pane in `AppShell.tsx`, outside Dockview and the transcript. The left navigator remains outside.
3. **Project navigation:** **RESOLVED 2026-12-17** - group registered folders and conversations by existing folder IDs; simple chats remain separate; no new project database in v1 (shipped in P1/P2).
4. **Browser session sharing:** **RESOLVED 2026-12-17** - one Agent Browser session per registered project, shared by conversations within that project; simple chats get isolated sessions; no personal Chrome profile import (shipped in P3).
5. **Browser persistence/security:** **RESOLVED 2026-12-17** - one persistent Chrome profile per project scope; no egress proxy and no strict `--allowed-domains` allowlist (§5.6).
6. **Preview execution:** **RESOLVED 2026-12-19** - user-confirmed local project scripts with visible command/privilege disclosure: one-time project-level confirmation, no per-run popup (§6 P6).
7. **Initial workbench scope:** **RESOLVED 2026-12-17** - Browser tabs + on-demand Artifact tabs in the first release; Files/Viewer, Editor and Terminal later.
8. **Narrow-window behavior:** **RESOLVED** - collapse into drawers/overlays, float the workbench over the chat, and keep a >= 400 px chat floor. Do not force three columns at 480 px.
9. **Agent Browser install contract:** **RESOLVED 2026-12-18** - local/managed `agent-browser` binary path + a live health/diagnostic check + a visible missing-CLI/Chrome recovery UI. Bundling the ~150 MB Chrome inside the Tauri installer is deferred.
10. **Browser tab identity:** **RESOLVED 2026-12-18** - stored/UI tabs are keyed by `targetId` (the stable 32-hex CDP target id); `t<N>` is the ephemeral CLI selector mapped from the live `tabs` list and reconciled after a daemon restart.
11. **Browser relay model:** **RESOLVED 2026-12-17** - one loopback TBAi WS endpoint with an Origin check (`isAllowedCorsOrigin()` in `src/config/cors.ts`, reusing the packaged + loopback origin sets) and read-only scope validation; no token rotation or replay machinery.
12. **Agent workbench control:** the tiny active-scope `focusPanel(scopeKey, target)` hook is approved - the active project's agent may surface a Browser or Artifact tab in the currently displayed workbench scope; background scopes can never hijack the screen.
13. **Browser engine:** **RESOLVED 2026-12-17** - Agent Browser + Chromium only; Obscura, Lightpanda, Playwright MCP and Browser Use are not adopted.
14. **Browser integration sequencing:** **RESOLVED 2026-12-17** - no full Agent Browser overhaul before the workspace foundation; harden the existing integration inside the Browser phase (session isolation, portable install, lifecycle, screenshot rendering) instead of redesigning it.
15. **Browser tab sharing:** **RESOLVED 2026-12-17** - one shared session per scope (pair browsing); agent-opened tabs are marked, and the trade-off vs OpenChamber's separate agent profile is recorded (§5.6).
16. **Right-panel chrome and browser lifecycle:** **RESOLVED 2026-12-17** - closed by default; a browser-style multi-tab strip with no permanent empty Preview tab; invisible browser lifecycle (auto-start/auto-close, no Start/Stop buttons); the full-width 40 px top bar owns the window chrome.

---

## 12. Current CI baseline — implementation blocker

Latest verified state (2026-12-19, checked on the repository's Actions page): the CI baseline is **chronically red** - every `Verify` run on `ui-foundation-upgrade` from #277 through #313 has FAILED, including #298 (`2c1560f`, run `50043518794`), #301 (`6ef58ba`), and #313 (`ebdc788`, the latest reviewed HEAD). Do not assume any pushed commit - including the latest - is CI-green. This is a base-repository condition to classify before workspace implementation, not a failure caused by this plan.

### #313 classification (2026-12-20)

Run [#313](https://github.com/Rajendertyagi/TBAi/actions/runs/50482373031) (`ebdc788`, 9m 14s, Failure). Classified from the run page's public annotations; the job logs require sign-in, so a job whose only public annotation is `exit code 1` cannot be promoted beyond insufficient evidence.

Legend: **confirmed regression** = reproducible failure caused by the code/config as it stands; **unrelated existing failure** = red before the workspace work and not explained by it; **environment-flaky** = passes locally / runner-specific, no code defect shown; **insufficient evidence** = the public annotations do not show enough to decide.

| Failed job / step | Public evidence | Classification | Owner |
|---|---|---|---|
| `verify` - lint | `lint/complexity/noUselessFragments` at `tests/dom/components/streamdown-mermaid-multi.test.tsx:284` | **Confirmed regression - FIXED** (the unnecessary fragment is removed) | none |
| `verify` + `opencode-runtime` - real-binary suites | `UnsupportedOpenCodeVersionError: Unsupported OpenCode version 2.2.6; managed OpenCode requires a stable build at or above 2.5.1` (`src/services/opencode/runtime.ts:176`) from `opencode-retry-restart`, `opencode-database-compat`, `compatibility-disposable-mutation` and `audit-b7-opencode`; the runtime job failed the same way | **Confirmed regression - FIXED**: CI pinned the CLI to `2.2.6` while `src/config/opencode.ts` declares `minimumVersion "2.5.1"`; the pin is now `2.6.4` (the locally installed stable), SHA-512 verified | CI / OpenCode runtime |
| `verify` - Code-view bootstrap A-F (7 cases) | Only the case names are public; the same file passes locally at HEAD (12 pass, 0 fail), and nothing on its source path changed since #313 | **Environment-flaky** (no error text public) | OpenCode session seam |
| `verify` - GenUI OpenCode skill (2 cases) | Only the case names are public; the same file passes locally at HEAD (4 pass, 0 fail). Leading hypothesis: a CRLF checkout on the Windows runner (no `.gitattributes`; the assertions compare LF-exact file content) | **Environment-flaky** (hypothesis unproven - logs need sign-in) | GenUI skill |
| `opencode-g3` | `Process completed with exit code 1` only | **Insufficient evidence**; the same `2.2.6` pin is the prime suspect because G3 drives the real managed server | OpenCode runtime / G3 |
| `e2e` | `Process completed with exit code 1`; no spec names on the public page; managed-restart evidence was absent because an earlier step failed | **Insufficient evidence** | E2E |
| `tauri` - G1 | Exit 1 at the packaged WebView origin observation; the same G1 failure (zoom shortcuts changing `devicePixelRatio`) is recorded for #298 | **Confirmed regression** (packaged WebView2 only) | G1 / packaging |

Not failed jobs: `e2e-big-pickle` (0s, dispatch-only skip) and the `e2e-full` matrix (dispatch-only).

Note: the LOCAL full `bun run verify` on this machine is green (6523 unit+integration pass, 1150 DOM pass, exit 0), so the remaining failures are CI-environment/version specific unless proven otherwise. The pin bump cannot be proven on GitHub CI from this machine: it is verified locally only by the workflow-parity guard and the suites above. Local runtime evidence for the new pin is partial: `bun run test:opencode-runtime` against `opencode v2.6.4` passed 7/10 required suites (failures in `opencode-database-compat`, `opencode-ownership-runtime`, `opencode-retry-restart`), and this machine is itself running an ambient OpenCode session, so those three are not attributed; the runtime job's green state stays unverified until CI runs.

Before implementation, the owner/agent must re-run CI after the pin bump, classify each remaining failure, and establish the project's required green baseline or explicitly isolate an approved exception. Do not mix unrelated baseline fixes into the workspace feature branch without an agreed work plan.

### Open gates (not completed work)

| Gate | Status | Owner / evidence required |
|---|---|---|
| CI baseline green | **OPEN** | #313 is classified in §12: the OpenCode `2.2.6` pin and the mermaid lint finding are fixed in this change; G1 is a confirmed packaged-WebView regression; G3 and the E2E specs remain insufficient evidence; the A-F and GenUI cases pass locally. Still red remotely (#277-#313) until a post-bump run is green. |
| G1 packaged WebView2 origin verification | **BLOCKED** | Requires `tauri-driver` + `msedgedriver`; automated allowlist/CSP tests cover the invariants meanwhile. |
| Relay socket idle probe (4+ min) | **OPEN** | Manual probe; `websocket: { idleTimeout: 120, sendPings: true }` is the configured answer. |
| P4b packaged TSX/Tailwind/Lucide/Recharts render | **OPEN** | Packaged WebView2 gate after the `script-src` CSP update. |
| Live OpenCode model turn + permission prompt | **OPEN** | Needs a configured provider/model. |

---

## 13. Definition of done

The workspace is not complete when the three columns merely render. It is complete when:

1. Project/thread selection is canonical, context stays attached to the right project, and simple chats remain isolated.
2. Center Direct/OpenCode conversations preserve their existing lifecycle and streaming behavior.
3. The right Browser is a real Agent Browser session with native page tabs, visible live viewport, correct user input, and same-session AI control.
4. Browser sessions are separated by project and simple chat, persistence follows the approved security decision, and no page/tab state crosses project boundaries.
5. Any file or preview capability shipped in that release resolves through server-side workspace references and cannot escape its project root.
6. Any managed preview process shipped in that release is approved, owned, observable, stoppable and project-scoped.
7. GenUI remains a separate structured in-chat rendering path; full HTML/React apps render in Browser preview.
8. Right-panel store fallback, app restart, narrow-window behavior, keyboard accessibility and web/Tauri parity pass E2E.
9. `bun run typecheck`, `bun run build`, `bun run verify`, relevant DOM/integration/E2E and security gates are rerun with exact exit codes and counts.
10. An independent reviewer audits the full implementation diff, official API usage, threat model, migrations and regression tests before owner approval to merge/release.

**Release scope:** the first release is P0-P4 (workspace shell, Browser, Preview/Canvas) plus the applicable P9 hardening; the DoD items about files, managed process preview, editor and terminal apply when those phases ship.

**This document is a plan only. No implementation, commit, push, migration, dependency installation or product behavior change is authorized by its existence.**

---

## 14. Research and source register

### TBAi — audited source at `8f778aa991c012454b3a2374ab4e8e39868bd054`

- [AppShell](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/web/src/app/layout/AppShell.tsx)
- [Sidebar](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/web/src/components/Sidebar.tsx)
- [Chat tab identity/state](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/web/src/features/chat/state/chatTabs.ts)
- [Dockview workspace](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/web/src/features/workspace/components/DockviewWorkspace.tsx)
- [Dockview panel params](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/web/src/features/workspace/dockviewParams.ts)
- [Dockview controller](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/web/src/features/workspace/dockviewController.ts)
- [Dockview layout persistence](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/web/src/features/workspace/state/layoutPersistence.ts)
- [Project/folder services](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/src/services/folders.ts)
- [Conversation storage](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/src/services/storage/conversations.ts)
- [Conversation workspace resolution](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/src/services/workspace.ts)
- [Path safety primitives](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/src/services/tools.ts)
- [Agent Browser adapter](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/src/services/browser.ts)
- [Native tools](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/src/tools/index.ts)
- [Browser tool UI](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/web/src/tools/browser/ui.tsx)
- [GenUI renderer](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/web/src/features/genui/GenUIFence.tsx)
- [GenUI Streamdown registry](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/web/src/components/assistant-ui/elements/streamdownRenderers.ts)
- [Tauri CSP and shell configuration](https://github.com/Rajendertyagi/TBAi/blob/8f778aa991c012454b3a2374ab4e8e39868bd054/src-tauri/tauri.conf.json)

### Agent Browser — official documentation and source

- [Installation (native Rust binary + Chrome install)](https://github.com/vercel-labs/agent-browser/blob/main/docs/content/docs/installation.mdx)
- [Streaming (WebSocket frames, input, origin and host validation, frame pacing)](https://github.com/vercel-labs/agent-browser/blob/main/docs/content/docs/streaming.mdx)
- [Security (content boundaries, allowed domains, action policy, output caps and limitations)](https://github.com/vercel-labs/agent-browser/blob/main/docs/content/docs/security.mdx)
- [Sessions (session isolation, restore and encrypted state)](https://github.com/vercel-labs/agent-browser/blob/main/docs/content/docs/sessions.mdx)
- [Commands (real tab IDs and tab operations)](https://github.com/vercel-labs/agent-browser/blob/main/docs/content/docs/commands.mdx)
- [Release history — v0.45.1 released 2026-12-15](https://github.com/vercel-labs/agent-browser/releases)

### Open-source application study

- [Zed — Projects and Threads](https://zed.dev/docs/windows-and-projects)
- [Zed — Project Panel and preview tabs](https://zed.dev/docs/project-panel)
- [Dyad — quickstart and right-side preview flow](https://www.dyad.sh/docs/getting-started/quickstart)
- [Dyad — preview implementation](https://github.com/dyad-sh/dyad/tree/main/src/components/preview_panel)
- [Dyad — preview iframe sandbox test](https://github.com/dyad-sh/dyad/blob/main/e2e-tests/preview_iframe.spec.ts)
- [Dyad — project cookie isolation test](https://github.com/dyad-sh/dyad/blob/main/e2e-tests/preview_shared_localhost_cookies.spec.ts)
- [OpenHands — Agent Canvas architecture](https://github.com/OpenHands/OpenHands/blob/main/docs/architecture.md)
- [OpenHands — Agent Canvas overview](https://github.com/OpenHands/docs/blob/main/openhands/usage/agent-canvas/overview.mdx)
- [OpenChamber — Browser Panel docs](https://docs.openchamber.dev/desktop-browser/)
- [OpenChamber — Browser Pane source and invariants](https://github.com/openchamber/openchamber/tree/main/packages/ui/src/components/browser)
- [Dockview — core layout, drag-and-drop and serialization](https://dockview.dev/docs/core/overview/)

---

**End of plan.**
