# Phase 7 Manual Flow Checklist — PENDING USER

Status: **PENDING USER** — automated gates are green (`bun run verify`
exit 0, targeted e2e green); the items below need a human at the real
app (desktop Tauri build preferred). Check each box, note failures with
the exact prompt used.

## Setup

- [ ] Launch the desktop app (`bunx tauri dev` from repo root, or the
      packaged build). Confirm the chat opens with no console errors
      about missing chunks (engines load lazily — first fence/math/
      diagram may take a moment, then render).

## Streaming reply (one prompt exercising everything)

Ask the model (or paste via a provider that streams) for a reply
containing ALL of: a table, a task list (`- [ ]`), a fenced TS block, a
diff fence, a mermaid flowchart, a gantt chart, a mindmap, inline math
(`$x^2$`), display math (`$$...$$`), and an incomplete-markdown tail
(e.g. end mid-bold). Verify while it streams AND after it settles:

- [ ] Table renders with header styling; horizontal scroll if narrow.
- [ ] Task list checkboxes render; text readable.
- [ ] TS fence: language label + Copy button; syntax colors in light
      mode; switch to dark mode — token colors flip (no light-on-dark
      washout); Copy returns the FULL fence text.
- [ ] Diff fence: green/red rows via the diff viewer; empty/invalid
      diff shows the "no diff content" empty state, not a crash.
- [ ] Mermaid flowchart: diagram renders (not code); Expand button
      (hover, top-right) opens fullscreen overlay; wheel zooms around
      pointer; drag pans; toolbar zoom in/out/reset work; Copy source
      copies the fence text; Escape closes and focus returns.
- [ ] Gantt + mindmap diagrams render (native engine, no ASCII fallback).
- [ ] Math: `$x^2$` inline renders; `$$...$$` display renders centered;
      currency like `$9.99` in prose stays literal text.
- [ ] Incomplete tail: no stray `**`/closers appear after settling;
      caret visible while streaming, gone after settle; no caret
      inside an unfinished fence.
- [ ] Streaming feel: words reveal smoothly (no typewriter lag, no
      whole-message reflow jumps); scrolling up mid-stream stays put
      (no yank to bottom); scrolling back to bottom resumes following.

## Appearance settings

- [ ] Settings → Typography: change code font family/size/weight —
      chat code blocks update live; Code word wrap toggle wraps long
      lines visually (copy still returns unwrapped source).
- [ ] Light → dark → custom palette: code tokens, diagrams (theme
      flips), and math all follow; no stale light diagram after theme
      switch (diagram re-renders in the new theme).

## Links (Tauri runtime row — the one automated suites cannot prove)

- [ ] `https://` link: click opens in the system browser (not in-app
      navigation away from chat).
- [ ] `mailto:` link: opens the mail client.
- [ ] Middle-click on https: opens in a new browser tab/window.
- [ ] `http://` link: does nothing (blocked, no navigation).
- [ ] Relative link (`/path`): does nothing.
- [ ] `#anchor` link: plain in-page behavior, app does not navigate away.

## Regression spot-checks

- [ ] Oversized fence (paste a >2000-line block): truncated marker
      shows "N more lines not shown"; Copy still returns everything.
- [ ] Reasoning/thinking block streams and settles cleanly.
- [ ] Two chats streaming concurrently (if multi-tab available): both
      render correctly (shared parse cache does not corrupt either).
