# Pending work (TBAi) - status report, 2026-12-23

Branch: `ui-foundation-upgrade`. This file is a status snapshot only; the workspace plan stays authoritative in `docs/2026-12-20-project-workspace-phased-plan-v2.md`.

## CI / baseline

- R1a correction `d94f4c4`: GitHub run `51128632929` - **success**.
- R2a `38a76450` (top project context strip): GitHub run `51139236132` - **queued/in progress at the time of writing**; confirm its conclusion before treating R2a as CI-green.
- Typecheck, lint and format were green locally on the R2a tree (1,626 files); DOM workspace 62 pass / 0 fail; R2a e2e set (6 spec files) 31 tests passed.

## R1a - accepted by the owner

- Evidence: `docs/2026-12-21-r1a-feasibility-report.md`; slice plan `docs/2026-12-21-r1a-workspace-architecture-feasibility-slice-plan.md`.
- Real app hosts in 3 parked contexts (6 real Direct conversations): switch p95 ~32-35 ms, DOM 638 total, heap ~21 MB, idle page CPU 0.12% aggregate, server working set 100 MB; a real streamed turn completed while its context stayed hidden, same host node.
- Retained limitations (do not claim otherwise): per-context idle CPU is NOT measured - only the aggregate is reported; the 1% per-context row stays unverified.
- Mandatory R2b exit gates, subject to owner approval: Direct and OpenCode streaming across project-context switching, zero lost tokens, no remount.
- Mandatory for R6: dirty-document retention across context switches.

## R2a - delivered (pending CI confirmation)

- Top context strip: project names + one `Chats` entry (existing `foldersStore.selectedFolderId`; no new store), in the title strip that now starts at the sidebar's right edge; sidebar full height.
- Project click selects the context/scope and activates that project's most recent open chat, else the new-chat surface. `Chats` returns to the active standalone chat, falling back to the most recent open standalone.
- `LeftEdgeChrome` stays in the strip, so the sidebar toggle survives a collapsed sidebar. Interactive strip controls carry no `data-tauri-drag-region`.
- Deferred with owners:
  - **R2e**: draft broad-catch fallback fix + tests, and the backend idempotency-before-folder-validation reorder.
  - **R2h**: `useDisplayedWorkbenchScope` following the selected context as default displayed scope. It was implemented and reverted because it broke 10 pin/follow DOM tests owned by R2h (base 186 pass / 0 fail).

## Next

- R2b (scope-keyed Dockview per context + R2d consolidation of the lower chat strip into Dockview's tab bar) only after R2a CI is green and the owner approves.
- No R2+ product work while a mandatory gate is red or unclassified; no waiver exists.

## Named follow-ups (not absorbed into a slice)

- **Packaged Windows interaction verification is partially proven (native interaction now implemented, not yet mandatory).** Locally (2026-12-24): matching `msedgedriver` 159.0.4402.78 installed, packaged app rebuilt, and `bun run verify:packaged-origin` **PASS** in the real Tauri window (session, `http://app.localhost` origin, in-origin API 200, instance match, fonts). Native OS interaction stage (Win32 `SendInput`, reusing the same G1 WebDriver session/lifecycle) also **PASS** locally: drag-region located from DOM (no hardcoded coords), real drag moved window, real double-click maximized/restored, interactive control click changed state without moving window, `Ctrl+B` desktop shortcut toggled sidebar. Stage is recorded in G1 evidence but **non-mandatory** by default (`--require-native-interaction` to promote). Hardening applied before commit: never SendInput unless target window is foreground (fail instead), and try/finally releases mouse button/modifier keys on failure. Remaining: collect evidence across 3 Windows CI tauri runs, then promote to mandatory. Browser-mode evidence is not packaged proof.
- Recovery stub does not recognize OpenCode's checkpoint-update summary prompt.
- `EXPECTED_OPENCODE_VERSION = "2.2.6"` in `scripts/run-managed-restart-e2e.ts` is stale (CI 2.6.4, local 2.6.6); log-only.
- Typography page's own scroll container can still scroll horizontally at 24px root (pre-existing squeeze, not document overflow).
- Readiness coverage gaps: no unit pin for the recovery runner's roomy context, no abort signal in `waitFor` fetches, no left-chrome-cluster assertion, no real-binary readiness-failure case.
