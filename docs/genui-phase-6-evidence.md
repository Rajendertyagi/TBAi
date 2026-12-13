# GenUI Phase 6 evidence: OpenCode parity (same fence carrier)

Date: 2026-12-13. Branch `ui-foundation-upgrade`, base `c65c39c`.
Plan: `docs/2026-12-13-TBAi-json-render-genui-implementation-plan.md` §10 Phase 6, §4.6.

## Decision: no OpenCode projection - the fence surface is the GenUI path

Studied the installed official client (`@opencode/client@2.5.1`) and the TBAi
projection:

- **No stable native GenUI payload exists.** An OpenCode v2 assistant message's
  content union is `text | reasoning | tool` (`dist/promise/generated/types.d.ts`:
  `SessionMessageAssistantText` at :956, `SessionMessageAssistantReasoning` at
  :961, `SessionMessageAssistantTool` at :4147). There is no data part, custom
  part, or extension field that could carry a generated-UI spec. The event
  stream is the same vocabulary (`session.text.*`, reasoning, tool, status).
- **A spec fence is ordinary text.** TBAi's projection maps a text part verbatim
  to an assistant-ui text part (`web/src/features/opencode/v2MessageProjection.ts:177-180`),
  which renders through the shared `MarkdownText` -> Streamdown ->
  `STREAMDOWN_RENDERERS` surface - the same registry Direct chat uses.

So projecting a "GenUI payload" would mean inventing a wire contract from
arbitrary assistant text, which the plan forbids. **No OpenCode change was
made**; the `spec` / `ui-spec` fence is the supported GenUI path in Code mode,
exactly as in Direct chat. Permissions, questions, cancellation, session
ownership and runtime isolation are untouched because nothing in
`web/src/features/opencode` changed.

## Verification

`tests/dom/opencode/genui-fence-projection.test.tsx` (2 pass):

1. the REAL projection keeps the fence verbatim (text contains the fence and
   `/elements/main`);
2. the projected message renders as generated UI through the real
   `MarkdownText` (surface present, Card title and body text on screen).

Runtime isolation: `git status` shows no change under `web/src/features/opencode`;
the existing OpenCode DOM suites run in the same `test:dom` pass.

## Open items

- The `submitResponse` bridge in Code mode would append a normal user message to
  the OpenCode thread (the same established append flow, no tool execution); it
  is not exercised end-to-end in Code mode here.
- Full OpenCode event-fixture coverage of a streaming spec fence (as opposed to
  a settled projected message) remains future work; the carrier is identical to
  Direct's, which is covered.
