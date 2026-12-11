# Phase 6 Evidence — Streamdown Migration (Streaming Tuning + Audit)

Date: 2026-12-12. Worktree: `D:\Temp\tbai-streamdown`, branch
`streamdown-migration`. Plan: `docs/2026-12-11-streamdown-migration-plan.md`
(Phase 6 + Appendix). Baselines: `docs/phase-0-evidence.md` §7.
Measurement-first: optimizations were built only where numbers support
them (grammar preload, `cancelScroll` wiring); everything else is
recorded with its measurement.

## Carry-over (committed first, `a983c59`)

- `appearance-scaling.spec.ts` selectors → `.aui-md-pre` (Typography
  preview has no `.aui-code-block` ancestor; chat markup unchanged).
- Transitive-dependency precision + no-manifest note recorded in
  `phase-5-evidence.md`; 88-skip inventory itemized there.
- Typography preview `<pre>` rounded on all corners.

## 1. CPU profile vs Phase 0 baseline — PASS (faster)

`bun run scripts/profile-web.ts --rebuild` (fresh profile build):
**21 passed, exit 0** (32.3s). Comparison (script ms):

| Workload | Phase 0 baseline | Phase 6 | Delta |
|---|---|---|---|
| idle (3s) | 2 | 2 (one 8 outlier) | = |
| scroll 12 turns | ~9 | 6–8 | ≈ |
| code-heavy stream | 1859–1907 | 866–885 | **~2.2× faster** |
| prose/code ratio | 2.10× / 0.96× / 0.95× | 1.19× / 0.89× / 0.96× | code penalty gone |
| 2× length growth | 0.58× / 1.27× / 1.26× | 1.82× / 1.74× / 1.57× | linear-ish (≪4× quadratic) |
| dedupe wasm | 0–43ms (WASM) | 0ms (JS engine) | WASM gone |

Dedupe re-highlight counts are not comparable across stacks (detector
now counts `.aui-code-block pre` mutations under Streamdown rendering);
whole-vs-piecemeal script times are comparable and show no dramatic
per-delta penalty (195–292ms vs 210–272ms). **Decision: keep
`defer`/`animated`/warmup as-is** — no tuning indicated by the data.

## 2. Trigger-scan cost — negligible, no change

Bench (cursor logic replicated over growing text): ~0.02ms/delta at
1.8KB, 18KB, and 90KB total lengths (500 deltas = 9.6ms cumulative).
`startsWith` is O(prev) in theory (recorded in Phase 1 evidence) but
memcmp-fast in practice. No code change.

## 3. Settled-remend artifacts — PASS (DOM test)

Complete-status reply ending in `**bold` + unclosed link renders
literally: no `<strong>`, no synthesized closers, no
`streamdown:incomplete` href (`streamdown-streaming.test.tsx`).

## 4. Stable-prefix DOM identity — PASS (DOM test, scoped claim)

Appending tokens preserves settled block identity (`===` on the block
element AND its child node) and scrollTop. At settlement the block
element identity still holds, but its animated child span IS replaced
once (animatePlugin presence flip) — that replacement is the measured
settle repaint: bounded to animated children of settled blocks, once.
Scope, precisely: this proves settled blocks are not remounted and
quantifies the settle repaint as animated-child replacement. It does
NOT prove "only the tail block re-renders" (tail re-render count is
not measured here).

## 5. Viewport-resize stick — covered, no new test

Mechanism exists: `paddingEnd` re-anchor layout effect in
`VirtualizedTranscript` (composer growth → reserve change → re-anchor
only when already following). Scroll geometry is E2E-only (proven by
`virtual-transcript-harness.test.ts`: headless stubs cannot move
`scrollOffset`), and `composer-overlay-follow.spec.ts` covers it in a
real browser. No DOM test added — it would assert against a stub that
always reports "at end" (vacuous). Recorded, not faked.

## 6. Gesture-escape audit — findings + `cancelScroll` wired

Current behavior (code-verified + DOM test for the new wiring):

- **Wheel over nested scrollers:** code/table scrollers are
  horizontal-only; vertical wheel legitimately scrolls the transcript
  (disarm on `deltaY < 0` is correct). No vertical nested scrollers
  exist in chat surfaces.
- **Sideways trackpad drift:** only `deltaY` is consulted; `deltaX`
  never disarms. ✓
- **Touch:** any `touchmove` disarms (no axis decision/slop) —
  conservative simplification, recorded; no measured user harm, and
  axis-decision complexity is not justified without a defect report.
- **Keyboard PageUp/Home, scrollbar drag:** covered by scroll-position
  inference in `onScroll` (reader-intent detection with
  written-by-us exclusion). ✓
- **`cancelScroll()` (item 7a): implemented.** Gesture disarm paths
  (wheel-up, touchmove, scroll-inference) now call
  `virtualizer.cancelScroll()` so in-flight corrections cannot fight
  the reader. DOM test: wheel-up and touchmove cancel; wheel-down
  does not. **PASS**

## 7. TanStack audit decisions

- (a) `cancelScroll()` — implemented + tested (above).
- (b) `shouldAdjustScrollPositionOnItemSizeChange` — left at default
  (`true`); the custom `scrollToFn` guard already drops corrections
  that would end below the live edge while sticky (documented in
  code). No change.
- (c) Hidden panels (`renderer: "always"`): panels stay mounted;
  visibility is tracked via Dockview's per-panel API. Measurements on
  hidden panels recover via ResizeObserver re-measure on show; no
  measured defect justifies `useCachedMeasurements`/`takeSnapshot()`
  adoption now. Recorded; revisit only with a measured stale-height
  defect.

## 8. Caret-in-fence — PASS (DOM test)

Plain streaming text shows the caret (control); an incomplete fence at
the tail never contains a caret element inside `<pre>`. Core
suppression verified, not reimplemented.

## 9. Reasoning streaming — verified by inspection

`reasoning.aui.tsx` renders `MarkdownText` (the measured surface);
ChatWindow group-reasoning renders plain `ReasoningText` (unaffected).
Block-streaming parse comes from Streamdown core block memoization
(settled blocks never re-parse — also proven by the stable-prefix
identity test). No separate reasoning-only path exists to regress.

## 10. Parse-cache thrash — corrected finding (two distinct caches)

Installed Streamdown 2.8.2 has TWO caches, conflated in an earlier draft
of this section:

- **Processor LRU** (`lib/markdown.ts` `ProcessorCache`, `maxSize: 100`,
  WeakMap key cache by serialized plugin options) — caches unified
  processors. Bounded and shared; not the thrash concern.
- **Block parse cache** (`lib/parse-blocks.tsx` single-entry
  `lastParse`: one module-global `{input, blocks, verifiedCount,
  verifiedLength}` reused only when the next input extends the previous
  by prefix) — concurrent streaming surfaces (reasoning + text, two
  chats) DO thrash this single slot into full re-lex per tick, exactly
  as the plan states. Verified in the installed dist (single-entry
  prefix-check cache alongside the processor LRU).

Decision unchanged: documented upstream limitation, no patch (per plan).
The processor LRU being bounded does not mitigate the block-cache slot.

## 11. Cold-grammar latency + preload — implemented from measurement

Bench (bun, real plugin): cold first fence **235.6ms**, warm second
fence **65.0ms**. Decision: preload common grammars (ts/tsx/js/json/
bash) scheduled on idle (`requestIdleCallback` → `setTimeout`
fallback) after engine-ready, fire-and-forget, once. Implemented in
`streamdownEngines.ts` (`scheduleGrammarPreload` →
`preloadCommonGrammars`).

## 12. `content-visibility` — NOT implemented (data-driven)

Phase 6 profile: layout 35–114ms vs script 718–885ms on code-heavy
work — layout/paint is a small share, and intra-message content already
sits inside virtualized rows. No isolated win is measurable without an
A/B build, and skipped content feeding intrinsic sizes to TanStack
`measureElement` adds row-height churn risk. Deferred until a profile
shows layout/paint dominating.

## 13. Core-parity decisions (explicit, no behavior change)

- **Streaming code-block auto-scroll:** NOT adopted. Core's pin-to-
  bottom exists only with its 400px-capped `CodeBlock`, which the
  adapter bypasses; TBAi fences are horizontal-scroll surfaces and
  vertical following is owned by the transcript virtualizer (already
  follows the tail). No intra-fence vertical scroll UX to pin.
- **Copy while streaming:** stays ENABLED (current TBAi behavior).
  `CodeHeader` copies the full revealed fence; disabling mid-stream
  would be a behavior change with no user request behind it.

## 14. Intra-message windowing — deferred (per plan)

Not built. CPU profile shows row virtualization + block memoization
keep script time linear-ish; no intra-message dominance measured.

## Carry-over (f): Oniguruma WASM note (corrected)

The build DOES emit two wasm JS chunks (`wasm-*.js`, 211,962 B +
12,000 B in `dist/web/assets`). What is verified is only that no
`.wasm` EXTENSION asset is emitted; which engine those chunks belong
to (Oniguruma vs JS-engine support code) is unverified. No action
taken; recorded precisely so Phase 7 doesn't chase a phantom.

## Verification (real exit codes)

- `bun run typecheck` **exit 0**; `bun run lint` **exit 0**;
  `bun run build:web` **exit 0**; `bun run test:dom` **939 pass / 0 fail**
  (108 files, incl. 5 new streaming tests); renderer-cpu-profile e2e
  **21 passed, exit 0** (via `scripts/profile-web.ts --rebuild`).
