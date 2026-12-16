# Mermaid close-out plan (2026-12-16)

Status: REV 3 - second audit's findings folded in; awaiting re-audit.
Stay on `@streamdown/mermaid` / `mermaid@11.17.2` (no `beautiful-mermaid`
switch), no regex mutation of Mermaid source, no GenUI prompt changes.

## Scope

All in `web/src/components/assistant-ui/elements/streamdownMermaid.tsx`
(`buildMermaidConfig` line 214, `normalizeColorValue` line 200, inline scale
container ~829-841, overlay ~865-873, error card ~503-527) plus its tests.

### 1. Theming and Gantt contrast

- `theme: "base"` for every diagram, `darkMode: effectiveDark` at top level
  (typed in MermaidConfig) AND in `themeVariables` (defensive).
- **`normalizeColorValue` contract (full):** parse the probe's computed color
  into channels; `alpha === 1` -> lowercase `#rrggbb` (two-digit channels,
  rounded); `0 <= alpha < 1` -> `rgba(r,g,b,a)` (alpha never dropped,
  including alpha 0); invalid/empty/unparseable (or a NaN alpha) -> `""`
  (the current drop behavior); `oklch(...)` is never passed through
  (unchanged invariant).
- **Token -> mermaid variable mapping** (initial table; the live gate confirms
  it). Only tokens present in BOTH `globals.css` and `themes.css`.
  Core:
  `background <- --background`, `mainBkg <- --card`,
  `primaryColor <- --muted`, `secondaryColor <- --card`,
  `tertiaryColor <- --muted`, `primaryTextColor <- --foreground`,
  `textColor <- --foreground`, `primaryBorderColor <- --border`,
  `lineColor <- --muted-foreground`.
  Gantt (contrast-safe strategy: ONE text color on muted fills, state
  carried by borders - mermaid 11.17.2 exposes several text variables
  (`taskTextColor`, `taskTextOutsideColor`, `taskTextLightColor`,
  `taskTextDarkColor`) whose per-state usage is not documented, so a
  single guaranteed-readable pairing is chosen instead of guessing):
  `sectionBkgColor <- --muted`, `altSectionBkgColor <- --background`,
  `sectionBkgColor2 <- --card`, `gridColor <- --border`,
  `todayLineColor <- --link`,
  `taskBkgColor <- --muted`, `taskBorderColor <- --border`,
  `activeTaskBkgColor <- --muted`, `activeTaskBorderColor <- --primary`,
  `doneTaskBkgColor <- --muted`, `doneTaskBorderColor <- --success`,
  `critBkgColor <- --muted`, `critBorderColor <- --destructive`,
  `milestoneColor <- --primary` (if the variable exists),
  `taskTextColor`, `taskTextOutsideColor`, `taskTextLightColor`,
  `taskTextDarkColor` all `<- --foreground`.
  The live gate MEASURES fill/text contrast per state; colorful fills may be
  promoted afterwards only with a paired text color.
- `--chart-1`/`--chart-2` are dropped (present in `themes.css` only).
- **Regression surfaces are explicit:** switching to `base` changes EVERY
  diagram. `sequence`, `mindmap` and `flowchart` are regression scope, not
  only Gantt.

### 2. Gantt readability and sizing (includes a required CSS fix)

- `gantt: { useMaxWidth: false, barHeight: 28, barGap: 6, topPadding: 50,
  leftPadding: 110, fontSize: 13, sectionFontSize: 13, titleTopMargin: 20 }`
  nested under `gantt`.
- **Required fix, not a check:** the inline scale container's
  `[&_svg]:max-w-full` DOES clamp a natural-width SVG (`useMaxWidth: false`
  emits an explicit width), which would defeat horizontal scrolling. Drop the
  max-width clamp on the inline container (keep `h-auto`); mermaid's default
  diagrams already emit `width: 100%`, and zoom >100% is meant to scroll.
  Expected behavior: at 100% zoom a wide Gantt keeps its natural SVG width
  and `.aui-mermaid-diagram` scrolls horizontally; zoom/reset and the
  fullscreen overlay (separate `[&_svg]:w-full` + explicit content width)
  keep working - assert the overlay path is unchanged.

### 3. Error card copy

- Keep strict rendering, `Retry`, `Source`.
- **Classification rules:** Gantt-crash hint when the engine message matches
  `/reading 'type'/` AND the trimmed source starts with `gantt`; generic
  syntax hint when the message matches `/parse|syntax|expecting|invalid/i`;
  otherwise the raw message only. No hint for unrelated `type` errors.
- **UI structure:** when a hint applies: summary line (`role="alert"`) + raw
  engine error (muted small text) + `Retry` + `Source`. When NO hint applies:
  the raw engine error is the single `role="alert"` line (current shape) +
  `Retry` + `Source`.

## Verification before sign-off

1. **Update existing tests** (they intentionally change):
   `tests/dom/components/streamdown-mermaid.test.tsx` asserts theme
   `default`/`dark` (307, 315) and accepts only `undefined|rgb()/rgba()` for
   normalized colors (289) - both must be updated to the new contract.
2. New tests: opaque `rgb()` -> `#rrggbb`; translucent `rgba()` preserved
   (alpha not dropped, alpha 0 not black); invalid -> omitted; `darkMode`
   top-level (+ themeVariables); `theme === "base"` in both modes; nested
   Gantt config values; Gantt hint only for the matching case and not for
   other errors; a wide-Gantt case asserting what jsdom CAN prove - the
   inline scale container no longer carries `max-w-full` and the SVG keeps
   its natural width attribute (real horizontal overflow is confirmed in the
   live-browser gate, not in jsdom).
3. `bun run verify` - every gate green (focused DOM file first for fast
   feedback).
4. **Mandatory live-browser check** at `http://localhost:3015`, dark AND
   light: `mindmap`, `flowchart`, `sequence`, multi-section `gantt`
   (`active`, `done`, `crit`, `milestone`, `after` chains). Method: query the
   rendered SVG task/rect/text nodes, read computed `fill`/`font-size`, and
   confirm the four Gantt bar states differ and are legible (fill/text
   contrast measured per state), that flowchart/sequence/mindmap nodes and
   sections stay distinguishable, that there are zero stuck skeletons and
   zero console errors, and that a wide Gantt overflows horizontally at
   100% zoom.
5. Commit scoped to the touched renderer/test files - no unrelated untracked
   `tests/e2e/mermaid-*` files or modified docs.
