# GenUI Phase 2 evidence

Date: 2026-12-13. Branch `ui-foundation-upgrade`.
Phase 2 commits: `2dd9d97` (on-demand guidance: Direct toggle + OpenCode skill),
`47b4877` (spec fence renderer, forgiving parser, reasoning gate), and the fix
round that adds this file. Plan:
`docs/2026-12-13-TBAi-json-render-genui-implementation-plan.md` §10 Phase 2.
Prior evidence: `docs/genui-phase-0-evidence.md`, `docs/genui-phase-1-evidence.md`.

## What Phase 2 delivered

- **Carrier:** `spec` / `ui-spec` registered in `STREAMDOWN_RENDERERS` through the
  lazy `streamdownGenUI` wrapper (dynamic import, error state with Retry, never an
  empty block). `json` / `jsonl` stay ordinary code.
- **Parser:** `parseSpec.ts` - JSONL patches through the official SpecStream
  compiler (append-only deltas always go to the existing compiler; non-append
  text resets and replays), flat / nested / bare-elements JSON, the
  `empty | ready | invalid` union with last-good retention, pre-parse caps,
  monotonic last-valid props, display-only salvage, the five prop aliases and
  unknown-prop diagnostics.
- **Fence (Phase 2 scope):** `GenUIFence.tsx` renders the spec through
  `JSONUIProvider` + `Renderer` seeded from `spec.state`, batches to one render
  per frame, shows the raw view on parse failure and "Building UI..." while
  streaming, and runs the non-blocking settle pass. The `knownTypes` claim-rule
  set is the catalog's component names.
- **Reasoning:** `reasoning.aui.tsx` provides the reasoning context; a spec fence
  there renders plain code.
- **Guidance delivery:** `genui` request flag -> Layer A via
  `composeLayerAInstructions` (only when the Direct toggle is on; zero bytes when
  off) and the `.opencode/skills/genui/SKILL.md` skill for Code mode.
- **Identity:** fence start index in the message text; a fence text that appears
  twice falls back to raw code.

## Gates (real numbers)

- `bun run typecheck` - exit 0
- `bun run lint` - exit 0
- `bun run format:check` - exit 0
- `bun run test:locations` - exit 0
- `bun run test:dom` - 993 pass / 0 fail, 116 files (on the Phase 2 tree)
- Targeted unit (`tests/unit/web/genui` + Layer A) - 67 pass / 0 fail, 9 files
- `bun run build:web` - exit 0; entry gzip 833.95 kB; startup-chunk assertion:
  the entry chunk contains no GenUI marker, the stack is in the async
  `GenUIFence-*.js` chunk (230,733 B)

## Test matrix: covered vs remaining

Covered: parser formats and streaming partials, last-good on a later failure,
caps (oversized source, too many elements), alias normalization, unknown-prop
warnings, monotonic props, salvage rules, known-type claim rule; fence renders a
spec, does not claim json, reasoning plain code; identity and URL policy; skill
staleness; Layer A on/off.

Remaining (recorded, not yet covered):
- fence-level caps -> raw view (parser caps are covered; the fence's raw
  fallback for an oversized source has no DOM case);
- identical-fence fallback at the fence level (the identity helper is covered);
- settle warnings rendering (`[data-genui-settle-warnings]`) after a
  running -> complete transition;
- toolbar actions (UI/Raw, Copy, Reset) - Phase 3 scope.

## Notes

- JSONL comment lines are NOT supported: §7.5 says JSONL has no comment syntax
  and not to invent it. Blank lines are ignored.
- The Direct toggle only affects Direct Chat. In Code/OpenCode mode the toggle
  is a no-op by design - the OpenCode skill is the delivery path there.
- Toolbar, error-boundary UX and the per-block LRU remain Phase 3.
