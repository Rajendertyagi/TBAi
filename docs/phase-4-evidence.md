# Phase 4 Evidence — Streamdown Migration (Native Mermaid)

Date: 2026-12-12. Worktree: `D:\Temp\tbai-streamdown`, branch
`streamdown-migration`. Plan: `docs/2026-12-11-streamdown-migration-plan.md`
(Phase 4 section). Prior: `docs/phase-0-evidence.md` …
`docs/phase-3-evidence.md`.

## Carry-over (committed first, `437fc6b`)

- KaTeX font count corrected to **59** (19 woff2 + 20 woff + 20 ttf;
  the earlier 61 included the JS/CSS bundles).
- Loader-recovery test header aligned with its honest describe label
  (behavior-level engine-access recovery, not promise-cache proof).
- Math literal DOM case made independently non-vacuous: a tight `$x^2$`
  control in the same mount must render exactly one `.katex`.

## Implementation

`streamdownMermaid.tsx` upgraded from the Phase 1 minimal renderer:

- Lazy `@streamdown/mermaid` singleton via the loader;
  `getMermaid(config)` called inside the queued task with config
  captured per render; serialized queue (rejection resumes, never
  poisons); counter-based sanitized ids; lineage guard drops stale
  results (Phase 1 fix-round guards retained).
- **Width-based zoom** (new pure `mermaidZoomMath.ts`): content host
  width scales (`fitWidth × scale`, rounded px), pan is a plain
  translate (no transition/will-change, no `transform: scale()` on the
  SVG). Ported UX from the old `MermaidZoom`: expand trigger, portal
  dialog with Escape close, Tab focus trap, body scroll lock, focus
  restore, zoom in/out/reset toolbar, wheel zoom around the pointer via
  a non-passive native listener, drag pan with pointer capture,
  fit-to-width default, clamped scale [0.5, 4] and clamped pan offsets.
- **Near-viewport gating:** IntersectionObserver with
  `MERMAID_VIEWPORT_MARGIN_PX = 600`; no render enqueued while
  off-screen or while the fence is incomplete.
- **Theme subscription:** MutationObserver on `<html>` (`class` +
  `data-tbai-theme`) combined with the interface-font store via
  `useSyncExternalStore`; config built from computed CSS vars
  (`--background`, `--muted`, `--foreground`, `--muted-foreground`,
  `--card`, `--font-sans`). Pinned defaults: `securityLevel: "strict"`,
  `suppressErrorRendering: true`, `startOnLoad: false`, theme
  `dark`/`default` by effective mode.
- **Stale SVG retained** on theme-switch re-render failure (small
  "could not be updated" note; error card only when no diagram exists).
- **Controls (D4):** copy-source added to the overlay toolbar
  (clipboard hook, check feedback); fullscreen is the existing overlay
  dialog (ported). Download deliberately NOT implemented at first: no
  existing download UX/precedent in chat and SVG blob download is a new
  surface. **Updated 2026-12-12 (user request):** SVG download added to
  both the inline toolbar and the overlay, together with an
  always-visible inline toolbar (zoom out / percent / zoom in / reset /
  download / copy source / expand) and width-based inline zoom. DOM test
  covers controls, zoom percentages, reset and the download blob.
- **Old path deleted:** `mermaid-diagram.tsx`,
  `mermaid-diagram.aui.tsx`, `mermaid-source.tsx` and
  `tests/unit/web/components/mermaid-source.test.ts` removed (only
  consumers were the retired chain itself; `beautiful-mermaid` package
  removal from `package.json` remains Phase 5). Inline container keeps
  `data-slot="mermaid-diagram"` and the error card keeps
  `data-slot="mermaid-fallback"` for e2e compatibility.
- **E2E spec adapted** (`mermaid-diagram.spec.ts`): native-engine
  semantics (`graph TD;` accepted without normaliser), fallback
  assertions updated to error card + Retry. Not run in Phase 4
  verification (e2e suite is Phase 5/7 scope); selectors preserved.

## Verification (real exit codes)

- `bun run typecheck` **exit 0**; `bun run lint` **exit 0** (1344 files);
  `bun run build:web` **exit 0**; `bun run test:dom` **933 pass / 0 fail**
  (107 files).
- New/updated tests: zoom math unit (clamp/anchor/pan/rounding);
  mermaid DOM additions — theme subscription re-render with pinned
  config assertions, IntersectionObserver gating (no render until
  intersecting), stale-SVG retention on theme-switch failure. Existing
  Phase 1 guards (incomplete/superseded/error/retry) still pass.
- `ime.guard` comment updated to the new file (Escape/focus-trap
  behavior preserved verbatim from the old overlay).

## Open issues

- Phase 5: remove `beautiful-mermaid` dependency, delete
  `shiki-highlighter.tsx` after TypographyPage migration, remaining
  e2e/doc inventory updates.
- Download control deferred (rationale above); revisit only with a
  concrete user need.
