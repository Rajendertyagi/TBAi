# Phase 3 Evidence — Streamdown Migration (Math)

Date: 2026-12-12. Worktree: `D:\Temp\tbai-streamdown`, branch
`streamdown-migration`. Plan: `docs/2026-12-11-streamdown-migration-plan.md`
(Phase 3 section). Prior: `docs/phase-0-evidence.md`,
`docs/phase-1-evidence.md`, `docs/phase-2-evidence.md`.

## Carry-over (committed first, `87780a5`)

- Mermaid recovery test relabelled honestly: it proves a failing first
  `getMermaid()` access surfaces and the next attempt succeeds — NOT the
  `loadMermaidPlugin` promise-cache clearing line (bun `mock.module`
  cannot simulate fail-then-succeed imports; verified empirically).
- `appearance-scaling.spec.ts` selectors reverted to
  `.aui-shiki-base pre.shiki` (TypographyPage still renders the old
  highlighter until Phase 5); `code-fence-budget.spec.ts` keeps its
  Phase 2 `.aui-code-block .line` update.

## Implementation

- **Rewrite plugin** (`streamdownMathRewrite.ts`, module-scope stable
  identity): remark transformer constructing `inlineMath`/`math` nodes
  with exact `mdast-util-math` shapes (display: `hName:"pre"`, inner
  `code` with `language-math math-display`, `meta:null`; inline:
  `hName:"code"` + `hProperties` + `hChildren`; values trimmed of
  leading/trailing line endings). Visits text nodes excluding
  `code`/`inlineCode`/`html` parents (hand-rolled walker, no new deps).
  `\[...\]` → display math under flow parents (sole-paragraph case
  replaces the paragraph), `inlineMath` in phrasing context;
  `\(...\)` → inlineMath; tight `$...$` → inlineMath per plan rules
  (opener/closer neighbours, inner non-empty/no-`$`/no-ws/no-newline,
  TeX signal). Detection runs in SOURCE space via `file.value` +
  `node.position` offsets with the lockstep walk (escape 2→1, entity
  N→1, else 1:1; escaped `\$` consumed inside escape units implements
  backslash parity; multi-char/unknown entity or any length mismatch
  skips the node). Idempotent by construction.
- **Composition:** `remarkPlugins={[...Object.values(defaultRemarkPlugins), mathRewritePlugin]}`
  in `markdown-text.tsx` — defaults never replaced (GFM preserved,
  proven by table test). Wrapper forwards `remarkPlugins`; ordering vs
  the math plugin's parse extensions is irrelevant (transformer runs
  after parse).
- **KaTeX CSS:** already loads with the math engine via the loader
  (Phase 1); verified no duplicate in `globals.css`.
- **Fonts verified in packaged build:** `bun run build:web` exit 0;
  59 KaTeX font assets emitted (19 woff2 + 20 woff + 20 ttf; corrected
  from an initial 61 count that included the katex JS/CSS bundles),
  CSS `url()` rewritten to hashed `/assets/KaTeX_*` paths.

## Verification (real exit codes)

- `bun run typecheck` **exit 0**; `bun run lint` **exit 0**;
  `bun run build:web` **exit 0**; `bun run test:dom` **930 pass / 0 fail**
  (107 files).
- Unit (`streamdown-math-rewrite.test.ts`): **10 pass** — exact node
  shapes, single-backslash `\(...\)` source-space detection, sole-
  paragraph display vs phrasing inline, all literal cases
  (`$9.99`, `$HOME`, `$1`, `$5 and $7`, `$ x $`, `\$`, `\$x$`, `$$x$`),
  entity-encoded dollar limitation, named-entity skip, parent masking,
  idempotence.
- DOM (`streamdown-math.test.tsx`): **9 pass** — literals stay literal
  (zero `.katex`), tight/line-start dollars render, fence + inline-code
  dollars untouched, `\(...\)` inline (no display wrapper),
  sole-paragraph `\[...\]` display, phrasing `\[...\]` inline, native
  block `$$...$$` display, GFM table renders.

## Open issues

- Entity-encoded dollars (`&#36;`) remain a recorded limitation (plan).
- Named entities conservatively skip the whole text node (safe fallback;
  revisit only with evidence of real-world need).
