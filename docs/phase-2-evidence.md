# Phase 2 Evidence — Streamdown Migration (Code Fences)

Date: 2026-12-12. Worktree: `D:\Temp\tbai-streamdown`, branch
`streamdown-migration`. Plan: `docs/2026-12-11-streamdown-migration-plan.md`
(Phase 2 section). Prior: `docs/phase-0-evidence.md`,
`docs/phase-1-evidence.md`.

## Carry-over polish (committed first, `e968d9a`)

- Mermaid `latestCodeRef` assignment moved from render into
  `useLayoutEffect` (concurrent-render discard hazard closed).
- `aria-busy` corrected: true while incomplete AND while loading;
  removed only when the skeleton branch is replaced (ready/error).
- Trigger-cursor cost note recorded (O(delta) claim approximate —
  `startsWith` is O(prev)); no code change, plan text untouched.
- `modulePreload` DECISION recorded in `phase-1-evidence.md`: keep
  Vite's default polyfill; revisit only if the webview matrix proves
  native support.
- Tests added (`streamdown-loader-recovery.test.tsx`): warmup refcount
  sharing (one shared listener set, removed after last unmount) and
  mermaid recovery. Note: bun's `mock.module` cannot simulate a
  fail-then-succeed dynamic import (failed factories cache an empty
  namespace; throwing getters escape synchronously during linking —
  both verified empirically), so import-rejection recovery is proven at
  the behavior level (failing first engine access → next attempt
  succeeds, rejection not replayed) plus the renderer's Retry path.

## Phase 2 changes

- **Pure bound extracted:** `boundCodeFence` + `BoundedCodeFence` moved
  from `code-budget.tsx` to new pure module
  `web/src/components/assistant-ui/elements/codeFenceBudget.ts`
  (imports only `toolsConfig` + `lib/text-budget`; no `react-shiki`).
  `streamdownSyntaxHighlighter.tsx` imports it from there.
- **`BoundedSyntaxHighlighter` retired:** `code-budget.tsx` deleted
  (its only production consumer was ChatWindow's `HighlightingSyntax`).
  Its `.aui` wrapper `shiki-highlighter.aui.tsx` also deleted (zero
  inbound references after the move; orphan gate caught it). The base
  `shiki-highlighter.tsx` remains for the TypographyPage preview until
  Phase 5.
- **Diff ownership moved:** new `streamdownDiff.tsx`
  (`DiffSyntaxHighlighter`, existing `CodeDiff` stack + empty-state copy
  preserved verbatim) registered as `componentsByLanguage.diff` in
  `markdown-text.tsx`. `HighlightingSyntax` deleted from
  `ChatWindow.tsx` (with its now-unused imports); ChatWindow renders
  `<MarkdownText />` with no components override.
- **Tests rewritten:** `code-budget.test.tsx` — pure-bound tests kept
  (import from `codeFenceBudget.ts`); wiring guard adapted (bounded
  value reaches `plugin.highlight()` in `streamdownSyntaxHighlighter`;
  limits from shared config in `codeFenceBudget.ts`; no ChatWindow
  override remains; markdown-text owns diff + highlighter defaults).
  `typography.test.tsx` source path updated to the highlighter file.
  E2E selectors updated to new markup (`.aui-code-block .line`,
  `.aui-code-block pre`) in `code-fence-budget.spec.ts` and
  `appearance-scaling.spec.ts` (not run in Phase 2 verification).

## Verification (real exit codes)

- `bun run typecheck` **exit 0**; `bun run lint` **exit 0** (1344 files);
  `bun run build:web` **exit 0**.
- `bun run test:dom` **921 pass / 0 fail, exit 0** (106 files).
- Targeted unit (markdown-text guard + engines + orphan gate):
  **31 pass** orphan gate green after `.aui` deletion.
- Bundle: entry gzip **824,759 B** (was 891,916 B after Phase 1 fix
  round; baseline 763,629 B → **+8.0%**, inside the 10% threshold).
  The drop is the `react-shiki` chain leaving the entry via the
  `code-budget.tsx` deletion (entry contains no `react-shiki` marker).
  Final budget gate remains Phase 5 per plan amendment.

## Open issues

- Phase 5 still owns: `shiki-highlighter.tsx` deletion (after
  TypographyPage preview migration), `.aui-shiki-base` CSS selectors,
  remaining e2e selector updates beyond the two specs touched here.
  Note (Phase 3 carry-over): `appearance-scaling.spec.ts` selectors were
  reverted to `.aui-shiki-base pre.shiki` — TypographyPage still renders
  the old highlighter until Phase 5, so the Phase 2 `.aui-code-block pre`
  change was wrong for that spec. `code-fence-budget.spec.ts` keeps its
  `.aui-code-block .line` update (chat fences moved in Phase 2).
- Historical docs mentioning `code-budget.tsx`/`HighlightingSyntax`
  (typography plans, performance baseline, tool-ui-tracker) are dated
  records; inventory updates belong to Phase 5/7 doc work.
