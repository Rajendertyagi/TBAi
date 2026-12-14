# GenUI Phase 1 evidence and corrected exit-criterion report

Phase 1 commit: `b904a97` (`feat(genui): phase 1 catalog, registry and
shadcn foundation`), base `7df5719`. Recorded 2026-12-13 after the
independent audit.

## Corrected exit criteria (the earlier report overstated two)

| Criterion (plan Phase 1) | Claimed | Corrected verdict | Evidence |
|---|---|---|---|
| Full catalog passes schema validation | PASS | **PASS** | Catalog built and prompt generated for all 36 components. |
| ...with an `example` on every definition | PASS | **PARTIAL - OPEN** | Upstream `shadcnComponentDefinitions` ship examples for only 12/36. Task 7 remains open; not suppressed. |
| Full registry renders fixture specs | PASS | **PARTIAL** | All 36 entries exist and are name-synced (`registry.test.tsx` 36 = 36), but the fixture renders only 3 implementations (Card/Text/Badge). |
| Full shadcn set selectable by the model prompt | PASS | **PASS** | `catalog.test.ts` asserts every one of the 36 names appears in `GENUI_INSTRUCTIONS`. |
| Component gallery passes theme/layout tests incl. narrow-pane container queries | PARTIAL | **PARTIAL** | Structural fixture render only; no browser gallery and no container-query test yet. |

## Round-8 addendum tasks - deferred, recorded

These are in the plan's Phase 1 addendum but are not in `b904a97`; they are
deferred deliberately to the phase that owns their files:

- Prop-alias normalizer + unknown-prop Raw-view diagnostics + catalog
  examples -> **Phase 2** (parser, `parseSpec.ts`).
- Narrow-pane hardening (`min-w-0`, `@container` grid collapse, hide empty
  shells while streaming) -> **Phase 3** (surface, `GenUIFence.tsx`).
- Structured-props prompt rule -> **Phase 2** (prompt delivery).

## Audit findings recorded (all resolved)

- `GuardedLink` intercepts `click` but not middle-click (`auxclick`),
  unlike D6's `MarkdownLink`. **RESOLVED** in `6729761`; the follow-up round
  split the test so each half can fail on its own (click(1) opens nothing,
  auxclick(1) opens once and prevents default - both observed red against
  the pre-fix code).
- The ADR promises a zero-React source-guard test that does not exist yet.
  **RESOLVED** in `6729761` (`tests/unit/web/genui/zero-react-guard.test.ts`,
  proven to fail with a temporary React import).
- `@shared/*` runtime resolution in Bun tests is implied (979 DOM pass)
  but not directly proven. **RESOLVED**: the mapping itself pre-existed at
  `267930f` (added with Phase 1 in `tests/tsconfig.json`); what was missing
  was a test importing through it - `tests/dom/genui/registry.test.tsx` does.
- The reported entry gzip (833.82 kB) was measured on the working tree
  with later-phase code; at `b904a97` nothing imports the registry -
  **see the correction below** (the `@source` CSS cost is not zero).
- `genUiComponentPropNames` assumes every definition's props is a
  ZodObject (true today, fragile for future TBAi definitions). **RESOLVED**
  in `6729761` via the defensive `propNamesOf`.
- Duplicate `normalizeImageHosts` in `urlPolicy.ts` and `config/markdown.ts`:
  **RESOLVED (Phase 2 carry-over)**. Both copies were COMMITTED (the earlier
  "uncommitted config" rationale was false), and their contracts diverged -
  config threw on a scheme/path but kept case, the GenUI copy lowercased and
  never threw. Now one owner: `config/markdown.ts` normalizes (trim, lowercase,
  drop empties, throw on scheme/path) and `urlPolicy.ts` imports it.
- Whitespace-only URL values: **RESOLVED** - upstream branches on truthiness,
  so `src="   "` would render an `img`. The wrappers now rewrite a
  whitespace-only value to `""` before delegating, and a DOM case asserts the
  placeholder / initials / anchor behavior.

## Gates (real numbers, from the Phase 1 job)

- `bun run typecheck` - exit 0
- `bun run lint` / `format:check` - fail only on the uncommitted
  later-phase `tests/dom/genui/genui-surface.test.tsx`; every committed
  file passes (auditor re-ran Biome on the six committed files: clean)
- `bun run test:locations` - exit 0
- `bun run test:dom` - **979 pass / 0 fail**, 115 files (excluding the
  uncommitted later-phase file)
- `bun run build:web` - exit 0; GenUI stack in async chunk
  `GenUIFence-CO1OMH7f.js` (232,944 B), not the entry

## Scope note

The working tree still holds the uncommitted Phase 2/3 work from the
interrupted bundled run (GenUIFence, parseSpec, stateStore, types,
identity, context, streamdownGenUI, renderer registration, reasoning
wiring, markdown caps and their tests). It was left untouched.

## Correction (2026-12-13, after the optimization/durability audit)

- **"This commit's bundle impact should be zero" is wrong.** The Tailwind
  `@source` globs for `@json-render/shadcn` are unconditional: the scanner
  generates the package's utilities whether or not any JS imports the registry.
  Measured cost: CSS **457.60 -> 481.92 kB** raw, **76.99 -> 80.80 kB** gzip
  (~24 kB / ~3.8 kB gzip), while the entry JS gzip is essentially unchanged
  (832.34 -> 832.49 kB). The CSS cost is the price of the shadcn vocabulary and
  is paid at first render, not at first GenUI fence.
- **The 232,944 B `GenUIFence-CO1OMH7f.js` chunk figure is not this commit's.**
  It was measured on the working tree, which contains uncommitted Phase 2/3
  code. At `b904a97` nothing imports the registry, so the committed build has
  no GenUI chunk at all.
- **Resolved since:** `@shared/*` runtime resolution is directly exercised -
  `tests/dom/genui/registry.test.tsx` imports the registry through it
  (13 pass / 0 fail). The mapping itself pre-existed at `267930f`; the gap
  was a test, not the alias.

## Real-browser gallery (2026-12-14, `genui-gallery.spec.ts`)

The component-gallery visual gap is now covered in Chromium against the real app
(`bun run test:e2e genui-gallery.spec.ts`: **1 passed**, 4.9 s), seeding a `spec`
fence with the shadcn display catalog (Card, Stack, Grid, Table, Progress).

Measured (console line from the passing run):

- theme: the surface's computed colour CHANGES when `.dark` is applied -> `themeChanged=true`;
  a custom palette is verified by the 2026-12-14 gallery case below (`caffeine`, measured colours).
- Grid tracks: **wide viewport = 2**, **narrow (420 px) = 1** - the container query collapses it.
- Progress: **47 px / 47 px** of its container (full width).
- Table: wrapper **scrollWidth 5678 / clientWidth 45**, computed `overflow-x: auto` - it scrolls.
- Page overflow: `document.scrollWidth <= innerWidth` -> **false for overflow**.
- Surface width measured: **118 px** at a 420 px viewport (the chat column itself is narrow).

Root cause found while getting there: the Table fixture used object columns/rows,
but `@json-render/shadcn` declares `columns: string[]` and `rows: string[][]`
(read from the installed `catalog.d.ts`) - so the Table never rendered. The
fixture was corrected; no product CSS needed changing.


## Custom palette in the browser gallery (2026-12-14)

`tests/e2e/genui-gallery.spec.ts` now applies a REAL generated palette through
the app's own mechanism (`html[data-tbai-theme="caffeine"]`, the THEME_ATTRIBUTE
from `theme-dom.ts`; id read from `web/src/styles/themes.css`) and restores it
afterwards. Measured on the GenUI surface in Chromium:

- default light: surface `color: oklch(0.1408 0.0044 285.8)`, root `--background: oklch(100% 0 0)`
- caffeine: surface `color: oklch(0.2435 0 0)`, root `--background: oklch(98.21% 0 0)`

Both the surface colour and the root token change, so the GenUI surface follows
the selected palette. `bun run test:e2e genui-gallery.spec.ts`: 3 passed.
