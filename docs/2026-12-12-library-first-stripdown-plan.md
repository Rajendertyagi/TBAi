# Library-First Strip-Down — Corrected Plan

**Date:** 2026-12-12 · **Branch:** `ui-foundation-upgrade` · **Scope:** plan-only audit.
Read-only for code; this document is the only file written. The concurrent OpenCode
stale-status work under `web/src/features/opencode` is out of scope and was not touched.

**Installed versions verified on disk** (`web/package.json`): `streamdown` 2.8.2,
`@assistant-ui/react-streamdown` 0.3.24, `@streamdown/code` 2.0.1, `@streamdown/math`
1.1.0, `@streamdown/mermaid` 1.0.5, `@streamdown/cjk` 1.0.6, `mermaid` 11.17.2.

## 1. Quick verification (cheap checks only)

| # | Claim | Verdict | Evidence |
|---|-------|---------|----------|
| 1 | 8 custom Streamdown files total ~2,360 lines | **CONFIRMED** | Measured: 236 + 756 + 106 + 354 + 48 + 55 + 365 + 440 = **2,360** |
| 2 | Any of `CodeHeader`, `SyntaxHighlighter`, `componentsByLanguage`, or `pre`+`code` flips `shouldUseCodeAdapter` | **CONFIRMED** | `node_modules/@assistant-ui/react-streamdown/dist/adapters/code-adapter.js:93-95`. Nuance: `code` alone does **not** flip it; it is `options.Pre && options.Code` |
| 3 | Adapter bypasses Streamdown's native CodeBlock / Mermaid | **CONFIRMED in effect**; naming **WRONG** | `components-adapter.js:66-79` replaces `pre`/`code` when the adapter is active; repo comment `markdown-text.tsx:132-134`. It is the assistant-ui code adapter, not "legacy react-markdown compatibility mode" |
| 4 | `mergePlugins()` strips `renderers` | **CONFIRMED** | `react-streamdown/dist/defaults.js:8-21` forwards only `code`, `math`, `cjk`, `mermaid`. `renderers` is a real Streamdown plugin key (`streamdown/dist/index.d.ts:330`) |
| 5 | Native Mermaid includes pan/zoom, fullscreen, copy, SVG/PNG/MMD download | **CONFIRMED (controls exist)** | `streamdown/dist/chunk-Y6G4OJ2E.js` translations: `zoomIn`, `zoomOut`, "Reset zoom and pan", `viewFullscreen`, `downloadDiagramAs{Svg,Png,Mmd}`, `errorMermaid`. **Retry, transform-scale zoom, off-screen gating, stale-SVG-on-theme-failure: UNVERIFIED at this check — §5 later confirmed retry (via `errorComponent`) and IO gating; zoom mechanism and stale-SVG retention remain UNVERIFIED** |
| 6 | Native Table has copy/CSV/download/fullscreen controls | **PARTIAL** | `TableCopyDropdown` / `TableDownloadButton` / `TableDownloadDropdown` are exported; table translations exist; `StreamdownContext` defaults `controls: true`. Exact default-table wiring not traced |
| 7 | `codeBlockMaxHeight` replaces the fence budget | **WRONG** | It is a context style cap (default 400, `chunk-Y6G4OJ2E.js` `Kc`), applied in the code-block body **after** full-code tokenization (`d=useMemo(()=>Sa(e),[e])`). It caps DOM height, not tokenization work |
| 8 | Lazy engines are overkill because Tauri loads from local disk | **WRONG premise** | The avoided cost is JS parse/execute, not fetch. `mermaid@11.17.2` is **80.1 MB unpacked** in `node_modules/.bun`. Current bundle delta **UNVERIFIED** (no build run); prior repo measurement: 1.85 MB source in the startup chunk, 2.4 s script eval |
| 9 | `streamdownMathRewrite.ts` is only for `\(...\)` / `\[...\]` | **PARTIAL** | It scans source space for `\(...\)`, `\[...\]` **and tight `$...$`**, constructing `inlineMath`/`math` nodes (`streamdownMathRewrite.ts:154-156, 237-260`) |
| 10 | "70–85% is unnecessary" | **UNVERIFIED** | A judgment, not a measurement |

## 2. Ranked findings

- **BLOCKER 1 — "`codeBlockMaxHeight` replaces the fence budget" is false.**
  `codeFenceBudget.ts` bounds text *before* it reaches Shiki; the native cap only clips
  the rendered box after tokenization. Deleting the budget would let a 5,000-line fence
  tokenize in full.
- **BLOCKER 2 — Deleting lazy engines on the "local disk is fast" rationale.**
  Disk speed says nothing about parse/eval of the Mermaid graph (80.1 MB unpacked
  package). Lazy loading was a measured fix; removing it needs a new measurement, not
  an assumption.
- **MAJOR 3 — Native Mermaid parity is unproven.** Zoom implementation (transform
  scale vs something else), off-screen gating, retry, and stale-SVG-on-theme-failure
  are exactly the defects our renderer was built to handle, and none were verified.
  There is an in-progress study at `docs/2026-12-12-mermaid-failure-handling-study.md`.
- **MAJOR 4 — Dropping `pre`/`code`/`CodeHeader` breaks documented contracts.**
  `aui-md-pre` styling and the code-wrap toggle (`globals.css:665-670`,
  `[data-code-wrap="on"] .aui-md-pre, ... .aui-code-block pre`), the copy-full-fence
  contract (adapter hands `CodeHeader` the full fence while the highlighter gets the
  bounded one), and diff routing all depend on these slots.
- **MAJOR 5 — Math rewrite is mischaracterized.** It covers `\(...\)`, `\[...\]` and
  tight `$...$`; keep-or-drop is a delimiter-behavior decision, and it is independent
  of the code-adapter strip-down.
- **MINOR 6 — Adapter claim naming.** Mechanism confirmed, "legacy react-markdown
  compatibility mode" is wrong; the trigger is the assistant-ui code adapter.
- **MINOR 7 — The proposed bridge is sound in principle.** A `components.code`-only
  dispatcher does not flip the adapter (finding 2), but whether Streamdown's native
  Mermaid path still runs when only `code` is overridden is **UNVERIFIED** and needs a
  runtime test.

## 3. Corrected, phased plan

**Recommendation: FULL strip-down as the target, staged (upgraded from PARTIAL by
the follow-up report).** Both original blockers have a workable answer in the
follow-up: the fence budget can bound inside a `code`-only dispatcher *before*
native tokenization, and lazy loading is kept (simplified, not deleted). The
override strip and the code-path change can proceed; the Mermaid swap stays gated
on parity evidence for stale-SVG retention and zoom quality. See §5.

### Phase 0 — Evidence gate (no deletions)

- **Do:** measure the current web entry bundle; build once with a static Mermaid import
  to measure delta; exercise native Mermaid with (a) a theme switch after render,
  (b) a render failure then retry, (c) zoom on a large graph, (d) an off-screen diagram;
  check native code header copy against a bounded fence; confirm native table controls.
- **Keep:** everything.
- **Acceptance:** a short evidence note with numbers and observed behavior, referenced
  from this plan. No phase below that depends on it may start before it lands.

### Phase 1 — Strip HTML/table overrides (safe, highest value)

- **Delete from `markdown-text.tsx`:** `h1`–`h6`, `p`, `blockquote`, `ul`, `ol`, `hr`,
  `table`, `th`, `td`, `tr`, `li`, `strong`, `sup` overrides (the ~215-line block).
- **Keep:** `a` (MarkdownLink — link routing is a real contract), `img` (loading
  defaults), inline `code` styling path, diff routing.
- **Change:** migrate `globals.css` `aui-md-*` selectors (17 lines reference
  `aui-md`/`aui-code`/`streamdown`) to native Streamdown markup; keep the code-wrap
  selectors working.
- **Tests:** update `tests/dom/appearance/typography.test.tsx`,
  `tests/unit/web/components/markdown-text.test.ts`; keep
  `streamdown-link-handler.test.tsx`.
- **Risks:** typography/spacing regressions; `stripNode` still needed for `a`/`img`.
- **Acceptance:** DOM tests green; a visual pass over headings, lists, tables,
  blockquotes; no orphaned CSS selectors.

### Phase 2 — Code path consolidation (now the core phase)

- **Do:** introduce the `components.code`-only dispatcher: `diff` → `DiffSyntaxHighlighter`;
  oversized fences → `boundCodeFence(code)` before delegating children to
  `streamdownDefaultComponents.code`, plus a notice and a "Copy full" control (the
  dispatcher holds the untruncated text); everything else → native default code.
- **Delete:** `streamdownSyntaxHighlighter.tsx` after the acceptance tests pass.
- **Keep:** `codeFenceBudget.ts`, `streamdownDiff.tsx`. `codeBlockMaxHeight` is the
  visual cap *in addition to*, never instead of, the budget.
- **Tests:** keep `code-budget.test.tsx` and `code-fence-budget.spec.ts` (repoint at the
  dispatcher), `streamdown-streaming.test.tsx`; replace
  `streamdown-syntax-highlighter.test.tsx` with dispatcher cases; add a copy-full test
  and a mermaid-still-renders test.
- **Acceptance:** the plugin's `highlight()` receives bounded code for an oversized
  fence (assert the omitted marker + bounded input); native copy inside the block is
  documented as truncated while "Copy full" copies the whole fence; `shouldUseCodeAdapter`
  stays false; native Mermaid renders through the dispatcher.

### Phase 3 — Mermaid parity decision

- **Do:** compare native Mermaid against our renderer on the Phase 0 matrix (theme
  failure, retry, zoom quality, off-screen cost).
- **Delete** `streamdownMermaid.tsx` + `mermaidZoomMath.ts` **only if** native handling
  meets the documented failure standard; otherwise keep them and record why.
- **Tests:** `streamdown-mermaid.test.tsx`, `mermaid-zoom-math.test.ts` (both only if
  the renderer is actually removed).
- **Acceptance:** a written parity verdict per defect class, with evidence.

### Phase 4 — Loader simplification, then dead-code sweep

- **Do:** replace the 354-line state machine with the ~60-line `streamdownPlugins.ts`:
  static CJK, `import()` on first sight for code/math (+KaTeX CSS)/mermaid, per-engine
  subscriptions, tightened math trigger. Keep a stable plugins object identity (a new
  identity per token re-renders every message) and the `error → one retry` path.
- **Decide explicitly:** grammar warmup. The repo's Phase 6 note records ~235 ms cold vs
  ~65 ms warm for a first fence (`streamdownEngines.ts:107-113`); the Shiki plugin's
  5,000-entry LRU only helps after first use. Dropping warmup re-adds ~170 ms to the
  first fence unless re-measured.
  **Decision (2026-12-12, loader phase `d16b351`): warmup is dropped.** The ~170-235 ms
  cold first-fence cost is accepted, not re-measured; it is paid once per process and
  only when a fence appears before the warm path. Revisit only with a fresh measurement
  showing the cost is user-visible.
- **Tests:** `streamdown-engines.test.ts`, `streamdown-loader-recovery.test.tsx`,
  `streamdown-math.test.tsx` → one integration suite; keep the error/retry and
  stable-identity cases.
- **Then:** run `tests/unit/tooling/no-orphan-modules.test.ts`; delete only modules with
  zero inbound references. Never delete a test to make a gate green; update it with an
  evidence-backed reason in the commit message.

## 4. What NOT to do

1. **Do not delete `codeFenceBudget.ts` believing `codeBlockMaxHeight` bounds work.**
   The cap is applied after tokenization (finding 7).
2. **Do not delete lazy engine loading citing Tauri local disk.** The cost is
   parse/execute, and the Mermaid graph is huge on disk (80.1 MB unpacked).
3. **Do not delete the Mermaid renderer before the Phase 0 failure-handling matrix.**
   Native retry, zoom mechanism, off-screen gating, and theme-failure behavior are
   unverified.
4. **Do not drop `streamdownMathRewrite.ts` as "only LaTeX"** without deciding what
   happens to tight `$...$` math (finding 9).
5. **Do not remove `pre`/`code`/`CodeHeader` in one step** without migrating
   `globals.css` and proving the copy-full-fence and wrap-toggle contracts.
6. **Do not touch `web/src/features/opencode`** or other agents' uncommitted work.
7. **Do not delete the corresponding tests as part of a deletion phase**; each test is
   updated or removed only with evidence that its behavior is obsolete.

## 5. Follow-up report (checked)

Second report (2026-12-12) proposes the full strip-down with both blockers addressed.
Cheap verification against installed package source:

| Follow-up claim | Verdict | Evidence |
|---|---|---|
| Only `code` keeps `shouldUseCodeAdapter` false | **CONFIRMED** | `code-adapter.js:93-95` needs `Pre && Code`; `components-adapter.js:69-77` |
| Dispatcher delegating to native `DefaultComponents.code` reaches the native code path | **CONFIRMED structurally** | `DefaultComponents.code` exists (`streamdown/dist/index.d.ts:488-516`); `PreOverride` marks the child code `data-block` without a second `<pre>` (`PreOverride.js:41-57`); the native body tokenizes the code it receives, then applies `codeBlockMaxHeight` |
| Bound-before-native-code solves blocker 1 | **CONFIRMED in design** (runtime test still required) | Truncating `children` before `streamdownDefaultComponents.code` means Shiki only ever sees bounded text; `codeBlockMaxHeight` remains a post-tokenization cap |
| "Copy full" from a truncated fence is feasible | **CONFIRMED in principle** | The dispatcher still holds the full fence text; the native header's copy/download would only see the truncated children, so the full-copy control must live in the dispatcher |
| Native Mermaid pan/zoom, fullscreen, copy, SVG/PNG/MMD download | **CONFIRMED** | `ControlsConfig.mermaid {download, copy, fullscreen, panZoom}` (`index.d.ts:546-551`); translations in `chunk-Y6G4OJ2E.js` |
| `mermaid={{ config, errorComponent }}` with built-in retry | **CONFIRMED** | `MermaidOptions` (`index.d.ts:573-576`); `MermaidErrorComponentProps { cause, chart, error, retry }` (`:567-572`) |
| IntersectionObserver gating (300px + `requestIdleCallback`) | **CONFIRMED mechanism** | Deferral hook defaults `rootMargin: "300px"`, 300 ms debounce, 500 ms idle timeout, uses `requestIdleCallback` (`chunk-Y6G4OJ2E.js`); `index.d.ts:386` documents it for Mermaid/highlighting |
| `lastValidSvg` stale retention | **UNVERIFIED** | No `lastValidSvg`/`previousSvg` symbol in `streamdown/dist`; behavior may exist under another implementation |
| Zoom implementation / transform-scale blur | **UNVERIFIED** | Not traced |
| Native code: incremental Shiki streaming, dark mode, line numbers, copy/download, auto-scroll | **PARTIAL** | Incremental prefix + grammar-state tokenization, theme pair, `lineNumbers` default and copy/download controls verified in source; auto-scroll and CSS-counter line numbers not traced |
| Math trigger tightening (`$$`, `\(`, `\[`, closed tight `$...$`) | **SOUND, needs tests** | Current trigger fires on any `$` (`streamdownEngines.ts:214-221`); the plugin sets `singleDollarTextMath: false`, so tightening removes `$100` false loads; stream-incomplete delimiters stay literal until the engine is ready |
| Per-engine subscriptions | **SOUND** | Today every message subscribes to all engine changes (`streamdownEngines.ts:84-86, 272`); must preserve the stable plugins identity |
| Grammar warmup removal | **PARTIAL — measured regression** | Phase 6 note: ~235 ms cold vs ~65 ms warm first fence (`streamdownEngines.ts:107-113`); the plugin's 5,000-entry LRU (`@streamdown/code/dist/index.js`) only caches after first use |
| Lazy loading preserved | **CONFIRMED direction** | Per-engine `import()` keeps Mermaid out of the startup chunk; simplification must keep the error→retry path |
| Line budget 2,360 → ~690 (~325 with `$$`-only math) | **UNVERIFIED projection** | Kept-set arithmetic lands ~713 with math / ~348 without; plausible, not measurable until implemented |
| ~35-line Mermaid theme wrapper replaces 756 lines | **UNVERIFIED** | Theme probing/observers may be small, but the current renderer also owns failure handling; the sizing is a guess |

**Blocker reconciliation.** Blocker 1 is resolved *by design*: the budget moves into the
dispatcher ahead of native tokenization. Blocker 2 is not violated: the report keeps
lazy `import()` and only simplifies the state machine; the measured warmup loss is the
one regression to accept explicitly. The Mermaid swap remains the only unproven area
(stale SVG on failure, zoom quality).

**Rollout mapping.** The report's 4 commits match §3: (1) = Phase 1; (2) = Phase 2;
(3) = Phase 3; (4) = Phase 4. Order is sound: CSS/overrides first, code path second,
Mermaid third, loader last.

## 6. Deep Streamdown study

**Sources:** the full docs index (`https://streamdown.ai/llms.txt`, read 2026-12-12) and
the installed dist: `streamdown` 2.8.2, `@streamdown/{code,math,cjk,mermaid}`,
`@assistant-ui/react-streamdown` 0.3.24. Doc URLs below are page paths under
`https://streamdown.ai`. Facts marked *(unverified)* were not traced in source.

### 6.1 What Streamdown 2.8.2 + plugins offer natively

**Core props** (`streamdown/dist/index.d.ts:579-702`, `/docs/configuration`):
`children`, `mode`, `dir`, `BlockComponent`, `parseMarkdownIntoBlocksFn`,
`parseIncompleteMarkdown`, `normalizeHtmlIndentation`, `className`, `shikiTheme`,
`mermaid`, `codeBlockMaxHeight` (default 400), `controls`, `isAnimating`,
`tableMaxHeight` (default 300), `animated`, `caret`, `plugins`, `remend`,
`linkSafety`, `portal`, `allowedTags`, `fallbackComponent`, `literalTagContent`,
`disableAutolinkProtocols`, `translations`, `icons`, `prefix`, `lineNumbers`
(default true), `codeBlockRawLanguages`, `onAnimationStart/End`, `data-*`/`aria-*`.
Plus the react-markdown-compatible `Options`: `allowElement`, `allowedElements`,
`disallowedElements`, `unwrapDisallowed`, `skipHtml`, `urlTransform`,
`rehypePlugins`, `remarkPlugins`, `remarkRehypeOptions`.

**Code blocks** (`/docs/code-blocks`, `/docs/plugins/code`, `@streamdown/code` 2.0.1):
Shiki with 200+ languages lazy-loaded on demand, dual light/dark themes, token cache
plus a 5,000-entry LRU and a 4-entry streaming-prefix cache with grammar state
(`@streamdown/code/dist/index.js`), line numbers on by default (`noLineNumbers` and
`startLine=N` fence meta), `codeBlockMaxHeight`, auto-scroll while streaming
(unpins on user scroll), copy button (disabled while animating) and download button
with `onCopy`/`onError`/`{filename}` via `controls.code`, `codeBlockRawLanguages`,
and exported `CodeBlock*` parts.

**Mermaid** (`/docs/plugins/mermaid`, `/docs/configuration`, `@streamdown/mermaid`
1.0.5): fullscreen modal, SVG/PNG/MMD download, copy, `panZoom`, per-block
`errorComponent` receiving `{cause, chart, error, retry}` (`index.d.ts:567-576`),
`config` theming (theme/themeVariables/useMermaidDefaults), and a generic
IntersectionObserver + `requestIdleCallback` deferral hook (defaults
`rootMargin: "300px"`, 300 ms debounce, 500 ms idle timeout; documented for
Mermaid/highlighting at `index.d.ts:386`). Overlay `portal` target supported.
Whether native zoom uses `transform: scale()` (the blur defect) and whether a failed
re-render keeps the last good SVG are *(unverified)*.

**Math** (`/docs/plugins/math`, `@streamdown/math` 1.1.0): KaTeX with `$$` inline and
block by default, `singleDollarTextMath` opt-in, `errorColor`, `getStyles()` returning
`katex/dist/katex.min.css`, MathML output, incomplete `$$` completed by remend.
`\(...\)` and `\[...\]` are not native delimiters.

**CJK** (`/docs/plugins/cjk`, `@streamdown/cjk` 1.0.6): `remark-cjk-friendly` plus
strikethrough handling and autolink-boundary splitting, exposed as
`remarkPluginsBefore`/`remarkPluginsAfter`; `singleTilde` option.

**Tables** (`/docs/gfm`): GFM tables with copy dropdown (Markdown/CSV/TSV), download
dropdown (CSV/Markdown), fullscreen, `tableMaxHeight` (default 300) with auto-scroll,
`controls.table.csvSeparator`, and exported `TableCopyDropdown`,
`TableDownloadDropdown`, `TableDownloadButton` plus `extractTableDataFromElement`,
`tableDataToCSV/TSV/Markdown`.

**Links** (`/docs/link-safety`): `linkSafety` is enabled by default
(`{enabled, onLinkCheck, renderModal}`); a confirm modal with copy/open, `portal`
placement, and translation keys. TBAi's `a` override (`markdown-text.tsx:82-129`)
handles clicks itself, so the native modal is bypassed by design.

**HTML / security** (`/docs/security`): default rehype chain `raw → sanitize → harden`;
the wrapper's `security` prop rebuilds that chain with our prefixes/protocols/data-image
policy (`StreamdownText.js:107-121,183-185`). Also `allowedTags`, `literalTagContent`,
`fallbackComponent`, `urlTransform`, `skipHtml`, and the `streamdown/core` entry that
omits `rehype-raw`.

**Animation / caret / remend** (`/docs/animation`, `/docs/carets`, `/docs/termination`):
`animated` (`fadeIn`/`blurIn`/`slideUp`, duration, easing, `sep`, `stagger`,
`maxBacklogMs`), `caret` block/circle, `onAnimationStart/End`, reduced-motion CSS; the
full remend option table (links, images, bold, italic, inlineCode, strikethrough,
katex, setextHeadings, comparisonOperators, htmlTags, linkMode, handlers).

**Memoization** (`/docs/memoization`): `Streamdown` is `React.memo`; per-block memo;
object/array props compared by value, functions/components by reference; block parsing
cached.

**Exports/helpers** (`index.d.ts:742`): `defaultComponents`,
`defaultRemarkPlugins`, `defaultRehypePlugins`, `defaultTranslations`, `Block` +
`BlockProps`, `parseMarkdownIntoBlocks`, `useIsCodeFenceIncomplete`,
`createAnimatePlugin`, `detectTextDirection`, `normalizeHtmlIndentation`, table
helpers, `StreamdownContext`, `StreamdownTranslations`, code-block parts, table
dropdowns, plugin types.

**Wrapper mapping** (`@assistant-ui/react-streamdown` 0.3.24): `StreamdownTextPrimitive`
reads the message part, `smooth` → `useSmooth`, `defer` → `useDeferredValue`;
`animated`, `caret`, `controls`, `linkSafety`, `remend`, `mermaid` pass through when
set; `security` + `allowedTags` rebuild the rehype chain; `plugins` go through
`mergePlugins` which forwards only `code/math/cjk/mermaid` (`defaults.js:8-21`), so
**`plugins.renderers` is unreachable through the wrapper**; `a` defaults to
`InPageLink` unless overridden (`StreamdownText.js:176-179`); the code-fence adapter
engages when `SyntaxHighlighter || CodeHeader || non-empty componentsByLanguage ||
(pre && code)` (`code-adapter.js:93-95`).

### 6.2 Gap analysis, file by file

| File (lines) | What it does | Native replacement | Must stay custom | Target | Notes / durability |
|---|---|---|---|---|---|
| `markdown-text.tsx` (440) | Wires the primitive; defines `componentsByLanguage` (`:136-139`), `CodeHeader` (`:194-218`), 26 HTML/table overrides (`:226-440`), `remarkPluginsForMath` (`:146-150`) | All HTML/table overrides (`/docs/components`: defaults already style and expose `data-streamdown`); `inlineCode` virtual component for inline code; native code header/copy/download; native Mermaid; native table controls | `a` (TBAi link routing), `img` (loading defaults), diff dispatch, math remark composition, security/dir/remend/animation props | ~100-150 | Hoist all constant props to module scope and drop `useShallowStable`; `controls` richer configs are type-narrowed by the wrapper (`types.d.ts:13-22`) though passed at runtime; keep `a` before the wrapper's `InPageLink` fallback |
| `streamdownEngines.ts` (354) | Lazy engine state machine, stable plugins object, O(delta) trigger cursor, grammar preload, warmup listeners, one retry (`:51-55,84-86,157-179,206-281,345-354`) | No app-level equivalent; `@streamdown/code` lazy-loads grammars internally, and the plugin interface requires an instance | Dynamic `import()` per engine, plugin identity, error→retry, trigger scan | ~60 | Per-engine subscriptions instead of `useEngineVersion` (every message re-renders on any engine settle); tighten the math trigger (currently any `$`, `:214-221`) to `$$`/`\(`/`\[`/closed pair; dropping grammar warmup re-adds the measured ~235 ms vs ~65 ms cold-fence cost (`:107-113`); keep stable identity or memoized blocks churn |
| `streamdownSyntaxHighlighter.tsx` (236) | Custom Shiki via plugin; `boundCodeFence` before tokenizing (`:115-118`); 3 s timeout fallback (`:43,135-137`); prefix retention (`:168-187`); token merge (`:67-91`) | Native `HighlightedCodeBlockBody`: incremental prefix + grammar-state tokenization, theme pair, line numbers, max height, auto-scroll, copy/download (`/docs/code-blocks`) | The pre-tokenization bound and the truncation notice; native has no work bound (see §1 row 7) | ~20 (dispatcher) | Dispatcher: `diff → CodeDiff`; oversized → `boundCodeFence` then `<DefaultCode>` + notice + "Copy full" (full text still in `children`); native copy/download inside the block will see truncated text, so full copy must live in the dispatcher; verify Mermaid still renders through the delegated code component |
| `streamdownMermaid.tsx` (756) | Queue + lineage (`:76-89`), IO gating at 600 px (`:64,231-250`), skeleton, stale-SVG retention (`:214-217`), theme/font subscription (`:159-180`), pinned config, width-based zoom + fullscreen wheel zoom/drag pan (`:361-750`), toolbar, download/copy | Native Mermaid plugin + `mermaid={{config, errorComponent}}` + `controls.mermaid` + `portal` (`/docs/plugins/mermaid`) | TBAi theme computation (oklch→rgb normalization, `:96-120`), a small error fallback, any decision native zoom is not acceptable | ~35-50 theme/error wrappers | Native retry exists via `errorComponent`; last-good SVG retention and zoom quality *(unverified)* — keep the renderer until a parity matrix passes |
| `mermaidZoomMath.ts` (106) | Pure width-based zoom/pan math; never `transform: scale()` (`:1-10`) | Native `panZoom` control | Only if native zoom is blurry/ungated | 0 or 106 | Delete with the renderer only after verifying native zoom rendering quality |
| `streamdownMathRewrite.ts` (365) | Constructs `inlineMath`/`math` nodes from `\(...\)`, `\[...\]`, tight `$...$` (`:154-156,237-260`); idempotent; entity limitation recorded (`:23`) | `@streamdown/math` natively handles `$$` (and `$` with `singleDollarTextMath`) (`/docs/plugins/math`) | Only if `\(...\)`/`\[...\]` or tight-`$` support is a product requirement | 0 or 365 | Keep while math is lazy: it joins only when the math engine is ready (`markdown-text.tsx:146-150`), so delimiters stay literal instead of flashing broken nodes |
| `streamdownDiff.tsx` (55) | Diff fence → one `CodeDiff` per file, empty state; budget lives in `patchToCodeDiffs` | No native diff renderer; `plugins.renderers` would fit but is stripped by the wrapper | Yes | 55 | Route from the dispatcher (not `componentsByLanguage`) to keep the adapter off |
| `codeFenceBudget.ts` (48) | Pure per-fence head bound via shared `text-budget` (`:41-48`) | None — `codeBlockMaxHeight` is post-tokenization | Yes | 48 | This is the blocker-1 fix; keep it even after the highlighter is deleted |

### 6.3 Recommended target architecture

**Minimal custom surface (~325 lines with `$$`-only math, ~690 keeping math):**
`markdown-text.tsx` (~100-150 wiring) + `code` dispatcher (~20) +
`streamdownPlugins.ts` (~60) + Mermaid theme/error wrappers (~35-50) +
`streamdownDiff.tsx` (55) + `codeFenceBudget.ts` (48) + `streamdownMathRewrite.ts`
(365, optional).

**Adopt natively:** all default HTML/table components; `inlineCode` for inline code;
native code body with `codeBlockMaxHeight` as the visual cap; native Mermaid with
`controls.mermaid` (fullscreen/download/copy/panZoom), `mermaid.config`,
`mermaid.errorComponent`, and `portal`; table controls and `tableMaxHeight`;
`lineNumbers`; `remend={{linkMode:"text-only"}}`; `security` config as today;
`linkSafety` disabled explicitly (our `a` owns routing) or removed with the `a`
override decision; `useIsCodeFenceIncomplete` inside any custom renderer.

**Deletion order (matches §3/§5):**
1. HTML/table overrides + `globals.css` selector migration (lowest risk).
2. Code adapter triggers: add the `code`-only dispatcher (diff + bound-before-native +
   copy-full), then delete `streamdownSyntaxHighlighter.tsx` and the `CodeHeader`/
   `SyntaxHighlighter`/`componentsByLanguage` wiring; keep `codeFenceBudget.ts`.
3. Mermaid swap after parity: delete `streamdownMermaid.tsx` + `mermaidZoomMath.ts`,
   add theme/error wrappers.
4. Loader simplification last; then dead-code sweep.

**What NOT to do:**
- Do not delete `codeFenceBudget.ts` because of `codeBlockMaxHeight` (post-tokenization).
- Do not static-import Mermaid, and do not delete lazy `import()` (parse/execute, not disk).
- Do not pass `plugins.renderers` through the wrapper expecting it to work (stripped).
- Do not delete the Mermaid renderer before verifying stale-SVG retention and zoom quality.
- Do not remove `streamdownMathRewrite.ts` without deciding `\(...\)`/`\[...\]`/tight-`$` behavior.
- Do not remove `a` without deciding link safety/modal routing.
- Do not touch `web/src/features/opencode` or other agents' uncommitted work.

**Open risks:** native Mermaid zoom implementation and quality *(unverified)*; last-good
SVG retention on theme failure *(unverified)*; exact mermaid IO call site *(unverified;
the deferral hook is confirmed)*; native code auto-scroll and CSS-counter line numbers
*(unverified)*; copy-full contract when native controls receive truncated children;
wrapper `controls` type narrowing; first-fence latency if grammar warmup is dropped.
