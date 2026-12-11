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

Spike test: `tests/dom/components/streamdown-spike.test.tsx` (10 tests
after the fix rounds: 6 highlighting/theme + 2 math + 1 mermaid-routing +
1 link-contract incl. auxclick; full-file run **10 pass, 0 fail,
58 expect() calls, exit 0**).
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
→ **10 pass, 0 fail, 58 expect() calls, exit 0** (final fix round,
independently re-run; `biome ci --error-on-warnings` clean). Earlier
rounds recorded 6 pass / 17 expects (initial spike) and 10 pass /
52 expects (first fix round, before auxclick).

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

### Constructed-math proof (fix round) — PASS

The round-3 BLOCKER fix (hand-constructed `inlineMath`/`math` nodes with
native `mdast-util-math` shapes) is now proven at two layers:

- **Isolated pipeline:** hand-built mdast (shapes copied from the installed
  `mdast-util-math@3.0.0` `lib/index.js`: inline `hName:"code"` +
  `hProperties{language-math, math-inline}`; display `hName:"pre"` +
  inner `code{language-math, math-display}`, `meta:null`) through
  `unified().use(remarkRehype).use(rehypeKatex)` from
  `createMathPlugin({singleDollarTextMath:false})` → hast contains both
  `katex` and `katex-display`. (Finding: unified v11 rejects a
  `[plugin, options]` tuple as a single `.use()` argument — "empty
  preset"; the spread form `.use(fn, opts)` is required.)
- **End-to-end:** `StreamdownTextPrimitive` with
  `plugins={{math}}` + `remarkPlugins={[...defaultRemarkPlugins, rewrite]}`
  where the rewrite constructs the same native-shaped nodes → ≥3 `.katex`
  elements (constructed inline, constructed display, native `$$…$$`),
  `.katex-display` present, `$9.99` stays literal and unwrapped.

Recorded limitation (Phase 3 obligation, already designed in the plan): a
single `\(` in markdown source is an escape micromark resolves before text
nodes exist (observed text value `(x^2)`), so the spike rewrite matches
`\(...\)` only from `\\(...\\)` input. Handling single-backslash escapes
requires the plan's source-offset lockstep walk over `file.value` — the
spike proves constructed-node → KaTeX, not escape handling.

### Real-browser highlighting + dark tokens (final fix round) — PASS

`tests/e2e/streamdown-spike.spec.ts` now also proves in Chromium
(**5 passed, exit 0** via `bun run test:e2e streamdown-spike.spec.ts`):

- **TS token spans:** fenced TS block renders Shiki spans with inline
  `color` styles through the same custom `SyntaxHighlighter`.
- **Dark computed color:** token spans carry the plan's classes
  (`dark:text-[var(--shiki-dark)]! dark:bg-[var(--shiki-dark-bg)]!`) and
  the `--shiki-dark` custom property. With `.dark` on `<html>`, the
  `const` token's computed `color` equals the `--shiki-dark` value
  (hex→rgb compared in-test) and differs from its light computed color.
  Caveat recorded: the spike page has no Tailwind build, so the two
  `.dark` rules are hand-written equivalents using the plan's exact
  class names; Tailwind generation of the utilities themselves was
  proven in §3 (`@source`). Phase 1 must re-prove with real generated
  utilities.
- **Animated streaming:** with `streamdown/styles.css` imported (bun
  emits `entry.css`, served by the spec route) and a running message
  rendered with `animated`, `[data-sd-animate]` spans compute a
  non-`none` `animation-name` (`sd-fadeIn` family from `styles.css`).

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

### Custom renderer spike (fix round) — PASS in browser; happy-dom hangs

- **happy-dom (DOM spike):** the custom renderer mounts and shows its
  loading fallback (routing proven), but mermaid's `render()` never
  settles there — neither SVG nor error within 20s (no layout engine).
  Recorded as `[spike-mermaid-dom] happy-dom outcome: render hung`.
- **Real Chromium (Playwright):** `tests/e2e/streamdown-spike.spec.ts`
  bundles the same wiring standalone (`bun build --target=browser`,
  single 5.26 MB entry) and serves it via route interception:
  **3 passed, exit 0**, including `graph TD;` → visible `<svg>` with no
  error element. **`graph TD;` is accepted** by the mermaid 11 engine
  behind the singleton — the beautiful-mermaid normaliser can be deleted
  in Phase 4 (confirm against the production renderer there).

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
- **Fix-round root cause (AGENTS rule 9):** the failing test was re-run in
  isolation 3× (`bun ../node_modules/playwright/cli.js test
  renderer-cpu-profile -g "is highlighting repeated"
  --project=edge-headless`, `WEB_DIST_DIR=web/dist-profile`): **3/3
  passed** (~5s each, exit 0) with healthy counters (whole: fences=18,
  reHighlights 36–53; piecemeal: fences 40–57, reHighlights 181–196).
  Determination: **harness timing race, not a product defect.** The
  test's settle condition polls DOM `pre.shiki` count stability
  (`waitForHighlightingToSettle`, 4×250ms, best-effort) but counters come
  from an async `MutationObserver`; count-stability does not guarantee
  observer delivery, and the `>0` sanity assertions
  (`fences`/`mutations`/`sampleCount`) are load-sensitive. Run 1 executed
  under full-suite + shared-machine load (the heavy-slot queue was
  saturated during the fix round as well). The exact failing assertion
  was not captured (run-1 log kept only the tail) — recorded honestly.
  Phase 6 fix: await observer quiescence (counter stability across
  frames), not DOM-count stability alone. Reported as a finding; the
  test itself was not edited in this spike.
- Key `[cpu]` numbers (run 2): idle script 2ms/3s window; scroll (12
  turns) script ~9ms; code-heavy stream script 1859–1907ms; prose-only vs
  code-heavy script ratios 2.10x / 0.96x / 0.95x (noisy, no stable
  code-penalty signal); 2×-length script growth 0.58x / 1.27x / 1.26×
  (linear-ish, not quadratic).

## 8. Link / security matrix — browser rows PASS (fix round); Tauri row deferred to Phase 1

### Browser matrix (fix round) — PASS

A minimal D6 spike `a` (no `target`/`rel` rendered — both stripped;
`#` → no `preventDefault`; https/mailto → `preventDefault` +
synchronous `window.open` fallback; http/relative → `preventDefault`,
no open) was proven twice:

- **happy-dom** (`streamdown-spike.test.tsx`): https/mailto opened
  (stubbed `window.open` recorded), http/relative prevented without
  opening, `#` unprevented (`dispatchEvent` returned true), no
  `target`/`rel` attributes. Findings: the adapter injects
  `target="_blank" rel="noopener noreferrer"` into props (the spike
  strips both — Phase 1 must too), and **`blob:` never reaches the
  custom `a`** — rehype-harden replaces it with a `[blocked]` span
  (observed; harden enforces that row, not the custom component).
- **Real Chromium** (`tests/e2e/streamdown-spike.spec.ts`, same bundle
  as §5): **5 passed, exit 0** (final round) — https/mailto call stubbed
  `window.open`, http/relative do not, `#` navigates the hash
  unprevented, blob anchor absent with blocked span present.
- **Middle-click (auxclick, button 1)** — same treatment, proven in both
  harnesses (final round): https opens via the shared handler, http is
  prevented without opening. The spike `a` handles `onAuxClick` and
  ignores button-1 in `onClick` (no double-open if a browser fires both).

The Tauri-webview runtime row (https/mailto via `openUrl` in the
webview) is **deferred to Phase 1 acceptance** per the plan amendment
(orchestrator-owned); it was not attempted here and remains unproven.
Capability facts below stand.

What was verified headlessly (source facts):

- `src-tauri/capabilities/default.json` grants **`opener:default`** and
  **`opener:allow-open-path`**; **no shell permission** exists (grep for
  `shell` finds none). `openUrl` is exported by the installed
  `@tauri-apps/plugin-opener` (`dist-js/index.d.ts`:
  `openUrl(url, openWith?): Promise<void>`).
- `src-tauri/tauri.conf.json`: `beforeDevCommand: "bun run dev:shell"`,
  `devUrl: "http://localhost:3000"`. Tauri CLI 2.12.3 is available
  (`bunx tauri --version`).

What remains unverified (deferred, not failed):

- **In-webview rows** (https/mailto via `openUrl` in the Tauri webview,
  middle-click, popup-blocked handling): **deferred to Phase 1
  acceptance** per the plan amendment. No GUI webview was launched in
  either round (`bunx tauri dev` would open an interactive window
  requiring GUI driving).

Capability posture for Phase 1 stands as planned: `opener:default` already
grants `openUrl`; no `shell.open` needed or permitted.

## 9. `build.modulePreload` polyfill — DEFERRED to Phase 1

Not run in Phase 0 (fix round): the plan amendment re-scopes the
`modulePreload: {polyfill: false}` minimum-webview-matrix check to
Phase 1. Recorded here so the gate table does not silently drop it.

---

## Go / no-go summary

| Gate | Verdict |
|---|---|
| Single `@assistant-ui/react-markdown` (0.14.27) after pin removal | **PASS** |
| Build green with pinned deps (no engines warnings) | **PASS** |
| `@source` utilities land in output CSS | **PASS** |
| Highlighted spans + copy fidelity + diff routing under final wiring | **PASS** (BLOCKER cleared; dark tokens + animated spans proven in Chromium, final round) |
| Constructed-math KaTeX (inline + display, isolated + end-to-end) | **PASS** (fix round; single-backslash escape walk is Phase 3) |
| Mermaid renders natively under adapter | **FAIL** — renders as code; Phase 4 custom renderer required (expected finding, not a spike failure) |
| Custom mermaid renderer spike (`graph TD;` → SVG) | **PASS** in Chromium (Playwright suite now 5/5 after the highlighting/auxclick additions; mermaid case included); happy-dom hangs (recorded) |
| Shiki theme decision recorded | **PASS** — `github-light` ≠ `github-light-default` (`#D73A49` vs `#CF222E`) |
| Baselines recorded (bundle + CPU) | **PASS** (run-1 flake root-caused: harness timing race, isolation 3/3) |
| Link/security matrix | Browser rows **PASS** incl. auxclick (DOM + Playwright); Tauri-webview row **deferred to Phase 1** per plan amendment |
| `modulePreload` polyfill check | **DEFERRED to Phase 1** per plan amendment |

Recommendation: **GO for Phase 1**, with carried obligations:
(1) Phase 4 custom mermaid renderer is mandatory (native rendering does
not occur under the adapter; spike proves the singleton path and
`graph TD;` acceptance); (2) Tauri-webview link row + `modulePreload`
matrix are Phase 1 acceptance items per the plan amendment;
(3) Phase 3 must implement the source-offset escape walk for
single-backslash math delimiters; (4) Phase 6 should fix the CPU-profile
harness settle race (observer quiescence, not DOM-count stability).

---

## Phase 1 acceptance (2026-12-12)

Implemented: lazy loader (`streamdownEngines.ts`: trigger cursor,
version store, boolean-keyed stable plugins, CJK eager, code warmup,
one-retry state machine, KaTeX CSS with math engine), primitive swap
(`markdown-text.tsx` on `StreamdownTextPrimitive`: `aui-md` container,
`defer`, `animated` + `caret="block"`, remend text-only, D6 security
spec, `dir="auto"`, all `aui-md-*` overrides with `node` stripped,
module-scope D6 `a` via `platform.openExternalUrl`), custom
`SyntaxHighlighter` (bounded fence, timeout race, lineage guard,
merged tokens, dark utilities), minimal mermaid renderer (queued
singleton renders, error card + retry), `@source` lines + `li`
text-start in `globals.css`, ChatWindow inline `a` removed
(`HighlightingSyntax` retained until Phase 2). `katex@0.19.1` added as a
direct web dependency. Upstream `StreamdownTextComponents` intersection
defect bridged with two documented assertions (markdown-text,
ChatWindow).

Verification (real exit codes): `bun run typecheck` **exit 0** (all
projects; 9 pre-existing spike-test type errors fixed in passing);
`bun run lint` **exit 0** (1339 files); `bun run build:web` **exit 0**;
`bun run test:dom` **910 pass / 0 fail, exit 0**; targeted unit
(markdown-text guard + engines + orphan gate + code-budget)
**75 pass / 0 fail**.

Carry-over acceptance:

- **Dark utilities in real build CSS — PASS.** Built CSS contains
  `.dark\:text-\[var\(--shiki-dark\)\]!` and
  `.dark\:bg-\[var\(--shiki-dark-bg\)\]!` (generated, not hand-written).
- **Bundle budget — FAIL vs 10% threshold; gate review required.**
  Entry gzip **891,573 B (870.7 KiB)** vs baseline 763,629 B (745.7 KiB)
  = **+16.75%** (+127,944 B). Heavy engines ARE in async chunks (KaTeX
  engine in separate 255,763 B chunk + separate CSS; mermaid per-diagram
  chunks; Shiki grammars split; entry contains no `renderToString`).
  Growth is the eager Streamdown core + wrapper in the entry chunk, by
  Phase 1 design. Threshold revisited at gate review with these numbers.
- **`modulePreload` — DEFERRED with reason.** Vite default polyfill
  retained. Disabling it needs the minimum-webview matrix (WebView2 OK;
  WKWebView Safari 17+ vs older supported macOS unverified here). No
  config change made; decision recorded for Phase 1 gate review.
- **Tauri-webview `openUrl` runtime row — UNVERIFIABLE (manual).** Code
  path wired (`platform.openExternalUrl` → `openUrl` under Tauri,
  synchronous `window.open` fallback in browser); no GUI webview run
  performed. Recorded, not faked.
