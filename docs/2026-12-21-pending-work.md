# Pending work (TBAi) - status report, 2026-12-26

Branch: `ui-foundation-upgrade`. This file is a status snapshot only; the workspace plan stays authoritative in `docs/2026-12-20-project-workspace-phased-plan-v2.md`.

## CI / baseline (current HEAD `be6d0664`)

- Latest CI run `51892325826` (`be6d0664`): **success** — verify, e2e, tauri, opencode-g3, opencode-runtime all green; G1 packaged-origin gate ran with `--require-native-interaction` (`required=true`, all 8 native steps pass).
- Local `bun run verify` PASS on `a9b8dc51` (307.4s; main 7336 pass/64 skip/0 fail; DOM 1408 pass/0 fail).
- Historical: R1a correction `d94f4c4` run `51128632929` success; R2a `38a76450` run `51139236132` success; R2 combined slice `40b3d194` run `51379916994` success; R2 corrections `961a4cfc` run `51621145898` success; `536ee2fb` run `51623117784` success; `2ba815d8` run `51624414667` success; `816c8712` run `51762424344` success; `a9b8dc51` run `51891126520` success.

## R1a - accepted by the owner

- Evidence: `docs/2026-12-21-r1a-feasibility-report.md`; slice plan `docs/2026-12-21-r1a-workspace-architecture-feasibility-slice-plan.md`.
- Real app hosts in 3 parked contexts (6 real Direct conversations): switch p95 ~32-35 ms, DOM 638 total, heap ~21 MB, idle page CPU 0.12% aggregate, server working set 100 MB; a real streamed turn completed while its context stayed hidden, same host node.
- Retained limitations (do not claim otherwise): per-context idle CPU is NOT measured - only the aggregate is reported; the 1% per-context row stays unverified.
- Mandatory R2b exit gates, subject to owner approval: Direct and OpenCode streaming across project-context switching, zero lost tokens, no remount.
- Mandatory for R6: dirty-document retention across context switches.

## R2 - delivered slices

- **R2a / combined R2 slice:** top project context strip, context-keyed Dockview layouts, per-context draft identity, backend idempotency/reconciliation ordering, R2d legacy strip retirement.
- **R2 corrections (`961a4cfc`, `536ee2fb`, `61659b4f`):** pending project clicks no longer split-brain (selection+navigation atomic on resolve, cancelled on active-ref/route/dismissal/Sidebar selection); async close guards; confirmed-gone fallback scoped to displayed context; keyboard cycling follows live Dockview visual order; `apiRef` cleared on unmount; E2E drag→shortcut seam proof; file-size trims.
- **R2h (`816c8712`):** pin/follow removed completely (no migration, no compat layer); `useActiveWorkbenchScope` (selected top context) is the sole displayed workbench scope; scope buckets preserved, legacy `pinnedScopeRef` ignored on parse.
- **R2g (`a9b8dc51`):** sidebar row "Move to…" workspace reassignment with open/running guards (re-checked before PATCH), current-binding probe, `forgetChat` + `forgetLastChat` cleanup; open tools stay in their originating scope bucket.

## Next

- R2 activity markers (`running`, `needs approval`, `failed`) + Dockview `+` New Chat (`rightHeaderActionsComponent`), then R3 browser chrome hardening.
- No R2+ product work while a mandatory gate is red or unclassified; no waiver exists.

## Named follow-ups (not absorbed into a slice)

- **Packaged Windows interaction verification is proven and mandatory.** Locally (2026-12-24): matching `msedgedriver` 159.0.4402.78 installed, packaged app rebuilt, and `bun run verify:packaged-origin` **PASS** in the real Tauri window (session, `http://app.localhost` origin, in-origin API 200, instance match, fonts). Native OS interaction stage (Win32 `SendInput`, reusing the same G1 WebDriver session/lifecycle) also **PASS** locally: drag-region located from DOM (no hardcoded coords), real drag moved window, real double-click maximized/restored, interactive control click changed state without moving window, `Ctrl+B` desktop shortcut toggled sidebar. Hardening: never SendInput unless target window is foreground (fail instead), and try/finally releases mouse button/modifier keys on failure. Three consecutive Windows CI `tauri` runs (`51751471321`, `51762424344`, `51891126520`) all recorded `nativeInteraction.ok=true` with all 8 steps passing; CI now passes `--require-native-interaction`, confirmed green in `51892325826`. Browser-mode evidence is not packaged proof.
- Recovery stub does not recognize OpenCode's checkpoint-update summary prompt.
- `EXPECTED_OPENCODE_VERSION = "2.2.6"` in `scripts/run-managed-restart-e2e.ts` is stale (CI 2.6.4, local 2.6.6); log-only.
- Typography page's own scroll container can still scroll horizontally at 24px root (pre-existing squeeze, not document overflow).
- Readiness coverage gaps: no unit pin for the recovery runner's roomy context, no abort signal in `waitFor` fetches, no left-chrome-cluster assertion, no real-binary readiness-failure case.
