# Plan: Full Streamdown Adoption (Shiki + KaTeX + Native Mermaid)

Status: IMPLEMENTED (Phases 0-7) on branch `streamdown-migration` in an
isolated worktree; audited per phase; pending the user's manual acceptance
(`docs/phase-7-manual-checklist.md`). Date: 2026-12-11 (plan),
2026-12-12 (implementation). Original branch context: `ui-foundation-upgrade`.

## Goal

Replace `@assistant-ui/react-markdown` with `@assistant-ui/react-streamdown` +
`streamdown`, with every plugin and feature wired: Shiki code highlighting,
KaTeX math, native Mermaid diagrams, CJK optimization, streaming caret,
controls, link routing, remend incomplete-markdown repair, URL security
hardening, animated word reveal, and auto text-direction. One surface owns
assistant text rendering: `web/src/components/assistant-ui/elements/markdown-text.tsx`
(both Direct and Code chat render through it via `ChatWindow.tsx`).

## Locked decisions

- Packages (exact pins): `@assistant-ui/react-streamdown` 0.3.24,
  `streamdown` 2.8.2, `@streamdown/code` 2.0.1, `@streamdown/math` 1.1.0,
  `@streamdown/cjk` 1.0.6, `@streamdown/mermaid` 1.0.5, `katex` 0.19.1.
  All heavy engines **lazily loaded** (Codeg pattern, below).
  `@streamdown/mermaid` is used only as a lazily imported engine singleton
  (`getMermaid().render`, Codeg-proven) inside the custom renderer — never
  as a `plugins.mermaid` entry, because the wrapper adapter bypasses
  core's mermaid rendering (see Verified facts). Direct `mermaid`
  dependency rejected for V1: strongest reason is avoiding a second
  mermaid engine (direct 12.x alongside the plugin's 11.x); the singleton
  also pins safe defaults (`securityLevel: "strict"`,
  `suppressErrorRendering: true`, `startOnLoad: false`). This rationale is
  contingent on keeping `@streamdown/mermaid`; if the plugin is ever
  dropped, direct `mermaid` becomes the preferred engine source. Revisit
  at v13 migration.
- **Highlighting path (audit BLOCKER, verified in core source):** core
  invokes `plugins.code.highlight()` inside its own
  `HighlightedCodeBlockBody`, which the wrapper's code adapter bypasses
  entirely when custom `CodeHeader`/`componentsByLanguage`/`pre`+`code`
  are present. Plugin highlighting therefore never runs under our wiring
  unless we supply a `SyntaxHighlighter`. Design: custom
  `SyntaxHighlighter` that calls the lazily loaded code plugin's
  `highlight()` and renders returned tokens (plain-text fallback while
  loading / on failure). Phase 0 must prove highlighted spans under final
  wiring in a real browser before proceeding.
- **Native Mermaid now** (stable engine via lazy custom renderer);
  **Mermaid v13 tracked** as follow-up once stable (see §v13).
- Math: `singleDollarTextMath: false` + mdast-level rewrite plugin that
  **constructs `inlineMath`/`math` nodes directly** (Phase 3). No text
  preprocess, no ZWSP pad: remark-math is a parse-time extension, so a
  transformer that only rewrites text values can never produce math
  nodes (audit round 3, verified in `mdast-util-math` source).
- `beautiful-mermaid` removed entirely.
- D4 (controls): custom `CodeHeader` retained. Core code controls,
  `codeBlockMaxHeight`, and `lineNumbers` are inert under adapter wiring
  (they live in the bypassed core `CodeComponent`) — not presented as
  controls. Table/mermaid controls are the custom renderers' own;
  evaluated in Phase 0.
- D5 (streaming feel): native `animated` + `caret="block"`; drop `smooth`
  typewriter and `dot.css` pulse.
- D6 (link routing + security): **custom `a` owns routing** (audit A1:
  with a custom `a`, core's `LinkComponent` — the only reader of
  `linkSafety` — is replaced and the wrapper skips its in-page handling,
  so the `linkSafety` prop would be dead; we therefore do not use it).
  Click contract (module-scope `a` in `defaultComponents`; renders no
  `target`/`rel` attributes):
  - `#` hrefs: plain anchor, **no** `preventDefault` (container-level
    fragment handler bails on `defaultPrevented`).
  - `https:`/`mailto:`: `preventDefault()`, open synchronously via
    `@tauri-apps/plugin-opener` `openUrl` in the handler's own stack
    (capability `opener:default` already grants it; **no `shell.open`** —
    no shell permission exists, and Tauri IPC needs no user gesture;
    browser fallback `window.open` must stay synchronous, and a `null`
    return (popup blocked) is caught and surfaced, never unhandled).
    Middle-click (`auxclick`, button 1) gets the same treatment.
    `openUrl` rejection is caught and surfaced (toast + logger).
  - `http:`, `blob:`, `irc:`/`ircs:`, `xmpp:`, `vscode:`, `file:`,
    `javascript:`, `data:`, and **relative URLs** (no protocol — harden
    allows them as path-relative, and in a Tauri webview they would
    navigate away from the app): `preventDefault()`, no navigation.
    Local-file opening stays outside markdown hrefs (existing
    file-reference UI), because rehype-harden always blocks `file:`.
  Security posture stated honestly (audit A2): wrapper defaults are
  allow-all; `allowedProtocols` in rehype-harden is **additive** over
  always-allowed `http/https/mailto/irc/ircs/xmpp/blob`, so the
  https-only enforcement above lives in the custom `a`, not harden.
  Spec: `allowedProtocols: ["https", "mailto"]`, `allowDataImages: false`,
  `allowedLinkPrefixes: ["*"]`, `allowedImagePrefixes: ["*"]`. Remote
  **and localhost** image URLs remain wildcard-allowed (a model can
  beacon or GET local API paths) — recorded posture, accepted for a
  local-first app; revisit if threat model changes. Revisit data-images
  only with evidence models emit inline base64 images.

## Verified facts (registry/source, 2026-12-11)

- `@assistant-ui/react-streamdown` 0.3.24 depends on
  `@assistant-ui/react-markdown ^0.14.27` at runtime (code-fence adapter +
  preprocess utils). Removing our direct 0.14.24 pin leaves one transitive
  0.14.27; keeping both installs duplicate package copies (runtime
  duplication only until Phase 1 rewires imports; after Phase 1 the
  0.14.24 copy has only type-only importers). This is a train-freeze
  exception requiring a recorded decision, and it supersedes the
  2026-09-10 ADR bullet in `docs/decisions.md` that rejected Streamdown.
- `@streamdown/code` v2: Shiki 4 JS regex engine (`forgiving: true`), lazy
  per-language highlighters, cost-bounded LRU cache, incremental prefix
  tokenization, incomplete blocks never cached, unknown language → `text`.
  Engines field Node ≥20 (build check in Phase 0; runtime is the webview).
  v1 (Shiki 3) has a collision-prone cache key and unbounded cache — inferior.
- Shiki JS engine vs Oniguruma WASM: 237/238 languages match (only `ahk2`
  unsupported — upstream compatibility report, not reproduced locally).
  JS engine is Shiki's recommended choice for browser/bundle-sensitive use.
- `@streamdown/mermaid` 1.0.5 statically imports `mermaid` ^11.17.2
  (defaults: theme `default`, fontFamily `monospace`, `securityLevel:
  "strict"`, `suppressErrorRendering: true`). Static import puts the engine
  in the startup chunk unless lazily loaded — hence the loader below.
- The primitive sets `data-status` on its container div (spike-verified).
  D5 removes the `dot.css` pulse in favor of the caret; `containerClassName="aui-md"`
  is retained for selectors/tests.
- Spike-verified together: custom `CodeHeader` (receives full fence text)
  + `componentsByLanguage.diff` (diff highlighter called exactly once —
  via the adapter path; `codeBlockRawLanguages` is inert under adapter
  wiring and is not used) + KaTeX inline/block with currency preserved.
  **Not verified:** Shiki highlighting under adapter
  wiring — spike showed no highlighted spans, and core-source inspection
  (2026-12-11, independent audit + re-check) confirms why: core calls
  `plugin.highlight()` only inside its own `HighlightedCodeBlockBody`,
  which the adapter bypasses. Hence the custom `SyntaxHighlighter`
  design above and the Phase 0 highlighting-proof gate. Mermaid-under-
  adapter likewise rendered as code in spike — real-browser check in
  Phase 0.

## Reference implementations studied

- **Codeg** (`spacering-net/codeg`): core `streamdown` direct; trigger-based
  lazy engine loader (`streamdown-plugins.ts`) with boolean-keyed stable
  plugins object + idle/interaction warmup for the code engine only; custom
  Shiki plugin with caps (512 KB/5000 lines); math `singleDollarTextMath:
  false` (production revert of enabling it) + fence-pad stripping; native
  Mermaid engine behind a custom block (width-based zoom, near-viewport
  gating, stale-SVG retention, theme via context — Codeg reports core's
  inner mermaid memo drops theme-shaped props; the root comparator does
  include `mermaid` by value, so attribute precisely: our renderer
  subscribes theme directly regardless); custom link safety
  (synchronous verdict — WKWebView popup-blocker lesson); `mode` flip to
  static on settle with remend only while live; `remend.linkMode:
  "text-only"`; `dir="auto"`; `tableMaxHeight={0}`.
- **OpenChamber** (`Rajendertyagi/Openchamber`): core `streamdown` 2.7.1 +
  Bun patch (parse-tree cache, `renderMarkdownTree`); custom Pierre code
  plugin with line caps (1200 settled/300 incomplete); beautiful-mermaid
  custom renderer (lazy, CSS-var theming, ASCII fallback); strict custom
  rehype sanitize policy; `controls={false}`, heights `0`, link safety off.
- **Rejected for TBAi:** OpenChamber's dist patch and Codeg's core-direct
  usage (assistant-ui owns the runtime here by architecture rule; the
  wrapper already provides body/block memoization); Pierre highlighting
  (second ecosystem, WASM asset in packaged app); PlantUML/Graphviz/
  json-render (out of scope, minimum-code rule).

## Streaming optimization (designed in)

1. **Block memoization** (core): settled blocks never re-parse; only the
   tail re-renders per delta (up to the last two blocks may re-lex —
   `countStableBlocks` stops at `length - 3`). Wrapper adds memoized body
   bail-out, stable-props, content-keyed security pipeline. Our remark
   rewrite must be **eventually stable** (identical output for unchanged
   prefix once settled; remend escapes may still touch earlier prose) or
   it defeats this. All inline callbacks/components (`a`, remark plugin)
   hoisted to module scope — a fresh `a` identity per render defeats
   `Block`'s comparator and re-renders every block per token (audit A9).
2. **`defer`** (`useDeferredValue`): urgent pass bails via memo; repair runs
   only in the deferred pass. Keep on.
3. **Lazy engines off the hot path**: trigger detection loads
   Shiki/KaTeX/Mermaid only when syntax appears; code engine module
   warmed on first interaction/idle (grammar/highlighter creation still
   happens on first fence — warmup loads the module, not the grammar).
   `@streamdown/code` v2 tokenizes incrementally and never caches
   incomplete prefixes.
4. **Remend tail-bounding**: wrapper repairs the tail while streaming;
   settled parts skip repair (wrapper never flips `mode` to static —
   no settle-flip mechanism exists; settled correctness relies on
   repair-disable + text-change repaint, verified by test). Regression
   test for stray-closer artifacts on finished replies (Codeg-documented
   bug class).
5. **`animated`** (D5): per-word spans only while `isAnimating`, zero DOM
   overhead once settled, skips `pre`/`svg`/`math`, respects
   `prefers-reduced-motion`. Replaces `smooth` typewriter (which keeps the
   part "running" until drain) and the `dot.css` pulse.
6. **Measurement**: `renderer-cpu-profile` e2e baseline in Phase 0,
   re-run after; block-stability DOM test (settled blocks don't remount
   as tokens arrive).

## Phases

### Phase 0 — Spike / go-no-go (own worktree)

Current state note (verified 2026-12-11): the exact pins above are
already present in `web/package.json`/`bun.lock` at HEAD (absorbed by
commit `b689fbd` with **no recorded decision** — a pre-existing
train-freeze violation this plan discloses rather than inherits
silently; Phase 0 records the decision retroactively). The lock
currently contains **two** `@assistant-ui/react-markdown` copies
(0.14.24 top-level + 0.14.27 nested under `react-streamdown`); plain
`react-markdown` is a single 10.1.0 copy. Root `package.json` is clean.
Phase 0 starts from this state.

- Clean install; capture resolved-tree evidence proving a **single**
  effective `@assistant-ui/react-markdown` instance (0.14.27) after
  removing the direct pin (AGENTS dependency-integrity acceptance:
  clean install, tree inspection, single context instance). The
  resolution change is an upgrade 0.14.24 → 0.14.27. Named path tests:
  error = renderer-crash plain-text fallback; loading =
  lazy-engine-pending plain fallback; provider = Direct + Code modes
  both render through the one surface. Compatibility-review artifact =
  `docs/decisions.md` entry (tree evidence + maintainer approval)
  recorded before Phase 1; `@assistant-ui/react`/`ai-sdk` train
  otherwise untouched.
- **Highlighting proof (BLOCKER gate):** under final wiring (custom
  `CodeHeader` + `componentsByLanguage.diff` + lazy code plugin +
  custom `SyntaxHighlighter` token renderer), assert highlighted token
  spans render for a fenced TS block in a real browser, including
  dark-mode token colors (`--shiki-dark*` applied under `.dark` —
  confirm the generated CSS resolves the `dark:` utilities to
  `color`/`background-color`) and copy fidelity (header copy returns
  full fence). If proof fails,
  stop and redesign the highlighting path before any further phase.
- **Constructed-math proof:** hand-constructed `inlineMath` **and**
  display `math` nodes with the native `mdast-util-math` data shapes
  render KaTeX elements through the full pipeline (cheap DOM
  assertions; this is the round-3 BLOCKER fix and must be proven, not
  assumed).
- Bun/Vite build with `@streamdown/code` v2 (Node ≥20 engines field).
- `@source` directives vs Bun's isolated `node_modules/.bun` layout —
  confirm Streamdown utilities (blockquote border, caret, controls) land
  in output CSS. Tailwind docs confirm `@source` explicitly registers
  gitignored/`node_modules` paths (relative to the stylesheet), but
  symlink traversal through Bun's isolated store is not documented:
  if the glob misses, fallback is `@source inline()` safelisting for
  the critical classes (caret pseudo-element, control buttons) —
  decide from the Phase 0 output-CSS evidence, not by assumption.
  Also assert animated spans compute a non-`none` `animation-name`
  while streaming (`streamdown/styles.css` is unlayered — unlayered
  declarations outrank `@layer utilities` by cascade-layer priority,
  regardless of import order; the computed-style assertion is the
  proof). Safelist syntax for arbitrary utilities (`!`, brackets) is
  documented in principle (brace expansion + variants) but not shown
  exactly — verified against generated CSS in Phase 0, not assumed.
- Mermaid via the CUSTOM renderer (the plan's architecture; the plugin
  never runs under the code adapter): `componentsByLanguage.mermaid` with
  a lazily imported `@streamdown/mermaid` singleton renders an `<svg>`, and
  `graph TD;` is accepted (decides normaliser deletion). Harness
  (happy-dom or Playwright) recorded with the evidence.
- Shiki theme visual diff (`github-light` vs current
  `github-light-default`); record which theme wins in the spike notes
  (decision recorded, not left open).
- Record baselines **before wiring** (deps installed but unused):
  entry-chunk gzip size (absolute KB) + chunk list from
  `build:web:profile`, CPU-profile numbers. Post-wiring numbers are a
  Phase 1 acceptance item (see gate).
- Go/no-go gate (all required, evidence recorded): build green;
  single `@assistant-ui/react-markdown` instance in resolved tree after
  clean install; highlighted spans (incl. dark tokens + copy fidelity)
  under final adapter wiring in real browser; constructed-math KaTeX
  render proven; mermaid custom renderer renders (incl. `graph TD;`);
  link/security: capability + harden facts verified and the browser-level
  matrix proven with a minimal spike `a` (`window.open` fallback
  synchronous, `http`/`blob`/relative blocked, `#` not prevented,
  `vscode:` blocked by harden, data image blocked) — the Tauri-webview
  runtime `openUrl` row moves to Phase 1 acceptance because the GUI
  cannot be driven in this environment (plan amendment, 2026-12-12).
  Bundle budget is INFORMATIONAL at Phase 1 and FINAL at Phase 5
  (amendment 2026-12-12, after the Phase 1 audit): Phase 0 owns the
  verified BASELINE (entry gzip 763,629 B + chunk list); Phase 1 measured
  891,573 B (+16.75%) because the old stack (ChatWindow HighlightingSyntax
  -> BoundedSyntaxHighlighter -> react-shiki) is still in the entry until
  Phase 5 removes it, while Streamdown core+wrapper is now eager by
  design. The ≤10% growth + heavy-engine-async-chunk manifest check is a
  Phase 5 acceptance gate against the same baseline; if Phase 5 still
  exceeds it, the options are lazy-loading the MarkdownText surface behind
  Suspense or an explicitly approved threshold change with the recorded
  numbers. `build.modulePreload` polyfill decision remains deferred with
  its reason (minimum Tauri webview matrix unverified; Vite polyfill
  retained). Any failure of the Phase 0 items stops implementation
  phases; final acceptance items must pass before their phase closes.

### Phase 1 — Lazy loader + primitive swap

- New loader module (owner: `web/src/components/assistant-ui/elements/` —
  justified: it is chat-rendering infrastructure used only by
  `markdown-text.tsx`, the elements directory's existing subject):
  trigger detection (fence/indented → code; `$$`/`\(`/`\[`/single `$`/
  math fence → math; mermaid fence → mermaid) via cheap `includes`/regex
  scans memoized on text identity with a per-engine prefix cursor
  (cursor premise pinned to the raw revealed text, where append-only
  holds — remend edits rendered output, not this input; advance only
  when `next.startsWith(prev)`, otherwise reset; O(n) full scans only
  on first sight), dynamic import once process-wide, version-counter
  store, boolean-keyed stable plugins object, CJK eager (lightweight,
  no heavy deps — trigger cost not worth complexity), warmup hook (code
  only, first interaction/idle with `requestIdleCallback` → `setTimeout`
  fallback for WebKit). Per-engine state machine
  `idle|loading|ready|error`: one retry on next trigger, plain fallback
  retained while `loading`/`error`, fallback cleared on `ready`
  (AGENTS correctness invariants — a failed import is an error state,
  never empty success). KaTeX CSS is imported by the loader together
  with the math engine, not eagerly in `globals.css`.
- Rewrite `markdown-text.tsx` on `StreamdownTextPrimitive`:
  `containerClassName="aui-md"`, `defer`, `animated` + `caret="block"`
  (D5), `remend={{linkMode: 'text-only'}}`, full `security` spec (D6),
  `dir="auto"`, all `aui-md-*` element overrides preserved,
  `useIsStreamdownCodeBlock`, module-singleton plugin instances (never
  created inline — reference compared), `shikiTheme` as named constant.
  Inline-code styling evaluated in Phase 0 against the `inlineCode`
  virtual component (docs: overriding `code` replaces the whole
  pipeline; `inlineCode` customizes only inline spans) — use it if it
  cleanly replaces the hook-based inline/block detection for the inline
  case. Add an `img` override (`loading="lazy"`, `decoding="async"` —
  currently browser-default eager) composing the built-in default where
  unstylized.
  No `codeBlockMaxHeight`/`lineNumbers`/`controls.code` props: inert
  under adapter wiring (audit B4). No text `preprocess` (math rewrite
  is a remark plugin, Phase 3). Every element override (`a`, headings,
  `p`, table family, `li`, `strong`, `sup`, `blockquote`, `ul`/`ol`,
  `hr`, `pre`, `code`, `img`, and `inlineCode` if adopted) destructures
  the adapter/core-supplied `node`
  prop out before spreading onto DOM elements — core passes `node` to
  every component (`passNode: true`), via a shared strip helper
  (audit round 4).
- Custom `SyntaxHighlighter` (see Locked decisions): calls the lazily
  loaded code plugin's `highlight()` with callback, renders token spans
  through the adapter-provided `Pre`/`Code`, plain-text fallback while
  loading or on failure. This is the only path by which Shiki runs under
  adapter wiring — core's `HighlightedCodeBlockBody` is bypassed.
  State model (audit MAJOR): component state keyed by
  code+language+theme; call `highlight()` from an effect (never during
  render — core does the same; effect deps are code/language/theme/
  isIncomplete only, never the fresh `components` object identity),
  handle both sync return and async callback; ignore stale callbacks
  (code changed or unmounted — lineage guard); the plugin swallows
  errors and never calls back on failure, so race the callback against
  a named timeout constant (`HIGHLIGHT_TIMEOUT_MS`, value tuned in
  Phase 0) → plain fallback; a late callback after timeout is accepted
  as an upgrade (lineage guard still applies); clear the timeout on
  unmount. Plain fallback rendered through the same `Pre`/`Code`
  components. `SyntaxHighlighterProps` carries no streaming flag
  (verified in `code-fence.d.ts`); `isIncomplete` comes from
  streamdown's exported `useIsCodeFenceIncomplete()` (authoritative, per
  AGENTS correctness invariants — not inferred from part status) and is
  passed to `highlight()` while the fence is incomplete. Token
  rendering: lines → spans rendering token `htmlStyle` (dual-theme
  `--shiki-dark*` vars included — rendering only `color` loses dark
  mode, audit A6; convert kebab-case style keys to camelCase), line
  separators between token rows, adjacent same-style tokens merged,
  `.aui-code-block` wrapper + `.aui-code-truncated` marker preserved
  (existing e2e asserts both), dark mode via Tailwind v4 trailing-`!`
  important utilities on token spans
  (`dark:text-[var(--shiki-dark)]! dark:bg-[var(--shiki-dark-bg)]!` —
  beats inline light `color`, Codeg `TokenSpan` pattern), preserving
  `aui-*` classes via adapter `Pre`/`Code`. Single plugin singleton via
  `createCodePlugin({themes: SHIKI_THEME})`; the same constant is passed
  as `shikiTheme` (no dual config). **Fence budget lives here:**
  `boundCodeFence(code)` before `highlight()` — `CodeHeader` still
  receives the full fence from the adapter, so copy returns full code
  and `tools.ts` copy text is unchanged (audit A7).
- `globals.css`: `@source` lines for `streamdown` + plugins,
  `li` text-start. `streamdown/styles.css` (animated keyframes +
  `[data-sd-animate]` rule + reduced-motion fallback, verified in
  installed package) is imported from `markdown-text.tsx` alongside
  the primitive — small and always needed when `animated` is on
  (audit B3). (KaTeX CSS loads with the math engine via the loader,
  not here.) `katex` 0.19.1 added as a direct `web` dependency
  (CSS import must not rely on the transitive copy — AGENTS rule 6,
  audit A4).
- `ChatWindow.tsx`: components-prop typing updated; the `a` override
  moves to module scope in `markdown-text.tsx` `defaultComponents`
  (link routing per D6) with explicit `ComponentProps<"a"> & ExtraProps`
  typing (the `StreamdownTextComponents` index signature would type
  `className` as `unknown`; explicit typing keeps `target`/`rel`
  stripping type-safe) — no inline `a` identities reach the primitive
  (audit A9). `HighlightingSyntax` deleted in Phase 2 (diff ownership
  moves to `componentsByLanguage.diff`).
- Types (assistant-ui API study): `MarkdownTextProps.components` retyped
  from `Parameters<typeof memoizeMarkdownComponents>[0]` (react-markdown)
  to `StreamdownTextComponents` (exported by `@assistant-ui/react-streamdown`);
  `memoizeMarkdownComponents` import removed — the wrapper stabilizes
  adapted components internally (`useAdaptedComponents`/`useStableProps`),
  our `useShallowStable` retained for caller-supplied components.
  `TextMessagePartProps` (`MessagePartState & TextMessagePart`) and
  `GroupedParts` wiring in `ChatWindow` are unchanged.

### Phase 2 — Code fences

- No text preprocess. Fence bounding lives in the custom
  `SyntaxHighlighter` (Phase 1): `boundCodeFence` (2000 lines / 256 KB
  from `toolsConfig.limits` unchanged) applied before `highlight()`;
  truncation marker + `.aui-code-block` wrapper rendered by the
  highlighter (ownership stated here, audit Q8). Token rows carry class
  `line` inside `.aui-code-block` (replacement selector for the e2e's
  `.aui-shiki-base .line`).
- Custom `CodeHeader` retained unchanged; copy returns the full fence
  (adapter passes full text) — `tools.ts` copy text and the
  `code-fence-budget` e2e full-copy assertion remain valid unchanged
  (audit A7).
- `diff` fences: `componentsByLanguage.diff` → existing `CodeDiff`
  stack (empty-state copy preserved). No `codeBlockRawLanguages` —
  inert under adapter wiring (audit B1). `HighlightingSyntax` in
  `ChatWindow.tsx` deleted; `diff` ownership moves here.
- `code-budget.tsx` rewired (pure bound kept, component retired);
  `tests/dom/components/code-budget.test.tsx` rewritten in this phase
  (it imports `BoundedSyntaxHighlighter` and asserts source strings).

### Phase 3 — Math

- `createMathPlugin({singleDollarTextMath: false})` via loader (module
  singleton; explicit factory documents intent — the prebuilt export
  already defaults `false`, audit B10). The plugin still provides
  `$$…$$` parsing (remark-math) and KaTeX rehype rendering.
- Rewrite as a **remark transformer that constructs math nodes**
  (audit round 3 BLOCKER fix): remark-math is a parse-time micromark
  extension — a transformer that only rewrites text values can never
  produce math nodes. The plugin therefore visits `text` nodes
  (excluding `code`/`inlineCode`/`html` parents — mdast types make
  masking exact) and splits them, emitting:
  - `\[...\]` → `{type: "math", value, meta: null}` (display)
  - `\(...\)` → `{type: "inlineMath", value}` (inline)
  - tight `$…$` → `{type: "inlineMath", value}` where tight means:
    opener not preceded by word char/`$`/`\` and not followed by `$`;
    closer not preceded by `$` and not followed by word
    char/`$`/`{`/`(`/`@`; inner non-empty, contains no `$`, no
    leading/trailing whitespace, no newline, containing TeX signal
    (letters with `^_=+<>-`, or letter+`(`, or plain letters).
  Escaped dollars: `\$` parses to plain text `$` in mdast, so the
  escape is invisible in node values — the plugin inspects
  `file.value` via `node.position` offsets and treats a `$` whose
  source char is preceded by an unescaped backslash as non-delimiter.
  Index mapping walks source and value in lockstep (value indices do
  not map 1:1 to source offsets after escapes/entities): a source
  `\` + escapable punctuation consumes two source chars for one value
  char; an entity `&...;` consumes N source chars for one value char;
  all other chars map 1:1. A `$` is escaped iff preceded by an odd run
  of backslashes in source (backslash parity). Multi-character
  entities (e.g. `&NotEqualTilde;`) would desynchronize the walk: if
  any entity in the node decodes to other than one character, skip
  the rewrite for that node entirely (conservative fallback). The
  walk is all-or-nothing per node: any walk that fails to consume
  the node's source slice exactly (length mismatch after the walk)
  also skips the node.
  Entity-encoded dollars `&#36;` are a recorded limitation, not
  handled. The `\$x$` test guards the mapping. Node shape mirrors `mdast-util-math` from-markdown output
  exactly (copy from installed source at implementation time): display
  `math` carries `hName: "pre"` with `hProperties` on the **inner code
  element** (`language-math math-display` classes) and `hChildren`
  text; `inlineMath` carries `hName: "code"` with `hProperties` +
  `hChildren`; values trimmed of leading/trailing line endings. So
  `mdast-util-to-hast` + the math rehype plugin consume constructed
  nodes identically to natively parsed math. Phrasing context:
  `\[...\]` inside a paragraph (phrasing parent) emits `inlineMath`
  instead of block `math` (a block node inside `p` would yield
  `p > pre`); display form only under flow parents. No ZWSP pad
  anywhere (pad was a micromark flow-fence workaround; constructed
  nodes bypass source parsing). Idempotent by construction: existing
  math is already `math`/`inlineMath` nodes, not text.
  **Composition (audit round 4 MAJOR):** passing `remarkPlugins` to
  Streamdown *replaces* its defaults — compose explicitly:
  `remarkPlugins={[...Object.values(defaultRemarkPlugins), rewritePlugin]}`
  (`defaultRemarkPlugins` is exported by `streamdown`), preserving GFM
  and codeMeta. The rewrite plugin is module-scope (stable identity).
- KaTeX fonts verified in packaged build.
- Regression tests (render-level, audit MAJOR 2 — string assertions
  alone cannot detect a dead mechanism): `$9.99`, `$HOME`, `$1`,
  `$5 and $7`, `$ x $`, `\$`, `\$x$`, `$$x$` stay literal (no KaTeX
  element); tight `$x^2$` renders a KaTeX element; `$x$` inside
  fence/code span untouched; line-start `$x$` renders inline;
  `\(...\)` → inlineMath node, `\[...\]` → math node (assert node
  types + rendered output; phrasing-context `\[...\]` expects
  **inlineMath**, per the phrasing rule above); idempotence
  by running the plugin twice on one tree (second run no-op); GFM
  table renders under the final remark wiring (composition guard);
  block `$$...$$` renders via remark-math natively.

### Phase 4 — Native Mermaid

- Custom renderer via `componentsByLanguage.mermaid`: lazy
  `@streamdown/mermaid` singleton through the loader
  (`getMermaid(config).render(id, source)` — call `getMermaid` **inside
  the queued task** once per config change, it re-initializes on every
  call; unique render id from a counter, sanitized — not `useId`
  colons; renders serialized through a promise queue with config
  captured per render (a rejected render resumes the queue, never
  poisons it; `render()` is not abortable, so stale results are
  discarded by lineage guard), width-based zoom (replaces
  transform-scale in current `MermaidZoom` — Codeg documents the blur
  defect), near-viewport gating (IntersectionObserver, margin from
  named constant `MERMAID_VIEWPORT_MARGIN_PX`), skeleton via
  `useIsCodeFenceIncomplete()`, stale SVG retained on theme-switch
  failure, dark theme via subscription, error card with retry + source.
  Pinned engine defaults (mirrored from plugin): `securityLevel:
  "strict"`, `suppressErrorRendering: true`, `startOnLoad: false`, theme
  `dark`/`default` by subscription, `fontFamily` from computed
  `--font-sans`.
- Controls per D4 (download/copy/fullscreen evaluated against existing
  zoom-only UX).

### Phase 5 — Removals (dead/useless after migration)

Dependencies (direct): `@assistant-ui/react-markdown`, `remark-gfm`,
`react-shiki`, `beautiful-mermaid`. (Transitive
`@assistant-ui/react-markdown` 0.14.27 remains as upstream dependency
of `react-streamdown`.) Add: `katex` 0.19.1 direct (audit A4). No root
`package.json` changes: tests resolve through `web/node_modules`
junctions (verified); add root devDeps only if a failing test proves
need (audit Q1).

Files/symbols:

- `shiki-highlighter.tsx` + `shiki-highlighter.aui.tsx` — sequencing:
  Phase 2 first rewires `markdown-text.tsx`/`ChatWindow.tsx`/
  `code-budget.tsx` off `BoundedSyntaxHighlighter`; Phase 5 then migrates
  the `TypographyPage` preview (its remaining consumer; preview purpose
  is typography settings — migrate to plain `pre/code` with
  `.aui-md-pre` classes and code-font vars, relabel the preview heading,
  remove `sampleCode` if unused, audit B16); only then delete both files.
- `mermaid-diagram.tsx` (whole file: beautiful-mermaid path +
  `MermaidZoom` replaced by Phase 4 renderer), `mermaid-diagram.aui.tsx`,
  `mermaid-source.tsx` (+ `tests/unit/web/components/mermaid-source.test.ts`
  deleted).
- `BoundedSyntaxHighlighter` component (pure `boundCodeFence` kept).
- `dot.css` import (D5 locked: caret replaces the pulse — unconditional
  removal).
- `.aui-shiki-base` selectors in `globals.css` (re-point code-font/wrap
  rules at Streamdown markup).

Test/doc consumers to update in the same phases (audit B8/Q8):
`tests/unit/web/components/markdown-text.test.ts`,
`tests/dom/components/code-budget.test.tsx` (Phase 2),
`tests/dom/appearance/typography.test.tsx` (`.aui-shiki-base` selectors),
`tests/e2e/core/code-fence-budget.spec.ts` (full-copy assertion stays —
see Phase 2; line-row selector becomes `.aui-code-block .line`),
`tests/e2e/appearance-scaling.spec.ts`,
`tests/e2e/components/mermaid-diagram.spec.ts`,
`tests/e2e/typography-standardization.spec.ts`,
`tests/e2e/virtualizer/renderer-cpu-profile.spec.ts` (`pre.shiki`
locators), `tests/e2e/helpers/cpuProfile.ts` (react-shiki frame naming,
cosmetic), `docs/e2e-spec-inventory.md`, `docs/architecture.md`,
`docs/tool-ui-tracker.md`.

Dead-code sweep (same phase, after removals): `no-orphan-modules` green;
`rg` for `react-shiki`, `beautiful-mermaid`, `BoundedSyntaxHighlighter`,
`MermaidSyntaxHighlighter`, `shiki-highlighter`, `memoizeMarkdownComponents`
returns zero hits in `web/src` (test files updated separately per the
inventory above); verify `OmittedContent` re-export consumers in
`code-budget.tsx` still exist or remove the re-export; `ime.guard`
zoom-overlay Escape behavior preserved in new renderer or test updated
with evidence.

### Phase 6 — Streaming tuning + whole-chat streaming audit

- CPU-profile comparison vs Phase 0 baseline; tune `defer`/`animated`/
  warmup from data. Measure trigger-scan cost per delta (prefix cursor
  should make it O(delta)).
- Settled-remend artifact regression test; block-stability test extended
  to stable-prefix DOM identity (selection, `<details open>`, `scrollTop`
  preserved across append + settlement — OpenChamber perf-test pattern).
- Viewport-resize stick test (Codeg case): composer grows / window
  resizes mid-stream while following — no yank, no lost tail, no false
  escape. TBAi uses TanStack end-anchoring, so this is an audit test,
  not a port of Codeg's `use-stick-to-bottom` sticker.
- Gesture-escape audit against Codeg's cases: wheel over nested
  scrollers (code/tables consume, don't escape), sideways trackpad drift
  (no escape), touch axis decision with slop, keyboard PageUp/Home,
  scrollbar-drag escape. TBAi already tracks gestures via `stickyRef`;
  these are the missing cases to verify.
- TanStack Virtual audit (official docs, 3.14.21): `anchorTo: 'end'` +
  `followOnAppend` already match the documented chat pattern. Verify
  (a) `cancelScroll()` on gesture escape — TBAi currently relies on its
  custom `scrollToFn` guard and never calls it; in-flight corrections
  must not fight a user scroll; (b) `shouldAdjustScrollPositionOnItemSizeChange`
  default interaction with the custom `scrollToFn` guard; (c) hidden-panel
  measurement behavior — dockview uses `renderer: "always"` (panels stay
  mounted), so audit whatever zero-size/visibility mechanism it uses to
  hide panels; measurements can reset on hide; evaluate
  `useCachedMeasurements` / `takeSnapshot()` restore.
- Caret-in-fence check (OpenChamber `suppressMarkdownCaret` lesson):
  caret must not land inside an incomplete fence/table at the tail.
  Core already suppresses caret there (`shouldHideCaret`) — verify,
  don't reimplement.
- Reasoning streaming check: `reasoning.aui.tsx` renders `MarkdownText`
  (the measured surface); `ChatWindow` group-reasoning renders plain
  `ReasoningText` and is unaffected. Verify block-streaming parse, not
  full reparse per delta (Codeg measured ~2.9× slowdown).
- Known upstream limitation, documented not patched: core parse cache
  is a single module-global `lastParse`; concurrent streaming surfaces
  (reasoning + text, two chats) thrash prefix reuse into full re-lex
  per tick. Measure in CPU profile; no upstream patch per plan.
- Settle repaint: measure one-time cost when `animatePlugin` presence
  flips at settlement (Block comparator).
- Cold-grammar latency: measure first-fence highlight time; preload
  common grammars (ts/tsx/js/json/bash) on idle only if profile shows
  cost (warmup loads module, not grammars).
- Core-parity checks lost under adapter wiring (decide explicitly):
  streaming code-block auto-scroll (core pins to bottom while
  `isAnimating`, unpins on user scroll-up — our custom highlighter
  bypasses core `CodeBlock`; parity depends first on the
  max-height/scroll-UX decision, since core auto-scroll only exists
  with its 400px cap); copy-button disabled while streaming (core
  behavior vs our always-enabled `CodeHeader` copying partial fences —
  current TBAi behavior; this is a behavior decision + test, not a
  CPU measurement).
- `content-visibility: auto` + `contain-intrinsic-size: auto <estimate>`
  on code/mermaid blocks (Codeg pattern) — cheap intra-message rendering
  win for long replies without full block windowing; measure with CPU
  profile **and** a row-height stability assertion (skipped content
  feeds intrinsic size to TanStack `measureElement`, then re-measures
  on reveal — churn must be bounded).
- Intra-message block windowing (OpenChamber `MarkdownWindow`) is
  explicitly deferred: only if CPU profiling shows intra-message cost
  dominating over row virtualization. Not built speculatively.

### Phase 7 — Docs + verification

- `docs/decisions.md`: train-freeze exception (incl. retroactive record
  for pins already at HEAD), supersede 2026-09-10 ADR Streamdown bullet,
  v13 tracking entry.
- `bun run verify` green (typecheck, lint, format, test:locations, build,
  unit + DOM suites).
- Targeted e2e: `mermaid-diagram`, `code-fence-budget`,
  `appearance-scaling`, `renderer-cpu-profile`.
- DOM tests: stable-prefix identity (selection/details/scroll),
  viewport-resize stick, gesture-escape cases, settled-remend artifacts,
  caret-in-fence, link-handler protocol matrix (https/mailto open,
  http/blob/relative blocked, `#` plain), token-renderer `dark:` classes
  (source guard on the SyntaxHighlighter, audit round 4), loader
  error/retry path, math render-level assertions (AGENTS §6b rule 13:
  corrections become checks).
- Manual flow: streaming reply with table, task list, code fence, diff
  fence, mermaid (incl. gantt/mindmap), math, incomplete markdown —
  light/dark/custom palette, code-font + wrap settings, copy fidelity.

## Mermaid v13 (tracked follow-up, not V1)

v13 is beta (`13.0.0-beta.5`); upstream guidance: do not use in production
yet. Latest stable is 12.4.1; `@streamdown/mermaid` pins ^11.17.2.
v13 direction (DOM-free deterministic engine, `mermaid/slim` per-diagram
packages, built-in resource limits, text output, SVG-text labels) removes
most native-mermaid costs. Migration triggers: stable 13.0 release,
`@streamdown/mermaid` v13 support, `mermaid/slim` bundle measurement.
Watch items: HTML-labels default change, theme default `redux-color`,
layout default `layered`, `mermaidAPI` removal, exact-pin beta discipline.

## Appendix: Whole-chat streaming lessons (Codeg / OpenChamber study)

Studied Codeg (`message-thread.tsx`, `reasoning.tsx`, `message.tsx`,
`streamdown-plugins.ts`, warmup, link-safety, code-highlighter) and
OpenChamber (`WindowedMarkdownBlock`, `markdownWindow.ts`, performance
tests, Streamdown patch) against TBAi's `VirtualizedTranscript`
(TanStack Virtual, `anchorTo: 'end'`, `measureElement`, gesture-tracked
`stickyRef`, ResizeObserver pinning, overlay-reserve re-anchoring).

Already covered in TBAi — do not rebuild: row virtualization with
end-anchoring, measured row heights, gesture-tracked stickiness,
content-resize pinning during streaming.

Adopt (tests/audits, Phase 6): viewport-resize stick cases, intent-based
escape cases (nested scrollers, sideways drift, touch slop, keyboard,
scrollbar drag), reasoning block-streaming check, settled repair-disable
verification (wrapper never flips `mode` to static — no settle-flip
mechanism; correctness relies on repair-disable + text-change repaint),
remark-rewrite candidate gating (text-node scans only, never a parse
per delta), stable-prefix DOM identity assertions, warm-highlight
first-commit assertion, caret suppression inside incomplete
fences/tables (core already suppresses caret there — verify, don't
reimplement).

Constraints recorded: Streamdown caches processors by WeakMap plugin id
plus serialized options (not function names — audit B5 correction);
stable plugin identities still required. Our plan uses a text-node
remark rewrite (Phase 3), which must keep a stable identity. Core parse
cache is a single module-global `lastParse` — concurrent streaming
surfaces thrash prefix reuse (documented limitation, Phase 6).

Not worth porting: Codeg's viewport sticker / escape-lock components
(library-specific to `use-stick-to-bottom`); OpenChamber's parse-tree
cache patch (exists because they bypass the wrapper; ours memoizes
body/blocks already); intra-message block windowing (deferred, above).

## Package updates (separate from this migration)

Studied 2026-12-12 against the npm registry (installed/resolved vs
latest). One diff, one concern: patch bumps land as separate diffs with
their own verification, never bundled into the Streamdown migration.

Already at latest (no action): `@assistant-ui/react-streamdown` 0.3.24,
`streamdown` 2.8.2, `@streamdown/code` 2.0.1, `@streamdown/math` 1.1.0,
`@streamdown/mermaid` 1.0.5, `@streamdown/cjk` 1.0.6, `katex` 0.19.1,
`react` 19.3.1, `sonner` 2.0.8, `shiki` 4.6.1 (via code plugin),
`react-markdown` 10.1.0 (transitive), `@assistant-ui/react-markdown`
0.14.27 (transitive target = latest).

Train-frozen — updates exist, blocked without compatibility review
(AGENTS train freeze; separate review, not this plan):
`@assistant-ui/react` 0.15.32 → 0.15.40 available;
`@assistant-ui/ai-sdk` ^0.0.16 → 0.0.21 available (peer `ai ^7.0.101`
satisfied by installed ai 7.x). Peers of all new packages accept
either version, so the migration does not depend on the train update.

Patch-level updates available (separate small diffs, own verification):
`@tanstack/react-virtual` 3.14.21 → 3.14.34 (13 patches; `anchorTo`/
`followOnAppend` already present in installed version — read changelog
before bumping; natural point is before the Phase 6 virtualizer audit);
`tailwindcss` + `@tailwindcss/vite` 4.3.3 → 4.3.5;
`@tauri-apps/plugin-opener` 2.7.2 → 2.7.3 (`openUrl` API unchanged);
`@tauri-apps/api`/`cli` → 2.13.0 (check resolved versions first);
`lucide-react` 1.89.0 → 1.90.0 (icons only).

Removals are in Phase 5 (direct `@assistant-ui/react-markdown`,
`remark-gfm`, `react-shiki`, `beautiful-mermaid`); their latest versions
(0.11.3 / 1.1.3 / 4.0.1) are irrelevant since the packages leave the tree.

Recorded decisions (audit round 11): fine-grained Shiki bundles are a
fallback only — `@streamdown/code` imports the full `shiki` entry, but
Shiki's langs bundle defines every language as a dynamic `import()`, so
Vite/Rolldown splits grammars per language automatically; a custom
fine-grained plugin is built only if the Phase 0 manifest gate fails.
React Compiler is not enabled in TBAi's Vite config and enabling it is a
separate build-wide evaluation (assistant-ui interaction risk) — out of
scope for this plan. Phase 0 baseline installs use
`bun install --frozen-lockfile` so pending patch updates in the working
tree cannot drift into the migration baseline.

## Acceptance criteria

- Phase 0 gate passed with recorded numbers (bundle, CPU profile).
- `bun run verify` exit 0; targeted e2e green; no orphan modules.
- Single effective `@assistant-ui/react-markdown` instance (transitive
  0.14.27) in resolved tree after clean install.
- Manual streaming flow verified end-to-end (above).
- No implementation before maintainer approval; implementation in own
  worktree, never on another agent's dirty tree.
