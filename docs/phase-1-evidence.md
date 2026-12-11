# Phase 1 Evidence — Streamdown Migration

Date: 2026-12-12. Worktree: `D:\Temp\tbai-streamdown`, branch
`streamdown-migration`. Plan: `docs/2026-12-11-streamdown-migration-plan.md`.
Phase 0 evidence: `docs/phase-0-evidence.md` (this file supersedes the
Phase 1 acceptance section previously appended there).

## Implementation

Lazy loader (`streamdownEngines.ts`: trigger cursor, version store,
boolean-keyed stable plugins, CJK eager, code warmup, one-retry state
machine, KaTeX CSS with math engine), primitive swap (`markdown-text.tsx`
on `StreamdownTextPrimitive`: `aui-md` container, `defer`, `animated` +
`caret="block"`, remend text-only, D6 security spec, `dir="auto"`, all
`aui-md-*` overrides with `node` stripped, module-scope D6 `a` via
`platform.openExternalUrl`), custom `SyntaxHighlighter` (bounded fence,
timeout race, lineage guard, merged tokens, dark utilities), minimal
mermaid renderer (queued singleton renders, error card + retry),
`@source` lines + `li` text-start in `globals.css`, ChatWindow inline
`a` removed (`HighlightingSyntax` retained until Phase 2).
`katex@0.19.1` added as a direct web dependency. Upstream
`StreamdownTextComponents` intersection defect bridged with two
documented assertions (markdown-text, ChatWindow).

Verification (real exit codes): `bun run typecheck` **exit 0** (all
projects; 9 pre-existing spike-test type errors fixed in passing);
`bun run lint` **exit 0** (1339 files); `bun run build:web` **exit 0**;
`bun run test:dom` **910 pass / 0 fail, exit 0**; targeted unit
(markdown-text guard + engines + orphan gate + code-budget)
**75 pass / 0 fail**.

## Carry-over acceptance

- **Dark utilities in real build CSS — PASS.** Built CSS contains
  `.dark\:text-\[var\(--shiki-dark\)\]!` and
  `.dark\:bg-\[var\(--shiki-dark-bg\)\]!` (generated, not hand-written).
- **Bundle budget — informational at Phase 1 (plan amendment).** Entry
  gzip **891,573 B (870.7 KiB)** vs baseline 763,629 B (745.7 KiB)
  = **+16.75%** (+127,944 B) at initial Phase 1; **891,916 B** after the
  fix round. Heavy engines ARE in async chunks (KaTeX engine in separate
  chunk — **258,595 B** measured on the current artifact, correcting the
  stale 255,763 B figure — plus separate 29,802 B CSS; mermaid
  per-diagram chunks; Shiki grammars split; entry contains no
  `renderToString`). Growth is the eager Streamdown core + wrapper in
  the entry chunk, by Phase 1 design. Final budget gate at Phase 5.
- **`modulePreload` — DEFERRED with reason.** Vite default polyfill
  retained. Disabling it needs the minimum-webview matrix (WebView2 OK;
  WKWebView Safari 17+ vs older supported macOS unverified here). No
  config change made; decision recorded for Phase 1 gate review.
- **Tauri-webview `openUrl` runtime row — UNVERIFIABLE (manual).** Code
  path wired (`platform.openExternalUrl` → `openUrl` under Tauri,
  synchronous `window.open` fallback in browser); no GUI webview run
  performed. Recorded, not faked.

## Fix round (audit findings)

- **Mermaid streaming (MAJOR) — fixed.** Renderer early-returns the
  skeleton while `useIsCodeFenceIncomplete()` (no enqueue per delta);
  queued tasks re-check lineage (latest source) before calling the
  engine, dropping superseded work. DOM proof
  (`tests/dom/components/streamdown-mermaid.test.tsx`): incomplete →
  zero render calls; superseded B dropped (engine sees A, C only);
  error → error card; Retry re-renders to SVG.
- **`openExternalUrl` noopener false-block — fixed.** Opens without the
  `noopener` feature string (which also returns `null` on success), then
  nulls `opener`; throws only on genuine block. DOM proof in
  `streamdown-link-handler.test.tsx`.
- **`img` composition — fixed.** Override now composes Streamdown's
  built-in `defaultComponents.img` (className/alt pass through) with
  `loading="lazy"` / `decoding="async"` defaults.
- **Mermaid import rejection cache — fixed.** `loadMermaidPlugin`
  clears its cached promise on failure so the one retry can re-import.
- **Warmup listeners — fixed.** One module-level listener set shared by
  all parts (refcounted; removed on first trigger or last unmount).
- **Loader retry + production link + late-callback tests — added.**
  `streamdown-engines.test.tsx` (mocked failing imports: one retry then
  error retained; successful retry clears fallback),
  `streamdown-link-handler.test.tsx` (production `a` via `MarkdownText`:
  https/mailto open, http/relative blocked, `#` untouched, auxclick),
  highlighter late-callback case in
  `streamdown-syntax-highlighter.test.tsx` (late accepted, stale ignored).
  Targeted run: **12 pass / 0 fail** across the four files.
- **`inlineCode` evaluation — NOT adopted; hook retained.** The existing
  `useIsStreamdownCodeBlock` hook approach was already proven (Phase 0)
  and cleanly distinguishes inline vs block code through the adapter
  `Pre`/`Code` path the custom highlighter depends on. Switching to the
  `inlineCode` virtual component would split inline styling from that
  path for no measured gain; revisit only if adapter interplay forces it.
- **`HIGHLIGHT_TIMEOUT_MS` comment corrected.** 3s was chosen at Phase 1
  implementation; Phase 0 had no production highlighter to tune against.
- **Phase 2 obligation noted in `code-budget.tsx`:** move
  `boundCodeFence` to a pure module so Phase 5 deletion removes the
  `react-shiki` chain from the entry bundle.

## Phase 2 carry-over polish (2026-12-12)

- **Mermaid lineage ref:** `latestCodeRef` assignment moved from render
  into `useLayoutEffect` (a discarded concurrent render must not poison
  the guard with uncommitted source).
- **`aria-busy` corrected:** true while incomplete AND while loading
  (content arriving or engine pending); removed only when the skeleton
  branch is replaced by ready/error.
- **Trigger cursor cost note (plan-adjacent, no code change):** the
  O(delta) prefix-cursor claim is approximate — `text.startsWith(prev)`
  is O(prev) per delta, so streaming cost is O(n²) in the worst case for
  very long replies, mitigated by the 64-char overlap window keeping
  scans cheap in practice. Recorded here; plan text unchanged.
- **`modulePreload` DECISION (was DEFERRED):** keep Vite's default
  `modulePreload` polyfill. Revisit only if the minimum-webview matrix
  (WebView2 + WKWebView/Safari versions actually supported) proves
  native `modulepreload` support. No config change.
- **New tests:** warmup refcount sharing + mermaid import-rejection
  recovery (`tests/dom/components/streamdown-loader-recovery.test.tsx`).
