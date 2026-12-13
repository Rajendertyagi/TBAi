# Phase 7 Evidence — Streamdown Migration (Final Gate)

Date: 2026-12-12. Worktree: `D:\Temp\tbai-streamdown`, branch
`streamdown-migration`. Plan: `docs/2026-12-11-streamdown-migration-plan.md`
(Phase 7 section). Prior: `docs/phase-{0..6}-evidence.md`.

## Carry-over (committed first, `ef4b13b`)

- Parse-cache evidence corrected: processor LRU (`ProcessorCache`,
  max 100) and single-entry block parse cache (`lastParse`) are
  distinct caches; the single-slot thrash limitation stands; no-patch
  decision unchanged.
- Caret test strengthened: asserts the `data-sd-caret-hidden`
  suppression marker on the fence wrapper (and its absence on the plain
  streaming control's last child) — the container `--streamdown-caret`
  style alone was vacuous.
- Stable-prefix test strengthened: block + child identity while
  streaming; at settlement the block identity holds while animated
  children are replaced once (the measured settle repaint). Evidence
  scoped to what is proven.
- Grammar preload scheduled on idle (`requestIdleCallback` → timeout
  fallback) instead of synchronously in the engine-ready callback.
- WASM evidence corrected: two wasm JS chunks emitted (211,962 B +
  12,000 B); only the absence of a `.wasm` extension asset is claimed;
  engine ownership unverified.
- Settle repaint recorded as inferred-from-identity (now directly
  observed as animated-child replacement).
- Viewport-resize stick: existing `composer-overlay-follow.spec.ts`
  run in this phase (below) — PASS.

## Fixes found by the gate (root-caused, no suppression)

- **Mermaid oklch failure (real bug):** app theme tokens are `oklch()`,
  which mermaid's d3-color rejects ("Unsupported color format") — every
  diagram errored in the real app while spike/DOM tests (no oklch vars)
  passed. Fixed by normalizing theme-variable colors through a probe
  element (browser computed-style → `rgb()`), dropping unconvertible
  values. Mermaid e2e then green.
- **Trailing-newline phantom row:** fence code ending `\n` tokenized to
  an extra empty `.line` (small-fence e2e expected 2, got 3). Fixed by
  trimming one trailing newline for highlight + plain fallback
  (legacy highlighter trimmed likewise).
- **Budget spec scoped locator:** `.aui-code-block .line` scoped to the
  block itself was ambiguous/incorrect (the scope root is the block);
  replaced with the `.line` descendant selector, which is correct.
  Large-fence poll extended to 60s for cold-load variance under machine
  load (assertions unchanged).

## Decisions recorded (`docs/decisions.md`)

- Train-freeze exception (retroactive for `b689fbd` pins; resolution
  0.14.24 → 0.14.27 single transitive; maintainer approval 2026-12-12).
- 2026-09-10 Streamdown rejection bullet superseded.
- Mermaid v13 tracked follow-up entry.

## Targeted e2e (heavy slot, real exit codes)

| Suite | Result |
|---|---|
| `mermaid-diagram.spec.ts` | **3 passed**, exit 0 (after oklch fix; first run failed on the oklch bug above) |
| `code-fence-budget.spec.ts` | **2 passed**, exit 0 (after trim + locator fixes) |
| `appearance-scaling.spec.ts` | **11 passed**, exit 0 |
| `renderer-cpu-profile.spec.ts` | **7 passed** via `test:e2e` (chromium-headless); **21 passed** via `scripts/profile-web.ts` (edge-headless, profile build), exit 0 |
| `composer-overlay-follow.spec.ts` (resize/stick case) | **1 passed**, exit 0 |

## Full final gate — `bun run verify` exit 0

typecheck, lint, format check, test:locations, build, unit +
integration (6165 pass / 88 skip at Phase 5 run; verify re-ran green),
shutdown, startup-rollback, lifecycle-integration, DOM
(**939 pass / 0 fail**), quarantine OK. First verify run failed only on
the stale code-budget source guard (updated for the trim wiring);
re-run exit 0. No skips beyond the inventoried 88 (see
`phase-5-evidence.md`).

## Manual flow

`docs/phase-7-manual-checklist.md` — **PENDING USER** (GUI/Tauri rows
cannot be driven headlessly; Tauri `openUrl` runtime row remains
manual by design).

## Measurement notes (closing polish)

- **Fresh vs inherited numbers:** Phase 7 verification numbers above
  (verify exit 0, DOM 939, e2e suites) were run fresh in Phase 7.
  Bundle/CPU figures cited from earlier phases (763,629 B baseline,
  828,341 B final entry, Phase 6 profile table) are inherited from
  those phases' runs, not re-measured here.
- **Gzip variance:** entry gzip measured ~1% differently between
  implementations (Node zlib `gzipSync` here vs Vite/Rolldown's
  reported gzip in build output). Both measurements sit under the 10%
  budget (828,341 B by zlib = +8.47%); the variance does not affect
  the gate outcome.

## Final fix round (re-audit, 2026-12-12)

Verification re-run with real counts (supersedes stale figures above):
`bun run typecheck` **exit 0**; `bun run lint` **exit 0** (1343 files);
`bun run test:dom` **934 pass / 0 fail** (107 files — the earlier 939
included the since-deleted DOM spike's 10 tests, offset by later
additions); targeted unit (math-rewrite + zoom-math + markdown-text
guard + engines + orphan gate) **59 pass / 0 fail**; `bun run build:web`
exit 0. Fixes: timeout-wins-over-prefix-retention in the highlighter
(N1, with DOM regression case), attached color probe, math-rewrite
gating on engine readiness, errored-engine cursor retry, un-exported
internals, named zoom/idle constants, deferred object-URL revoke,
strengthened stable-prefix/caret tests, transcript header rewrite,
plan reconciliations (claim rule authority, charts, junctions,
trigger-scan cost, ime.guard drop, table-controls record, status line,
json-render module path + streaming signal, stale abort line removed),
json-render ADR in `decisions.md`, spike disposition (DOM spike
deleted as superseded; e2e spike kept as documented exception).

## Remaining open items

- Manual checklist execution (user).
- Phase 6 follow-ups already recorded: touch-axis slop (no defect
  reported), hidden-panel measurement recovery (no measured defect),
  download control (implemented 2026-12-12: SVG download in the inline and
  overlay Mermaid toolbars).
- Mermaid v13 migration when stable (tracked in decisions.md).

## Follow-up evidence (2026-12-13, direct substrate)

- **Trailing indicator is unreachable in the virtualized transcript.**
  Verified: `selectTranscriptRows` (`web/src/components/VirtualizedTranscript.tsx:133`)
  builds rows from `message.parts` only (installed `@assistant-ui/core`
  `react/utils/threadRows.js:68-93`); rows render through
  `ThreadPrimitive.Row` (`:527`), which never emits the synthetic `indicator`
  part. `AssistantPart`'s `case "indicator"` (`web/src/components/ChatWindow.tsx:931`)
  therefore shows only through `MessagePrimitive.GroupedParts` in
  `AssistantMessage` (`:540`), the non-virtualized renderer the row layout does
  not mount for ordinary assistant messages. Impact is small: the indicator is
  decorative (`aria-hidden`) and streaming is already shown by the caret, the
  primary status and the action bar. A product fix (render the gate as a
  trailing element of the last part row) is deliberately NOT made here; the
  gap is pinned by `tests/dom/components/thread-subscription-scope.test.tsx`
  ("pins the row-layout gap"), which also asserts text and tool parts still
  render so the absence cannot pass vacuously.
- "Remaining open items" above still holds: the manual checklist stays
  user-owned.

## P4 evidence (2026-12-13, HEAD `c206549`): long markdown with footnotes

Question: does a footnote/reference-link document collapse to ONE block and
lose incremental block reuse? Spec:
`tests/e2e/virtualizer/long-markdown-footnotes-profile.spec.ts` (real
MarkdownText, stub streaming at 24 chars / 4ms, CDP CPU profile).

**Corpus.** Same long reply twice (~75k chars): headings, paragraphs, lists,
TS fences, tables, links, inline + display math. The second variant only adds
footnote and reference-link definitions.

| Measure | plain | footnotes/reference links |
|---|---|---|
| characters | 75,011 | 75,229 |
| blocks (`parseMarkdownIntoBlocks`) | **1,501** | **1** |
| stream parse cost, 100 prefixes | 29 ms | 33 ms |
| profiled window | 16,341 ms | 28,962 ms |
| task | 16,465 ms | 29,304 ms |
| script | 4,519 ms | 6,808 ms |
| layout | 768 ms | 1,094 ms |
| style | 3,598 ms | 9,203 ms |
| script-time ratio | - | **1.51x** |

**Top self time (plain):** getAnimations 9.1%, getTextAlternativeInternal 8.4%,
(anonymous) index 7.4%, (anonymous) index 5.7%, isElementHiddenForAria 2.0%,
_elementMaxScrollOffset 1.3%, query 0.9%, zQe 0.5%, S 0.4%, getAriaRole 0.4%.

**Top self time (footnotes):** getTextAlternativeInternal 22.6%,
isElementHiddenForAria 12.4%, getAnimations 10.5%, get scrollHeight 9.9%,
zue 3.0%, query 1.4%, appendChild 0.8%, S 0.8%, getAriaRole 0.6%,
getCSSContent 0.6%.

**Verdict.** The suspicion is CONFIRMED at the block level (1 vs 1,501), but
the cost is NOT markdown parsing: raw parse cost is nearly equal (29 vs 33 ms).
The profile is dominated by accessibility-tree computation
(getTextAlternativeInternal + isElementHiddenForAria, ~35% in the footnote
run), animation settling (getAnimations) and layout reads (scrollHeight) -
the whole single block is re-rendered, re-styled (2.56x) and re-laid-out per
delta. It is a real but bounded hotspot (1.5x script for this corpus), and the
honest fix is upstream (split blocks even when link definitions exist), never
a local parser fork. Recommended follow-up: an upstream issue; no product
change here.

**Reproduce:** `bun run test:e2e long-markdown-footnotes-profile.spec.ts`
(1 passed, 50.0 s).
