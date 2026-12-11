# Phase 5 Evidence — Streamdown Migration (Removals + Final Gate)

Date: 2026-12-12. Worktree: `D:\Temp\tbai-streamdown`, branch
`streamdown-migration`. Plan: `docs/2026-12-11-streamdown-migration-plan.md`
(Phase 5 section). Prior: `docs/phase-0-evidence.md` …
`docs/phase-4-evidence.md`.

## Carry-over (committed first, `b123fba`)

- Zoom clamps against the POST-zoom content size (`fitWidth × newScale`,
  scaled height) in `zoomAroundPoint`.
- Resize while the overlay is open re-clamps pan after measurement.
- Drag pan starts only for the primary button.
- Retained SVG cleared when the `code` source changes (theme-switch
  re-renders with the same source still retain it). DOM + unit proofs
  added.

## Removals

- **Dependencies removed** from `web/package.json` (+ `bun install`,
  exit 0, 4 packages removed): `@assistant-ui/react-markdown` (direct
  0.14.24 pin), `remark-gfm`, `react-shiki`, `beautiful-mermaid`.
  Resolved tree verified: single transitive
  `@assistant-ui/react-markdown@0.14.27` (via `react-streamdown`),
  single `shiki@4.6.1` in lock (no duplicate majors), `remark-gfm`
  remains transitive via Streamdown only. Precision: `@assistant-ui/react-markdown`
  and `remark-gfm` remain TRANSITIVE dependencies; only the direct
  dependencies left the tree.
- **TypographyPage preview migrated:** plain `<pre class="aui-md-pre">`
  with code-font CSS vars (purpose is typography settings, not
  highlighting); heading relabelled "Code Block Preview (respects Code
  word wrap)"; `sampleCode` retained as preview text (still used).
- **`shiki-highlighter.tsx` deleted** (last consumer migrated).
  `shiki-highlighter.aui.tsx` was already deleted in Phase 2.
- **`globals.css`:** `.aui-shiki-base` selectors removed; code-font and
  code-wrap rules re-pointed at `.aui-code-block` / `.aui-md-pre`
  (already present); `.aui-md-*` rules kept.
- **Dead-code sweep:** `rg` over `web/src` for `react-shiki`,
  `beautiful-mermaid`, `BoundedSyntaxHighlighter`,
  `MermaidSyntaxHighlighter`, `shiki-highlighter`,
  `memoizeMarkdownComponents` → **zero hits**. `OmittedContent` now
  lives only in `lib/text-budget.ts` (+ its `codeFenceBudget` consumer);
  the deleted re-export has no remaining consumers.
  `no-orphan-modules` gate green.

## Test/doc inventory updates

- `tests/dom/appearance/typography.test.tsx`: `.aui-shiki-base`
  assertions → `.aui-code-block` (code-font + wrap rules).
- `tests/e2e/appearance-scaling.spec.ts`: `.aui-shiki-base pre.shiki`
  → `.aui-code-block pre` (9 sites; TypographyPage migrated, chat
  fences use new markup). `code-fence-budget.spec.ts` already updated
  in Phase 2 (full-copy assertion unchanged).
- `tests/e2e/virtualizer/renderer-cpu-profile.spec.ts`: `pre.shiki`
  locators → `.aui-code-block pre`; detector comments updated to the
  Streamdown highlighter. `tests/e2e/helpers/cpuProfile.ts`: naming
  comment updated (cosmetic).
- `docs/architecture.md`: elements tree + rendering/security bullets
  updated to Streamdown current behavior. `docs/tool-ui-tracker.md`:
  vendored/app-owned lists updated (deleted modules removed, counts
  corrected). Dated historical docs left as records.
- E2E specs above were updated but **not run** in Phase 5 verification
  (e2e execution is Phase 7 scope); selectors were verified against the
  new markup by inspection + DOM suite equivalents.

## FINAL bundle gate — PASS

`bun run build:web` exit 0. Entry chunk `index-*.js` gzip
**828,341 B (808.9 KiB)** vs Phase 0 baseline 763,629 B (745.7 KiB)
= **+8.47% ≤ 10% threshold**. Heavy engines in async chunks: KaTeX
engine in separate chunk (no `renderToString` in entry; separate CSS),
Mermaid per-diagram chunks, Shiki grammars split per language; no
`react-shiki` marker in entry. Single `shiki@4.6.1` in lock (no
duplicate majors). Note: no Vite manifest is emitted by this build —
the async-chunk proof is the `dist/web/assets` listing (chunk
names/sizes + entry-content greps), not a manifest.

## Verification (real exit codes)

- `bun run typecheck` **exit 0**; `bun run lint` **exit 0** (1343 files);
  `bun run build:web` **exit 0**.
- `bun run test:dom` **934 pass / 0 fail** (107 files).
- `bun run test` (unit + integration) **6165 pass / 88 skip / 0 fail**
  (492 files, 343.59s) — full suite run, not targeted-only.

### Skip inventory (88 reported skips, itemized)

Method: `rg` for `.skip(` / `skipIf` / `describe.skip` / `test.todo`
over `tests/unit` + `tests/integration`, plus the `test` script's
path-ignore patterns. Bun's 88 counts skipped test *cases* (a skipped
describe contributes all its cases); sites below are the gates.

| File | Gate | Reason |
|---|---|---|
| `tests/integration/opencode/opencode-runtime-auth.test.ts` (+10 sibling runtime suites: stub-provider-spike, session-idempotency-runtime, retry-runtime, retry-restart, restart-reconstruction-p0, ownership-runtime, native-compaction-conformance, database-compat, context-meter-runtime, compatibility-disposable-mutation, audit-b7-opencode) | `describeRuntime = runtimeTestsRequested() ? describe : describe.skip` | Real-binary runtime proofs; skipped unless `TBAI_OPENCODE_RUNTIME_TESTS=1` (headers state this) |
| `tests/integration/opencode/process-ownership.test.ts` (4 sites) | `it.skipIf(process.platform !== "win32")` | Windows job-object semantics; runs on this win32 host |
| `tests/integration/core/descendant-cleanup.test.ts` (1 site) | `it.skipIf(process.platform !== "win32")` | Windows kill-tree behavior; runs here |
| `tests/unit/services/browser.test.ts` (2 sites) | `it.skipIf(agentBrowserInstalled)` | Assertions hold only when the binary is absent |
| `tests/unit/opencode/registration.test.ts` (3 sites) | `it.skipIf(lanAddress === null)`, `it.skipIf(!symlinkAvailable)`, `it.skipIf(!directoryReparseAvailable)` | Environment capabilities (LAN address, symlink privilege, reparse points) |
| `tests/unit/web/opencode/opencodeFindings.quarantine.test.ts` | `test.todo` entries (promoted as fixed; guarded by `scripts/check-opencode-quarantine.ts`) | Known-defect regressions, quarantined by design |

Not counted in the 88 (excluded by the `test` script's
`--path-ignore-patterns`, run via dedicated scripts):
`shutdown-lifecycle.test.ts`, `startup-rollback.test.ts`,
`lifecycle-integration.test.ts`.

## Open issues

- Phase 6: streaming tuning + CPU-profile comparison vs Phase 0
  baseline (note: `renderer-cpu-profile` locators now target
  `.aui-code-block pre`; re-baseline numbers will differ by design).
- Phase 7: docs/decisions.md train-freeze entry, targeted e2e runs
  (mermaid-diagram, code-fence-budget, appearance-scaling,
  renderer-cpu-profile), manual streaming flow.
