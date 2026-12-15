# GenUI upgrade plan - TBAi stack

Source study: OpenChamber v2.10.0, verifiable at
`https://github.com/Rajendertyagi/Openchamber` (fork of `openchamber/openchamber`),
commit `1232eeb7bb6fdd94586e4e48bf7f669e33e10e0e` (the local working copy was
`D:\Temp\openchamber`, which is not reproducible audit evidence on its own). Files studied under
`packages/ui/src/components/chat/uiBlocks/*`: `catalog.ts`, `guidance.ts`,
`taggedBlocks.ts`, `answer.ts`, `replyAnswer.ts`, `blockForm.ts`,
`useBlockDelivery.ts`, `UiBlock.tsx`, `ReplyUiBlock.tsx`, plus
`MarkdownRendererImpl.tsx` / `markdownComponents.ts`.

TBAi stack only: json-render (`@json-render/core|react|shadcn` 0.24.0), Streamdown
2.8.2 as the fence carrier, assistant-ui 0.15.32 runtime, Zod 4, Zustand,
SQLite/bun:sqlite, Hono/Bun, OpenCode client. No OpenUI Lang, no second runtime.
Baseline for the evaluation phase: `e4d5411`.

## What OpenChamber has, mapped to us

| Capability | OpenChamber mechanism | TBAi today | Parity action |
|---|---|---|---|
| Model vocabulary | OpenUI Lang catalog (22 comps, Zod, `.ref` nesting, root Stack) | json-render catalog (36 shadcn components; no TBAi-specific components yet, only the `submitResponse` action), Zod | HAVE (different language by design) |
| Guidance text | Generated from the catalog (`toSpec()` signatures), staleness test | `GENUI_INSTRUCTIONS` from catalog, skill reference with staleness test | HAVE |
| Guidance delivery | Per-session instruction entry, only when the render tool is enabled | On-demand: OpenCode skill + Direct per-conversation toggle, OFF by default | HAVE (ours is stricter on token cost) |
| Fence carrier | Tagged blocks; bare fences claimed only when the body parses | Dedicated `spec`/`ui-spec` languages via `STREAMDOWN_RENDERERS` | KEEP AS IS - bare-fence recovery dropped: the real path is `web/src/components/assistant-ui/elements/streamdownCode.tsx` and `StreamdownCode` does not receive `isIncomplete`, so a shape-only claim cannot be done safely |
| Streaming | Root Stack required, no dynamic props; last-valid props per node; monotonic growth | Lenient claim (root + root element + known received types), last-good tree, per-node merge | HAVE |
| Final validation | Full node re-validation, banned declarations, named diagnostics | `autoFixSpec({lossy:false})`, `validateSpec`, `catalog.validate`; diagnostics in Raw | HAVE |
| Salvage | Display-only blocks; never forms/expressions; disclose dropped; only for the REPLY host | Display-only, no forms/expressions; dropped/unused shown | HAVE |
| Error surface | `NotDrawn` with localized reasons + folded source; boundary resets on source change | Error card + Raw view; boundary resets on source change | HAVE |
| Answer hosts | Page host: immediate submit. Reply host: collect decisions, ONE synthetic turn with stable input id, metadata record, sessionStorage drafts | One `submitResponse` action appending an ordinary user message | KEEP SIMPLE - only cross-mode draft persistence (Phase 3) |
| Answer durability | Stable input id reused after lost response/reload; answered state read back from message metadata | Idempotency per block (LRU `submitted`) | SIMPLIFIED: no metadata read-back, no backend `inputId` dedupe (keeps Direct and OpenCode symmetric) |
| Decision/field notes | Per-decision notes, per-field notes, chosen map, folds, reopen | None | DROPPED - these belong to OpenChamber's custom OpenUI decision widgets, not `@json-render/shadcn` primitives |
| Form state | values + chosen + notes + field notes, all local to the block | json-render `StateProvider` + `$bindState` | PARTIAL - draft persistence only |
| Extensions | Guest SDK adds components at runtime | None | OUT OF SCOPE (no extension model in TBAi) |
| Per-thing settings | Settings registry (one field per knob) | Config constants only | DEFERRED (architecture item, not GenUI) |

## Phases

### Phase 1 - Real-model evaluation FIRST (on `e4d5411`)

Before adding components or more machinery, find out how the model actually uses what
exists. Run a structured real-model pass (8-10 prompts covering dashboards,
comparisons, calculators and multi-field forms), then act on the evidence:

1. Record the actual failure modes per prompt (wrong prop names, invented
   components, unusable layouts, ignored interactivity, prose duplicated by UI).
2. Tune `GENUI_CUSTOM_RULES` from the observed failures - wording only, no
   provider-specific rules.
3. Test whether trimming the 25,528-character prompt improves output quality
   (full 36-component vocabulary vs a focused subset) on the same prompts,
   scored on: component choice appropriateness, layout readability, prop
   correctness, no hallucinated types. This is user-run (it spends tokens).
   **Prompt-budget swap criterion:** specifically evaluate trimming the
   low-value overlaps - `Carousel`, `Skeleton`, `Drawer` where `Dialog`
   exists, and the redundant `Toggle`/`ToggleGroup`/`ButtonGroup` variants -
   so that adding Phase 2's Charts, `Metric`, `CodeSnippet`, `ChoiceCard` and
   `standardDirectives` leaves the TOTAL prompt smaller and more accurate
   than today's 25.5 KB.
4. Add the ACTUAL per-token re-render isolation test: a settled GenUI message
   must not re-render while another message streams, measured with render
   counters under the real runtime. (The existing `genui-render-purity.test.tsx`
   covers LRU render purity, not this - do not cite it as coverage.)
5. Add the ACTUAL virtualized-overlay E2E: a Playwright case with the real
   virtualizer (an overlay opened from a row that the virtualizer unmounts
   leaves nothing orphaned and can be reopened). (The existing
   `genui-overlay-lifecycle.test.tsx` is a DOM lifecycle simulation, not the
   virtualizer E2E - do not cite it as coverage.)
6. Reproducibility for this evaluation: record the exact model id/version,
   generation settings, the numeric scoring rubric, at least 3 runs per prompt,
   and the retained model outputs; measure actual prompt TOKENS (not only
   characters) with the real tokenizer of that model.
7. Baseline reconciliation BEFORE the evaluation: `bun run typecheck` is red on
   `tests/dom/genui/render-state-spike.test.tsx:23` (`defineRegistry()` is
   missing the required `actions` property because the catalog declares
   `submitResponse`). Fix the fixture and require `bun run verify` to pass
   before any GenUI implementation; record the other CI failures (E2E
   history/OpenCode routes, Tauri G2, OpenCode G3 and the runtime version
   2.2.6 vs 2.5.1) as separate pre-existing workstreams - no GenUI phase starts
   from a red baseline.

Acceptance: a written evaluation with per-prompt scores and the tuned rules
committed; no new components before it exists. If any component is trimmed, the
evaluation records WHICH ones and WHY (the rubric score that justified it), so
the swap is a recorded decision rather than an editorial cut.

### Phase 2 - Capability upgrades (functional, not security-first)

High-value components, each behind the lazy GenUI chunk:

- **Charts** (`Bar`, `Line`, `Area`, `Pie`): evaluate maintained React 19 /
  Vite 8 / Tailwind 4 chart libraries and pick ONE (record the choice and why in
  `docs/decisions.md`). **Two-level lazy loading:** the chart library lives in
  its OWN nested lazy sub-chunk, loaded only when a spec actually contains a
  chart component (`Bar`, `Line`, `Area`, `Pie`) - so a plain chat pays 0 kB for
  GenUI and a non-chart GenUI block pays 0 kB for charts. **This must be
  asserted, not assumed:** the Vite config does NOT currently emit a build
  manifest, so the plan must first enable `build.manifest` (profile build only)
  or derive the evidence from the emitted chunk filenames, then add a check
  proving no chart-library module appears in the outer GenUI chunk - one
  static import anywhere would hoist it there.
  **Data limits (actual values, in web/src/config/markdown.ts):** the existing
  120 KB source cap and 300-element cap do not bound chart data arrays -
  `GENUI_MAX_CHART_POINTS = 200` per series,
  validated with Zod (finite numbers only - NaN/Infinity rejected with a
  visible error; negative counts rejected for Pie, accepted elsewhere - see
  the amendment below), rendered responsively and accessibly
  (labelled axes, a text alternative), and loaded with `Suspense` plus an
  error/retry state. Add validation tests for malformed values (NaN, Infinity,
  wrong types) and oversized payloads (too many points/series).

  **Amendments (2026-12-15, full-plan audit).** (1) The series cap was dropped:
  charts are single-series by construction (the `series` prop is a display
  name), so `GENUI_MAX_CHART_SERIES` was dead config - removed in `9bfac82`,
  rationale in `config/markdown.ts`. (2) Negative values are rejected only
  for Pie (a negative slice is not a part of a whole); Bar/Line/Area accept
  them (deltas are legitimate data). (3) The chunk-separation assertion
  shipped as `scripts/check-chart-chunk.ts`, run in `verify` and CI right
  after the build (marker grep over `dist/web/assets`, no manifest needed).
- **Directives** (`@json-render/directives`, `standardDirectives`): wire it into
  BOTH `<JSONUIProvider directives={...}>` and `catalog.prompt({ directives })`,
  with its exact version pin aligned to `@json-render/core` and declared in
  **both** root and web manifests - the shared prompt module calls
  `catalog.prompt({ directives })` from the backend program, matching the
  established `src/shared` dependency pattern. This unlocks
  composable `$math`, `$format` (currency/date/percent/compact), `$count`,
  `$concat`, `$pluralize`, `$truncate` and `$join`, so interactive calculators,
  pricing/budget tools and formatted dashboards need no custom `$computed`
  boilerplate.
- **Metric / KPI**: a stat tile (`label`, `value`, optional `delta`/`trend`,
  caption) so dashboards stop being four nested `Text` + `Badge` elements.
- **CodeSnippet**: short copyable code with a title and language, reusing TBAi's
  existing copy and code-fence helpers. Bounded: `GENUI_MAX_SNIPPET_CHARS =
  20_000`; longer content is truncated with a note, and the fence budget still
  applies to the rendered source.
- **ChoiceCard** (or `Question`): a lean decision card so AI questions render as
  clean clickable options instead of plain radio dots. Props:
  `{ title, description?, options: [{ label, value, description? }],
  multiple?: boolean, allowNote?: boolean }`. It uses `@json-render/react`'s
  `$bindState` through the official `useBoundProp` hook for its selection, and
  it submits through an EXPLICIT `Button` (`on.press` -> the existing
  `submitResponse` action) - never implicitly on selection. No new framework,
  no backend change; it lives inside the lazy GenUI chunk. `allowNote` adds an
  "other" note input bound to the same state.
- **Submitted-state polish** in `GenUIFence.tsx`, as an explicit state machine:
  `sent` means only that the local append succeeded - the UI says "Added to
  conversation" (never implying server delivery). While the outcome is pending:
  lock the controls. Only when the existing outcome-attribution logic confirms
  acceptance show the compact "Submitted" receipt summary (what was sent). If
  the outcome is a failure, unlock the controls, restore retry and keep the
  draft. The toolbar `Reset` remains the way to re-answer.

Practical local actions (app-owned handlers beside `submitResponse`):

- `copyToClipboard` (with the existing toast feedback),
- `openUrl` (validated by the EXISTING `genUiLinkOpenTarget` policy, then
  routed through `openExternalUrl` - never raw navigation),
- `showToast`,
- `downloadFile` (CSV / JSON / plain text from a string prop). Bounded:
  `GENUI_MAX_DOWNLOAD_BYTES = 256 * 1024`; larger payloads are refused with a
  toast, and the MIME type is limited to text/csv, application/json and
  text/plain.

Every side-effect action is governed by the SAME binding confinement, with an
exact allowed-event table (not "documented control event"):

| Action | Allowed binding |
|---|---|
| `submitResponse` | `Button.on.press` only |
| `openUrl` | `Button.on.press` only, after `genUiLinkOpenTarget` (amended 2026-12-15: the plan's Link-press allowance was not implemented - Button-only is stricter and simpler; Link elements keep their own guarded navigation) |
| `downloadFile` | `Button.on.press` only |
| `copyToClipboard` | `Button.on.press` only |
| `showToast` | `Button.on.press` only |

All five are stripped from `watch`, from every other event, and from chained
`onSuccess`/`onError` handler steps (a step runs without any user gesture).
`confineSubmitBindings` is generalized to that action set rather than
duplicated. Tests must cover nested bindings: a `watch` entry, an action array
containing a side-effect entry, and an `onSuccess` chain carrying one - each
stripped with a disclosed reason.

Media policy:

- **Allow ordinary `https://` media (maintainer decision, 2026-12-14,
  superseding the earlier allowlist correction).** `Image` and `Avatar` accept
  standard `https://` URLs so generated cards with normal web images render;
  `MARKDOWN_IMAGE_HOSTS` is no longer the gate for them. The beacon risk the
  earlier audit raised is accepted: `@json-render/shadcn`'s Image forwards no
  arbitrary img attributes, so a `referrerPolicy` cannot be applied at that
  layer (recorded, not silently assumed); `data:`/`blob:`/`http:`/relative
  sources and URLs with credentials stay blocked. `Link` stays routed through
  `openExternalUrl`, so a click can never hijack the Tauri webview.

Fixes that must ship WITH those changes (each has its own failure mode):

- **Tauri CSP** (`src-tauri/tauri.conf.json:34`): `img-src` is currently
  `'self' data: blob:` with no `https:`. Add `https:` to `img-src` alongside the
  media policy above (maintainer decision, 2026-12-14) - without it the relaxed
  policy would pass in browser/Playwright dev and silently break in the
  packaged Tauri app. `data:` and `blob:` keep their current entries;
  `connect-src`/`script-src` are untouched.
- **Custom-component prop discovery** (`src/shared/genui/catalog.ts:183`):
  `genUiComponentPropNames` iterates `shadcnComponentDefinitions` instead of
  `catalogComponentDefinitions`, so Charts, `Metric`, `CodeSnippet` and
  `ChoiceCard` would be missing from unknown-prop diagnostics and from
  `buildGenUiSkillReference()`. Switch the loop to `catalogComponentDefinitions`.

Packaged-app verification for `downloadFile`:

- `blob:` + `<a download>` works in browser dev but WebView2 may suppress it.
  Verify a real file save in the PACKAGED Tauri window; if it is suppressed,
  route through Tauri's save helper instead of the anchor.
- There is NO existing Tauri save-file helper or dialog/filesystem plugin in
  this repo, and Tauri's dialog/filesystem plugins require Rust 1.94 while the
  project declares 1.90. The fallback is therefore an explicit decision gate,
  not assumed work: either (a) keep the in-page anchor download with its
  documented WebView2 caveat, or (b) authorize the Rust/frontend dependency,
  capability and file-writing design (and the Rust bump). Record the decision
  in `docs/decisions.md` before writing it.

### Phase 3 - Cross-mode draft persistence (slim)

Lightweight per-block draft persistence in `sessionStorage` so a half-filled
form survives a reload or a remount. It applies to BOTH Direct and OpenCode chat
- no metadata read-back, no backend `inputId` deduplication, no per-decision
notes (all dropped for symmetry and because they belong to OpenChamber's custom
decision widgets).

Clearing rule: `thread().append()` returns void and a transport failure is
detected LATER, so a draft is cleared only after the submission is confirmed
successful, never at click time. On failure the draft is retained.

Storage contract: stable key `tbai.genui.draft.v1:<conversationId>:<blockKey>`
(no host in the key - drafts follow the conversation), a size cap (e.g. 32 KB per
draft, drop with a visible note above it), an expiry (e.g. 7 days), and cleanup
on confirmed submit, on block removal, and on expiry.

Scope and identity - stated, not assumed:
- `sessionStorage` survives reloads but ENDS when the page session/window
  closes: this is per-session draft recovery, not app-restart persistence.
- Drafts are SHARED per conversation (the key omits the host): two panes on the
  same conversation see the same draft. If pane-specific drafts are wanted,
  the host must be in the key - decide explicitly and record it.
- The identity claim must be proven before relying on it: the in-memory key is
  `hostId:conversationId:messageId:fenceIdentity`, and the plan must show that
  Direct and OpenCode produce the SAME message/fence identity for the same
  conversation. Test Direct -> OpenCode -> Direct restoration, and two panes on
  one conversation.
- Never persist sensitive fields: Inputs declared as password (and any field
  whose schema marks it secret) are excluded by default.
- Storage failures degrade, never throw: a denied `sessionStorage` (private
  mode) or an exceeded quota drops the draft with a visible note; the form
  keeps working.

Acceptance: type into a form, reload, the values are back; a FAILED submit keeps
them; a successful submit clears them; the same behavior in both chat modes;
oversized drafts are dropped with the note.

**Outcome (2026-12-15, `05d2a54` + audit follow-up).** Implemented as above
with one recorded deviation from this section's identity requirement: the
proof showed conversation ids ARE shared across modes but message/part ids
are NOT (Direct SQLite ids vs OpenCode `msg_` ids), so a literal
Direct -> OpenCode -> Direct same-message round trip cannot occur. It also
cannot arise in practice: a conversation is single-engine (Direct or
OpenCode, fixed at materialization), so the same message never renders in
both modes. The draft key therefore includes the message id (stable within
a mode, which is what reload restore needs) and omits only the host; the
DOM suite proves host-independence with a fresh host provider per mount.
Full reasoning: ADR "GenUI draft identity" in `docs/decisions.md`.
**Maintainer acceptance (2026-12-15): accepted** - conversations are
single-engine, so omitting the host from the draft key is correct and lets
two panes on one conversation share a draft cleanly.

## Ecosystem lessons (studied 2026-12-14)

Provenance: these were read on 2026-12-14 from the sources named per lesson
(exact page URLs are given where they are stable: LangChain's declarative GenUI
guide, Streamdown's memoization docs, LibreChat PR #13576). Claims cited by site
only are marked unverified.

Sources: CopilotKit's json-render integration docs, LangChain's declarative
generative UI guide, LibreChat PR #13576 (per-block memo), MUI X chat
performance guide, Streamdown memoization docs, AI Markdown streaming guide,
Jason Laster's chat rendering notes and two independent streaming benchmarks.

1. **A focused catalog may beat all 36.** LangChain's declarative GenUI guide
   (docs.langchain.com/oss/python/langchain/frontend/declarative-generative-ui):
   "Keep catalogs focused... A smaller catalog produces better results than a
   kitchen-sink approach." (The CopilotKit allowlist observation has no
   citation - treat it as unverified.) Our prompt is 25,528 chars. This is
   Phase 1 task 3 - evidence before any catalog change.
2. **Validate props before rendering; fall back to prose until the spec
   parses.** CopilotKit's demo explicitly does NOT validate and warns about it.
   We already run catalog validation on settle and render raw code until then -
   recorded as ahead, no change.
3. **Only the streaming message may re-render per token** (Jason Laster,
   jasonlaster.com; MUI X chat performance). The thread-subscription scoping
   (`8b2030e`) is a different mechanism, so the Phase 1 isolation check stays.
4. **Publish fewer updates before optimizing parsing** (Devin Schulz,
   devinschulz.com; AI Markdown). INFO: `useFrameThrottled` exists; record its
   measured trade-off if we ever revisit it - not assumed better.
5. **Pacing layers, as they actually are:** `smooth` was deliberately dropped;
   the layers now are the frame throttle, Streamdown's incremental block parse,
   and the native `animated` word reveal. They serve different jobs, but
   re-check this list before adding any new reveal effect.
6. **Block splitting must keep parser context** (Devin Schulz): link reference
   definitions and footnotes can affect earlier blocks. Streamdown keeps
   footnote/reference documents together (our recorded upstream finding) - do
   not work around it by removing Markdown features.
7. **Per-block memoization is the measured big win** (LibreChat: -88% code
   renders, ~2.3x; our own CPU profile: ~2.2x) - already in place.
8. **Don't virtualize more than needed** (Jason Laster; MUI X paginates).
   INFO: our TanStack Virtual row setup stays; no intra-message windowing
   without profile evidence.

## Deferred / optional (not Phase 1-3 scope)

- **`@json-render/devtools-react`**: an optional dev-only inspector, behind
  `import.meta.env.DEV`. Never shipped.
- **`@json-render/yaml`**: skipped unless Phase 1's real-model runs show JSONL
  verbosity or syntax errors are an actual bottleneck (then re-evaluate; the
  streaming YAML format would be an alternative wire format, not a new runtime).

## Rules and invariants
- json-render owns generated UI, Streamdown the carrier, assistant-ui the host:
  no second runtime, parser or state framework.
- ONE `spec`/`ui-spec` fence carrier serves BOTH Direct and OpenCode chat.
- The zero-React catalog and prompt live in `src/shared/genui/`.
- The GenUI bundle stays lazily loaded (never in the startup chunk).
- No OpenUI Lang in TBAi.
- Each item: one commit, a discriminating test, an audit before the next.
