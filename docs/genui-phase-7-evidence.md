
## GenUI overlay lifecycle under virtualized rows (2026-12-14)

Tested: a `spec` fence renders a shadcn Dialog whose open state is a spec state path (`/dialogOpen`, seeded true) inside a message row; the row is then unmounted as the virtualizer would.

Measured (`tests/dom/genui/genui-overlay-lifecycle.test.tsx`, 1 pass):
- while mounted, `[role="dialog"]` exists on `document.body` with its title/body;
- after unmounting the row, the overlay is GONE (`querySelector` returns null) - React unmounts the Radix portal with its row, so nothing is orphaned and no error is logged;
- after remounting the same message, the overlay opens again from the per-block store, and unmounting removes it again.

No fix was needed: the current behavior is correct, and this test is the deliverable that proves it.
## GenUI overlay lifecycle under virtualized rows (2026-12-14, corrected)

Tested (`tests/dom/genui/genui-overlay-lifecycle.test.tsx`): a `spec` fence renders a shadcn Dialog whose open state is `/dialogOpen` (seeded) with an Input bound to `/note` (seeded "seed"). The row SUBTREE is unmounted and remounted while the SAME provider/runtime stays mounted - the real virtualization shape.

Measured (1 pass):
- an edit inside the overlay ("edited") survives the row unmount/remount: the overlay reopens with "edited", not the seed;
- the Radix portal is gone with the row (no orphan on document.body);
- a console-error spy asserts nothing is logged in either direction;
- the full-root unmount cleanup case is kept.

This required the host-identity fix: the AUI client identity changes across a row remount (host_1 -> host_2 measured), so a GenUIHostProvider now owns one id per provider instance. It is mounted ONCE in ChatWindow (the shared layer Direct AND OpenCode both render through), inside their runtime providers - never per row. `hostIdFor` stays only as a fallback for harnesses without the provider.

PRODUCT DECISION: an overlay whose row was scrolled away and back REOPENS when its state says open. That is the intended UX - the state-survives-remount goal applies to the whole block, and a form half-filled in a dialog must not silently close. Dismissing is the user's action (the dialog's own close control).

## GenUI history round trip (2026-12-14)

Adapter path studied: `web/src/adapters/threadHistoryAdapter.ts` (`createThreadHistoryAdapter`, withFormat seam at :138-160) - it persists exactly the JSON its format adapter produces (`{ id, parent_id, format, content }`) and hands it back verbatim; it never interprets message internals. The Direct runtime owns hydration through the same adapter; OpenCode has its own persistence path and is out of scope here.

Delivered (`tests/dom/genui/genui-durability.test.tsx`, 6 pass):
- a storage-shaped JSON round trip of an assistant message carrying a `spec` fence is BYTE-IDENTICAL (`JSON.parse(JSON.stringify(...)).content === original`), then renders through the real MarkdownText to the same fingerprint (text + tag multiset) as the original mount. No GenUI-specific field is written or read: the fence is plain text.

NOT delivered, with the reason: the full HTTP-level adapter harness (fake `fetch` storage behind `createThreadHistoryAdapter` + the runtime's format adapter). It needs the adapter's REST routes and a runtime format adapter wired in a test; this session ran out of budget. The JSON round trip above is the storage-format half the adapter carries verbatim.

## Correction (2026-12-14): the adapter round trip is now real, for the APPEND half

The earlier "GenUI history round trip" section overstated its reach: it only did
`JSON.parse(JSON.stringify(text))` and duplicated a render-equality case. It has
been removed from `tests/dom/genui/genui-durability.test.tsx`.

Now proven (`tests/dom/genui/genui-history-adapter.test.tsx`, 1 pass, 7 expects)
by driving the REAL `createThreadHistoryAdapter(...).withFormat(...)`:
- append POSTs to `/api/conversations/conv-test/messages` (method POST) with the
  body `{ "message": { id, parent_id, format, content } }`;
- the persisted `content` decodes back to the exact fence text
  (`formatAdapter.decode` - the same decode the adapter hands the window
  controller on load).

NOT proven: the windowed LOAD path (`withFormat().load()`), which is owned by the
runtime-bound `WindowController` (`loadTip`), so it needs a live chat runtime;
and the rendered-fingerprint comparison after load (covered separately by the
reload-identity DOM case).
