# Streamdown audit remediation plan

**Date:** 2026-12-13 · **Branch:** `ui-foundation-upgrade` · **HEAD:** `6a8f18b`
**Scope:** five verified audit findings on the direct-Streamdown substrate. Plan only -
no code in this document's change.

**Sources studied:** the installed packages (`streamdown` 2.8.2, `@streamdown/*`,
`rehype-harden` 1.1.9, `mermaid` 11.17.2), the official docs
(`streamdown.ai/docs/components`, `docs/memoization`, `docs/security`), and the repo's
own `docs/2026-12-12-library-first-stripdown-plan.md`.

## Decisions (recommended up front)

1. **Image policy: deny remote images by default**, with an opt-in host allowlist
   (default empty). This is a local-first desktop app: a model-authored image URL is a
   passive beacon that tells an arbitrary host the reply was read, and nothing in the
   product needs remote markdown images today (attachments are not markdown images).
   Keep `allowDataImages: false`.
   **Wiring (decided): developer-level config, not user settings.** The allowlist lives
   in `web/src/config/markdown.ts`; it is not added to `/api/preferences` or any
   feature store. Reason: there is no user-facing need or UI for it, it is a security
   posture rather than a preference, and a settings field would add backend schema,
   validation, UI and tests for a rare escape hatch. The product change is recorded as
   an ADR in `docs/decisions.md`.
2. **Mermaid limit: refuse above 50,000 characters**, reusing Mermaid's own
   `maxTextSize` default rather than the 256 KB code budget. Above `maxTextSize` (50k)
   Mermaid does not parse the text - it substitutes a placeholder diagram
   (`MAX_TEXTLENGTH_EXCEEDED_MSG`) - and flowchart edges are capped at `maxEdges`
   (500). A larger bound would only admit text that can never render as a real
   diagram. Refuse-and-show-source is honest; truncating a diagram produces invalid
   syntax. Pin both values in our config so an upstream default change cannot move
   them.
3. **inlineCode shape:** add a module-scope `inlineCode` component to
   `MarkdownText`'s components map that composes the native code part
   (`defaultComponents.code` handles inline props by returning the native inline
   markup). `StreamdownCode` then becomes block-only and drops the `data-block` probe.
4. **`defaultOrigin` is omitted when the allowlist is empty, and the origin is read
   behind a `typeof window` guard.** `markdown-text.tsx` is imported by DOM-less unit
   tests (`tests/unit/web/components/streamdown-math-rewrite.test.ts`), so a
   module-scope `window.location.origin` would throw at import. The pure builder adds
   `defaultOrigin` only when there is at least one host (the only case `rehype-harden`
   requires it), and the caller passes the origin through the guard.

---

## F1 - MAJOR: Mermaid bypasses the code budget

**Evidence.** `web/src/components/assistant-ui/elements/streamdownCode.tsx:72`
delegates every renderer-owned language unchanged (correct for a renderer's own
budget, but Mermaid has none of ours). `streamdownRenderers.ts:27-30` registers
Mermaid. `streamdownMermaid.tsx:292-294` enqueues the whole fence text into the engine.
`codeFenceBudget.ts` is never consulted on this path.

**Root cause.** When Mermaid moved from the dispatcher's branch to `plugins.renderers`,
the dispatcher's fence budget stopped applying, and no equivalent was added at the
renderer.

**Existing upstream caps (studied).** `mermaid.core.mjs:1059-1060,1270-1271`:
`MAX_TEXTLENGTH = 50_000`; oversized text is replaced by a placeholder before parsing.
Flowchart edges are capped at `maxEdges` (default 500,
`chunks/mermaid.esm/chunk-6HLVECFW.mjs:314-319`). Both keys are in Mermaid's `secure`
list, so diagram directives cannot raise them. Our `buildMermaidConfig`
(`streamdownMermaid.tsx:127-155`) does not set them - we rely on upstream defaults.

**Fix (minimal, library-first).**
- Add `web/src/config/markdown.ts` with `MERMAID_MAX_CHARS = 50_000`,
  `MERMAID_MAX_EDGES = 500`, and `MARKDOWN_IMAGE_HOSTS: readonly string[] = []`.
- In `streamdownMermaid.tsx`, before enqueueing: if `code.length > MERMAID_MAX_CHARS`,
  do not call the engine. Render the existing notice/disclosure surface with the
  source (same shape as the error card, without Retry - retry cannot change the
  size) and a message naming the limit.
- Pin `maxTextSize: MERMAID_MAX_CHARS` and `maxEdges: MERMAID_MAX_EDGES` in
  `buildMermaidConfig` so the caps are ours, not upstream defaults.

**Alternatives rejected.** Truncating with `boundCodeFence` (a cut diagram is invalid
syntax and would show a parse error instead of an honest size notice); applying the
256 KB code budget (above the point where Mermaid substitutes its placeholder - a
dead range); patching Mermaid.

**Risk.** Low: one pre-render check on a path that already has a loading/error state
machine. Real diagrams are far below 50k.

**Acceptance tests (DOM, fake engine).**
- A 50,001-char mermaid fence: `getMermaid().render` is never called, the notice
  names the limit, the source disclosure shows the text.
- A 49,999-char fence: exactly one render.
- `buildMermaidConfig` output carries `maxTextSize` and `maxEdges`.

## F2 - MAJOR: external images can beacon

**Evidence.** `markdown-text.tsx:200-212` builds the harden step with
`allowedProtocols: ["https","mailto"]`, `allowDataImages: false`, but leaves
`allowedImagePrefixes` and `allowedLinkPrefixes` at the native default `["*"]`.
`rehype-harden` 1.1.9 (`dist/index.js:180-189`) lets a wildcard prefix allow every
http(s) URL; with a specific prefix list it requires `defaultOrigin`
(`index.js:8-14`); a blocked image becomes an `indicator` span by default
(`imageBlockPolicy`, `index.js:236+`) - no `<img>`.

**Root cause.** Protocol narrowing does not restrict the HOST, and an image is fetched
passively by the webview - no click, no routing through our `a` handler.

**Fix.**
- Add `web/src/config/markdown.ts` exporting the constants
  (`MARKDOWN_IMAGE_HOSTS: readonly string[] = []`, `MERMAID_MAX_CHARS`,
  `MERMAID_MAX_EDGES`) and a **pure** `buildRehypePlugins(hosts, origin)` that returns
  the rehype array: native `raw`/`sanitize`/`undoubleClobberPrefix` kept, harden
  narrowed to `https`/`mailto` + `allowDataImages: false`, `allowedImagePrefixes` =
  `hosts.map((host) => `https://${host}`)`, and `defaultOrigin` included **only when
  `hosts` is non-empty** (the only case `rehype-harden` requires it).
- In `markdown-text.tsx`:
  `const REHYPE_PLUGINS = buildRehypePlugins(MARKDOWN_IMAGE_HOSTS, typeof window === "undefined" ? null : window.location.origin)`.
  The guard is what keeps DOM-less imports of this module working (B1). Keep
  `allowedLinkPrefixes: ["*"]` - links are click-routed by our `a`, which prevents
  every non-https/mailto navigation.

**Known and accepted limits (stated).**
- `blob:` image URLs remain allowed by `rehype-harden` regardless of the allowlist: its
  `transformUrl` returns valid blob URLs before any prefix check
  (`rehype-harden/dist/index.js:118-139`). A blob URL can only name an in-memory object
  the page already holds, so it is not a network beacon.
- Relative/local image URLs are blocked too: with no wildcard they never match a
  `https://host` prefix, and with an allowlist they resolve against `defaultOrigin`
  (the app origin), which is not an allowed host. Accepted - the app does not serve
  markdown images from its own origin today.

**Alternatives rejected.** Keeping `["*"]` (status quo beacon); blocking all images
with no allowlist (same default safety, no escape hatch for a future local/CDN need);
allowing data images (payload surface); wiring the allowlist into user settings (see
Decision 1).

**Risk.** Low; text/alt stays readable through the indicator span. A user who wants a
remote image edits developer config.

**Acceptance tests.**
- **Unit, directly on the pure builder** (the M1 seam): deny matrix for
  `buildRehypePlugins([], null)` - `harden` options carry
  `allowedImagePrefixes: []`, no `defaultOrigin` key; allow case for
  `buildRehypePlugins(["cdn.example"], "http://localhost:1420")` -
  `https://cdn.example` prefix and `defaultOrigin` present; the native
  raw/sanitize/undoubleClobberPrefix steps are present in both.
- **DOM through `MarkdownText`** (default deny): `![x](https://evil.example/x.png)`
  renders no `img`; a `data:image/...` source renders no `img`; an ordinary
  `[link](https://example.com)` still renders an `a`; a relative image
  (`![x](/local.png)`) renders no `img`.

## F3 - MEDIUM: inline detection by `data-block`

**Evidence.** `streamdownCode.tsx:68` branches on `"data-block" in props`. Streamdown
documents `inlineCode` as the virtual component for inline spans
(`streamdown.ai/docs/components` → "Inline Code"; `streamdown/dist/index.d.ts:101`),
and its core routes inline code to it whenever provided (installed source: the
components memo wraps `code` as `data-block ? code : inlineCode`).

**Root cause.** The probe reads an internal AST marker instead of the documented
extension point; a Streamdown change to that marker silently breaks inline styling.

**Fix.** Add `inlineCode` to the module-scope components map, composing the native
part (`(props) => <DefaultCode {...props} />`), with `aui-md-inline-code` merged onto
the className so the existing CSS applies. Remove the `data-block` branch from
`StreamdownCode` and state in its header that it is block-only (the documented
routing guarantees it).

**Alternatives rejected.** Re-implementing the inline markup by hand (loses upstream
classes/`data-streamdown`); keeping both (two owners for one decision).

**Risk.** Low. Covered by the existing inline-code DOM case.

**Acceptance tests.** Inline code renders `[data-streamdown="inline-code"]` and never
the dispatcher's truncated marker; a source guard asserts `inlineCode:` is passed;
block code still routes through `StreamdownCode`.

## F4 - MEDIUM: performance evidence

**Bundle (measured).** Entry gzip **831,960 B** vs **763,629 B** baseline (+8.95%).
The 10% budget ceiling is **839,992 B**, leaving **8,032 B** of headroom. The fixes
above add no dependency and only small code; re-measure after them and record.

**Concurrent-stream parsing (documented, unmeasured).** `parseMarkdownIntoBlocks`
keeps ONE module-global cache entry (`Re` in `streamdown/dist/chunk-Y6G4OJ2E.js`). With
two messages streaming alternately, each call's input does not extend the other's, so
the prefix verifier returns null and the whole markdown re-parses per delta.

**Fix: measure first, no code change yet.** Add
`scripts/perf-streamdown-parse.ts` (not a gate): import the exported
`parseMarkdownIntoBlocks`, build a realistic ~100 KB markdown document, and time
(a) one stream growing over 200 deltas vs (b) two streams interleaved over the same
total work; report total ms and per-call p50/p95. Decision rule: if interleaved total
is within 2x of sequential, document and accept (the block memoization still protects
rendering); otherwise open an upstream issue on the single-entry cache rather than
re-implementing the parser. Record the numbers in the phase evidence doc.

**Alternatives rejected for now.** Passing our own `parseMarkdownIntoBlocksFn` cache
(does not help - each delta is a new input) or re-implementing prefix reuse (against
minimum-custom-code).

## F5 - Acceptance incomplete

**Evidence.** Plan §7.4 acceptance requires both chat modes, the Dockview tab
surface, targeted e2e and a bundle gate. Targeted e2e passed (`code-fence-budget` 2,
`appearance-scaling` 11, `mermaid-diagram` 3, plus the visual pass 1). The manual GUI
checklist is pending the user because Tauri rows cannot be driven headlessly. Two
OpenCode CI jobs fail independently of this work.

**Action here: none beyond recording.** The GUI checklist stays user-owned
(`docs/phase-7-manual-checklist.md`); no code change can complete it. The CI failures
are an OpenCode concern (different owner, different files) - do not fix them in this
branch, do not disable them.

---

## Phases and commits (one concern each)

1. `fix(streamdown): bound mermaid before the engine` - `streamdownMermaid.tsx`,
   `web/src/config/markdown.ts`, DOM tests.
2. `fix(streamdown): deny remote images by default` - `markdown-text.tsx`,
   `web/src/config/markdown.ts`, unit tests for the pure builder, one DOM deny
   case, and the `docs/decisions.md` ADR for the product change.
3. `refactor(streamdown): inline code through the documented slot` -
   `markdown-text.tsx`, `streamdownCode.tsx`, unit/DOM tests.
4. `chore(perf): measure concurrent-stream parse cost` - `scripts/`, evidence doc.
5. `docs(streamdown): record acceptance state` - bundle re-measure and the F5 note.

## File ownership (AGENTS.md)

- Renderer fixes: `web/src/components/assistant-ui/elements/` (shared chat-rendering
  UI, owned by the feature boundary that already owns `markdown-text.tsx`).
- New constants and the pure `buildRehypePlugins`: `web/src/config/markdown.ts` -
  shared configuration, one owner.
- Tests: `tests/unit/web/components/`, `tests/dom/components/`, `tests/e2e/`.
- Benchmark: `scripts/`.
- `web/src/features/opencode` is NOT touched.

## Test matrix

| Level | Cases |
|---|---|
| Unit | `buildRehypePlugins` allow/deny matrix (no DOM needed); `buildMermaidConfig` pins the caps; source guard for `inlineCode`; trigger tests unchanged |
| DOM | Mermaid over/under limit (fake engine, no real mermaid); default image deny, `data:` deny, relative-image deny, ordinary https LINK still renders; inline code via the slot; existing dispatcher, mermaid, renderers and code-budget suites stay green |
| E2E | `mermaid-diagram.spec.ts` after F1; `code-fence-budget.spec.ts` after F2/F3 |
| Script | `perf-streamdown-parse.ts` numbers recorded (not a gate) |

## Bundle-gate impact

No new dependency. Expected delta is a few hundred bytes (a config module, one small
component, one pre-render check), well inside the 8,032 B headroom. Re-run
`bun run build:web` after each fix and record the entry gzip; the gate fails only above
839,992 B.

## What NOT to do

- Do not patch `streamdown`, `rehype-harden` or `mermaid` dist files.
- Do not replace the custom Mermaid renderer (parity NO-GO stands,
  `docs/2026-12-13-mermaid-parity-evaluation.md`).
- Do not raise Mermaid's secure caps via diagram directives or remove `codeFenceBudget`.
- Do not re-add data-image support.
- Do not touch `web/src/features/opencode` or the dirty files of other sessions.
- Do not fix or skip the unrelated OpenCode CI failures here.
- Do not treat the benchmark as a gate before it is stable.

## CI failures

No action in this work. The two failing OpenCode CI jobs belong to the OpenCode
workstream (separate files/owners); this plan records them so they are not mistaken for
regressions of the Streamdown migration.

## Evidence (2026-12-13, implemented)

- **F1 - Mermaid limits.** `MERMAID_MAX_CHARS`/`MERMAID_MAX_EDGES` pinned in
  `buildMermaidConfig`; an oversized fence renders `[data-slot="mermaid-too-large"]`
  with the source disclosure and never calls `getMermaid().render`; a fence exactly at
  the limit renders once. DOM suite: 3 new cases.
- **F2 - Image policy.** `buildRehypePlugins` is pure in `config/markdown.ts`;
  unit matrix 4 cases (deny without an origin, allow with one, native steps kept,
  named `MarkdownOriginRequiredError`); one DOM case proves remote/relative/data images
  render no `img` while an ordinary https link still renders. ADR added to
  `docs/decisions.md`.
- **F3 - inlineCode.** `InlineCode` composes the native code part; `StreamdownCode` is
  block-only (no `data-block` probe). Source guards pin both facts; the existing
  inline-code DOM case stays green.
- **F4 - Performance.**
  - Entry gzip after this work: **832,340 B** (832.34 kB) vs the **763,629 B**
    baseline = **+9.0%**, inside the 10% budget (ceiling 839,992 B; 7,652 B headroom).
  - Concurrent-stream benchmark (`bun scripts/perf-streamdown-parse.ts`):
    two COMPLETE 150-section documents (77,046 chars total), exactly 400 parse
    calls per scenario (asserted, not assumed), medians of 3. Sequential
    ~26-34 ms; the same two documents interleaved ~895-1123 ms ->
    **ratio ~32x-35x** across runs (the single module-global parse cache is
    thrashed). Decision rule: above 2x -> report upstream, do NOT
    re-implement the parser. Recorded; an upstream issue on the single-entry
    cache is the recommended follow-up.
    The ratio is machine-dependent and parse-only (no rendering, no network):
    it is evidence, and must NEVER become a gate.
- **F5 - Acceptance.** No action: the GUI checklist stays user-owned and the two
  OpenCode CI failures are a separate workstream.

## Follow-ups: benchmark fairness and P2 test gaps

Recorded after the audit of `8b2030e`. Plan only - no code in this section.

### 1. Benchmark fairness (`scripts/perf-streamdown-parse.ts`)

**Problem.** `chunksOf` (`:50-57`) slices by `ceil(text.length / count)`, so it can
yield FEWER chunks than requested; the sequential scenario (`:82`, one complete
document, 400 deltas) and the interleaved one (`:83-86`, two arbitrary half-document
fragments, 200+200) can therefore run different parse-call counts, and they compare a
complete document against two fragments that are not documents.

**Change.**
- Build two COMPLETE, similarly sized documents `A` and `B` (e.g. `corpus(150)` and a
  variant of it), each streamed in exactly `DELTAS / 2` chunks.
- Sequential scenario: stream `A`, then `B` (`:82`). Interleaved: alternate `A` and `B`
  (`:83-86`). Both parse exactly `DELTAS` times over the same two documents.
- Count actual parse calls inside `timeInterleaved` (`:59-77`) and assert
  `calls === DELTAS` for each scenario; a mismatch fails the script loudly instead of
  comparing unequal work.
- Keep medians of `RUNS = 3` (`:94-99`), the `--json` output (`:102-121`) and the
  machine-dependent, parse-only, never-a-gate caveat in the header.
- Re-run and update the F4 evidence numbers above.

**Acceptance (non-vacuous).** A deliberately short `chunksOf` result (today's ceil
behavior on a non-divisible corpus) must make the call-count assertion fail before the
fix; after it, both scenarios report exactly 400 calls and the ratio is printed.
**Risks.** The ratio moves with machine load - it is reported, never asserted.
**Do NOT:** fork or re-implement the parser; turn the ratio into a gate; change the
corpus between the two scenarios.

### 2. P2 test gap (`tests/dom/components/thread-subscription-scope.test.tsx:210-222`)

**Problem.** The indicator gate's Direct fallback - `isRunning: true` with
`extras: undefined` - is never exercised; only the OpenCode extras path and an
`isRunning: false` case are.

**Change.** Add one `rerender(entry, { isRunning: true, extras: undefined })` step
expecting `indicatorCount === 1` (the `threadIsRunning` branch), between the existing
states.

**Acceptance (non-vacuous).** The case fails if the fallback is dropped (e.g. the
helper returns false for absent extras). **Risks.** None - one assertion.
**Do NOT:** weaken or reorder the existing four states.

### 3. Production indicator path

**Verified.** `selectTranscriptRows` (`VirtualizedTranscript.tsx:133`) builds rows
from `message.parts` only (`@assistant-ui/core` `threadRows.js:68-93`); it never emits
the synthetic `indicator` part. `VirtualizedTranscript` renders rows through
`ThreadPrimitive.Row` (`:527`), so `AssistantPart`'s `case "indicator"`
(`ChatWindow.tsx:931`) is unreachable in the virtualized transcript. It is reachable
only through `MessagePrimitive.GroupedParts` in `AssistantMessage`
(`ChatWindow.tsx:540`) - the non-virtualized renderer, which the row layout does not
mount for ordinary assistant messages.

**Decision: record the gap, no code now.** It matters little: the indicator is
decorative (`aria-hidden`), and streaming is already shown by the caret, the primary
status and the action bar. If the affordance is wanted later, the minimal correct fix
is to render `<ThreadThinkingIndicator />` as a trailing element of the last part row
of a running message (not a new row - the 320px estimate stays), with a test that it
appears while running and disappears on settle. That is a product call, so it is not
implemented speculatively.

**Acceptance for the recorded gap.** One DOM case pins it: under a running runtime,
`ChatRow` rows render no `[data-slot="assistant-indicator"]` while
`ThreadThinkingIndicator` in the same tree renders one.
**Do NOT:** change `ESTIMATED_ROW_SIZE_PX` (`VirtualizedTranscript.tsx:119`), restructure
the row selector, or add a row for the indicator.
