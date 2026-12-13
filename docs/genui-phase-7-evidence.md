
## GenUI overlay lifecycle under virtualized rows (2026-12-14)

Tested: a `spec` fence renders a shadcn Dialog whose open state is a spec state path (`/dialogOpen`, seeded true) inside a message row; the row is then unmounted as the virtualizer would.

Measured (`tests/dom/genui/genui-overlay-lifecycle.test.tsx`, 1 pass):
- while mounted, `[role="dialog"]` exists on `document.body` with its title/body;
- after unmounting the row, the overlay is GONE (`querySelector` returns null) - React unmounts the Radix portal with its row, so nothing is orphaned and no error is logged;
- after remounting the same message, the overlay opens again from the per-block store, and unmounting removes it again.

No fix was needed: the current behavior is correct, and this test is the deliverable that proves it.
