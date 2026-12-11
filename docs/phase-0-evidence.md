# Phase 0 Evidence — Streamdown Migration Spike

Date: 2026-12-12. Worktree: `D:\Temp\tbai-streamdown`, branch
`streamdown-migration` (base `5dad93a`). Plan:
`docs/2026-12-11-streamdown-migration-plan.md`.

Environment: bun 1.4.5 (no Node installed), dependencies pre-installed
(`bun install --frozen-lockfile`). Heavy-slot helper
(`heavy.cjs wait/claim`) was acquired for builds/tests; its `claim` mode
detaches the child and loses stdout/exit codes, so exit codes below were
captured with foreground re-runs after acquiring tickets. This is recorded
here rather than hidden: every exit code quoted was observed directly.

Verdict key: **PASS** = proven with recorded evidence; **FAIL** = proven
not to work as hoped; **UNVERIFIABLE** = cannot be proven in this
environment (reason stated).

---

## 1. Resolved-tree proof — PASS

Question: after removing the direct `@assistant-ui/react-markdown` pin,
does exactly one copy (0.14.27) remain?

Before (pinned state, `web/package.json` has `"@assistant-ui/react-markdown": "0.14.24"`):

```
$ bun pm ls --all | grep react-markdown
├── @assistant-ui/react-markdown@0.14.24
│   └── @assistant-ui/react-markdown@0.14.27
├── react-markdown@10.1.0
```

`bun.lock` before contained both entries:
`"@assistant-ui/react-markdown": ["@assistant-ui/react-markdown@0.14.24", …]`
and `"@assistant-ui/react-streamdown/@assistant-ui/react-markdown": ["@assistant-ui/react-markdown@0.14.27", …]`.

Procedure: removed the direct pin line from `web/package.json`, ran
`bun install` (exit 0, `1 package removed`).

After:

```
$ bun pm ls --all | grep react-markdown
├── @assistant-ui/react-markdown@0.14.27
├── react-markdown@10.1.0
```

`bun.lock` after: single entry
`"@assistant-ui/react-markdown": ["@assistant-ui/react-markdown@0.14.27", …]`.
The `web/node_modules/@assistant-ui/react-markdown` junction disappeared
(correct: no longer a direct web dependency), and resolution from inside
`@assistant-ui/react-streamdown` resolves to the single 0.14.27 store path
(`node_modules/.bun/@assistant-ui+react-markdown@0.14.27+…`).

Resolution change recorded: **0.14.24 → 0.14.27** (upgrade, transitive via
`@assistant-ui/react-streamdown@0.3.24` which depends on
`@assistant-ui/react-markdown ^0.14.27`).

Restoration: `git checkout -- web/package.json bun.lock` followed by
`bun install --frozen-lockfile` (exit 0, `Checked 535 installs across 622
packages (no changes)`); tree verified back to two copies (0.14.24 +
nested 0.14.27). `git status` clean apart from this spike's new files.

## 2. Build with pinned deps — PASS

Command: `bun run build:web` (foreground capture).

- Exit code: **0**. Vite: `✓ built in 3.40s`, `[build:web] built and stamped dist/web`.
- Only warning: chunk-size advisory (`Some chunks are larger than 500 kB`),
  pre-existing and unrelated.
- `@streamdown/code@2.0.1` declares `engines.node >=20`; under bun 1.4.5
  the build emitted **no engines warning** and succeeded. (Bun does not
  enforce the field; the runtime target is the webview, per plan.)

## 3. `@source` / Tailwind CSS — PASS

Added to `web/src/styles/globals.css` (then reverted with
`git checkout -- web/src/styles/globals.css`):

```css
@source "../../node_modules/streamdown/dist/*.js";
@source "../../node_modules/@streamdown/code/dist/*.js";
@source "../../node_modules/@streamdown/math/dist/*.js";
@source "../../node_modules/@streamdown/cjk/dist/*.js";
@source "../../node_modules/@streamdown/mermaid/dist/*.js";
```

Rebuilt (`bun run build:web`, exit 0). Emitted CSS grew
**452,029 → 459,344 bytes (+7,315)** and now contains the Streamdown caret
pseudo-element rule, proving the glob traverses bun's `node_modules`
junctions into the isolated `.bun` store:

```
.\[\&\>\*\:last-child\:not\(\[data-sd-caret-hidden\]\)\]\:after\:inline>:last-child:not([data-sd-caret-hidden]):after{content:var(--tw-content);display:inline}
```

`--streamdown-caret` also present. `data-sd-animate` absent, as expected:
animated keyframes live in `streamdown/styles.css` (imported separately in
Phase 1), not in Tailwind utilities. Baseline CSS (before `@source`) had
none of `data-sd-caret-hidden` / `--streamdown-caret` / `data-sd-animate`.

**Answer to the open question: yes, `@source` through bun junctions works;
no `@source inline()` safelist fallback is needed for the caret rule.**

## 4. Highlighting proof (BLOCKER gate) — PASS

Spike test: `tests/dom/components/streamdown-spike.test.tsx` (6 tests).
It renders `StreamdownTextPrimitive` inside an assistant-ui runtime
(`useExternalStoreRuntime` + `ThreadPrimitive.Messages` +
`MessagePrimitive.Parts`, the pattern in
`tests/dom/components/chat-window-status-pill.test.tsx`) with:

- `plugins={{ code }}` from `@streamdown/code` (`createCodePlugin` singleton,
  themes `["github-light", "github-dark"]`, also passed as `shikiTheme`);
- `components={{ CodeHeader, SyntaxHighlighter, pre, code }}` where the
  custom `SyntaxHighlighter` calls `plugin.highlight()` from an effect and
  renders token spans through the adapter-provided `Pre`/`Code`, and
  `pre`/`code` destructure `node` out;
- `componentsByLanguage={{ diff: { SyntaxHighlighter } }}`.

Command:
`bun test --isolate --preload ./tests/setup/dom-preload.ts tests/dom/components/streamdown-spike.test.tsx`
→ **6 pass, 0 fail, 17 expect() calls, exit 0** (re-run after
`biome check --write`: still 6 pass; `biome ci --error-on-warnings` clean).

Assertions proven:

- **Highlighted token spans render** for a fenced TS block: spans with
  inline `color: #…` styles; the `const` keyword is its own styled span
  (real tokenization, not one styled blob). Highlight is async
  (plugin returns `null` while the grammar loads, callback delivers
  tokens); the test polls with `act()` flushes.
- **CodeHeader receives the full fence text**: recorded calls include
  `{language: "ts", code: <full fence body>}` — copy fidelity holds.
- **Diff renderer called exactly once** (mount-counted via effect):
  `diffMounts === 1`, marker element present with the diff text.
- **No `node` leak**: zero elements carry a `node` attribute (the
  destructure-out overrides work under the adapter).

Note on imports: the spike imports the Streamdown packages via relative
paths into `web/node_modules` because they are web-workspace dependencies
and do not resolve from the root `tests/` tree under bun
(`Cannot find module '@streamdown/code'`). Phase 1 must resolve this
(root devDeps or equivalent) before permanent tests rely on it. The plan's
"tests resolve through web junctions (verified)" claim does **not** hold
for bare specifiers from `tests/` — recorded here as a correction.

## 5. Mermaid under adapter — PASS (determined); native rendering FAIL

Same wiring, ```mermaid fence (`graph TD;\n  A-->B;`), code plugin only,
no `componentsByLanguage.mermaid`, no `plugins.mermaid`:

- No `<svg>` rendered; the fence source text (`graph TD`) is present as
  code. **Mermaid renders as code under the adapter** (consistent with the
  earlier inconclusive spike; now determined).

Finding for Phase 4 (not fixed in spike, per scope): a custom mermaid
renderer via `componentsByLanguage.mermaid` using the lazily loaded
`@streamdown/mermaid` singleton (`getMermaid().render`) is required.
`graph TD;` acceptance (normaliser deletion) remains a Phase 4 check
against that renderer.

## 6. Shiki theme visual diff — PASS

Computed-colour evidence from the spike test (same TS fence, `const`
keyword token):

- Streamdown `@streamdown/code` with `["github-light", "github-dark"]`:
  light colour **`#D73A49`**, style attribute
  `color: #D73A49; --shiki-dark: #F97583;` — dual-theme vars present, so
  dark mode rides `--shiki-dark*` as the plan requires.
- Current react-shiki setup (`github-light-default`, highlighted directly
  via a second plugin instance): light colour **`#CF222E`**.

**The themes differ** (`#D73A49` vs `#CF222E` for the same token).
Decision recorded for Phase 1: adopting `github-light`/`github-dark`
changes keyword colour vs today's `github-light-default`/
`github-dark-default`; this is a visible (small) restyle, not a no-op.
No screenshot taken; hex values above are the evidence.

## 7. Baselines (before wiring) — PASS

All baselines measured with deps installed but **unused** (no app wiring;
`markdown-text.tsx` untouched). The spike adds test-only code, so the app
bundle delta of the spike itself is zero by construction; Phase 1 must
re-measure post-wiring against these numbers (plan gate: entry gzip
growth ≤ 10%, heavy engines in separate async chunks).

Production build (`bun run build:web`, exit 0):

- Entry chunk `index-*.js`: **2,758,607 bytes raw, 763,629 bytes gzip
  (745.7 KiB; vite reports 763.60 kB)**.
- CSS: **452,029 bytes**. JS chunks: **370**. Total assets: **444**.

Profile build (`bun run build:web:profile`, unminified + sourcemaps):

- Entry chunk `index-AVrzQ2QD.js`: **6,358,701 bytes raw, 1,438,118 bytes
  gzip (1404.4 KiB)**. CSS: **527,291 bytes**.

CPU profile (`bun run scripts/profile-web.ts`, serves `web/dist-profile`
via `WEB_DIST_DIR`; Playwright chromium-1255 present):

- Run 1: 20 passed, 1 failed (`is highlighting repeated per delta…`,
  timing-sensitive), exit 1. Run 2 (full log capture): **21 passed
  (42.9s), exit 0**. The single failure is recorded as flaky/pre-existing
  (no app code changed between runs); Phase 6 should re-baseline.
- Key `[cpu]` numbers (run 2): idle script 2ms/3s window; scroll (12
  turns) script ~9ms; code-heavy stream script 1859–1907ms; prose-only vs
  code-heavy script ratios 2.10x / 0.96x / 0.95x (noisy, no stable
  code-penalty signal); 2×-length script growth 0.58x / 1.27x / 1.26×
  (linear-ish, not quadratic).

## 8. Link / security matrix — UNVERIFIABLE (in-webview rows); capability facts PASS

What was verified headlessly (source facts):

- `src-tauri/capabilities/default.json` grants **`opener:default`** and
  **`opener:allow-open-path`**; **no shell permission** exists (grep for
  `shell` finds none). `openUrl` is exported by the installed
  `@tauri-apps/plugin-opener` (`dist-js/index.d.ts`:
  `openUrl(url, openWith?): Promise<void>`).
- `src-tauri/tauri.conf.json`: `beforeDevCommand: "bun run dev:shell"`,
  `devUrl: "http://localhost:3000"`. Tauri CLI 2.12.3 is available
  (`bunx tauri --version`).

What could **not** be verified here:

- **In-webview rows** (https/mailto via `openUrl` in the Tauri webview,
  middle-click, popup-blocked handling): **UNVERIFIABLE** — no GUI
  webview launch/click automation was performed in this environment.
  `bunx tauri dev` was not launched (it would open an interactive window
  and require GUI driving to click links).
- **Browser `window.open` fallback rows**: **UNVERIFIABLE** — the custom
  `a` component (D6) does not exist yet (Phase 1), so there is no
  implementation to test. The harness itself works (Playwright ran the
  CPU-profile suite above), so Phase 1/7 can verify these rows in-browser.

Capability posture for Phase 1 stands as planned: `opener:default` already
grants `openUrl`; no `shell.open` needed or permitted.

---

## Go / no-go summary

| Gate | Verdict |
|---|---|
| Single `@assistant-ui/react-markdown` (0.14.27) after pin removal | **PASS** |
| Build green with pinned deps (no engines warnings) | **PASS** |
| `@source` utilities land in output CSS | **PASS** |
| Highlighted spans + copy fidelity + diff routing under final wiring | **PASS** (BLOCKER cleared) |
| Mermaid renders natively under adapter | **FAIL** — renders as code; Phase 4 custom renderer required (expected finding, not a spike failure) |
| Shiki theme decision recorded | **PASS** — `github-light` ≠ `github-light-default` (`#D73A49` vs `#CF222E`) |
| Baselines recorded (bundle + CPU) | **PASS** |
| Link/security matrix | **UNVERIFIABLE** in-webview + browser-fallback rows (capability facts PASS) |

Recommendation: **GO for Phase 1**, with two carried obligations:
(1) Phase 4 custom mermaid renderer is mandatory (native rendering does
not occur under the adapter); (2) link/security rows must be verified in
Phase 1/7 with a real webview/browser run — they remain unproven.
