# GenUI Phase 0 evidence (json-render compatibility spike)

Date: 2026-12-13. Branch `ui-foundation-upgrade`, base `019593f`. Plan:
`docs/2026-12-13-TBAi-json-render-genui-implementation-plan.md` §10 Phase 0.
Environment: Bun 1.4.5 on Windows; heavy-slot helper unusable (Bun only), suites run
directly. No product code was changed beyond dependencies, Tailwind `@source`, and the
shared zero-React modules.

Verdicts: **PASS** = measured with real output; **PARTIAL** = part measured, the rest
deferred with a named owner; **UNVERIFIABLE** = cannot be proven here, reason given;
**DEVIATION** = the plan's exact step was not done, with the reason.

## Commands

```
bun install
bun run typecheck && bun run lint && bun run test:dom
bun test --isolate tests/unit/web/genui/catalog.test.ts tests/unit/web/genui/parser-spike.test.ts --timeout=30000
bun test --isolate --preload ./tests/setup/dom-preload.ts tests/dom/genui/fence-carrier-spike.test.tsx tests/dom/genui/render-state-spike.test.tsx --timeout=60000
cd web && bun build ../tests/genui-spike/lazy-entry.tsx --target=browser --splitting --outdir ../tests/.artifacts/genui-spike
```

## Task table

| # | Task | Verdict | Evidence |
|---|---|---|---|
| 1 | Registry availability | **PASS** | registry.npmjs.org: `@json-render/{core,react,shadcn}` all at `0.24.0` (latest), HTTP 200 |
| 2 | Exact install + resolved tree | **PASS** | three packages at `0.24.0` in root and web manifests; `radix-ui@1.8.1` single (deduped); `react@19.3.1`/`react-dom@19.3.1`/`zod@4.6.7` single; `lucide-react` duplicated as predicted: `1.89.0` (TBAi) + `0.564.0` under `@json-render/shadcn` |
| 3 | Isolated TS proof of the real APIs | **PASS** | `tests/dom/genui/render-state-spike.test.tsx` (5 pass) and `tests/unit/web/genui/catalog.test.ts` (6 pass): catalog schema, all shadcn definitions, `defineCatalog`, `defineRegistry`, `JSONUIProvider`, `Renderer`, `createSpecStreamCompiler`, `nestedToFlat`, `createStateStore` all imported and exercised |
| 4 | Trivial `spec` fence renderer + both modes | **PARTIAL / DEVIATION** | the carrier is proven in `tests/dom/genui/fence-carrier-spike.test.tsx` (6 pass) with the exact Streamdown version: `spec` and `ui-spec` fences reach a `plugins.renderers` component, `json`/`jsonl` do not. It is NOT registered in the product `STREAMDOWN_RENDERERS`: Phase 0 ships no half-feature, and Phase 2 owns the registration. Both chat modes share that one registry by construction (`MarkdownText` is the single text renderer; the OpenCode host mounts the same `ChatWindow` - prior phases' evidence), so no separate pipeline exists. |
| 5 | Stream/settlement path untouched | **PASS** | no route, data part or stream code changed; `bun run test:dom` **976 pass / 0 fail across 114 files** includes the existing stream lifecycle suites |
| 6 | Spec fence persists/reloads/replays as Markdown text | **PASS (by construction)** | the fence is ordinary text: no serializer, data part or adapter exists. The existing history/replay suites cover text; nothing GenUI-specific is stored. |
| 7 | Parser formats | **PASS** | `tests/unit/web/genui/parser-spike.test.ts` 13 pass: JSONL patches, flat JSON, nested via `nestedToFlat`, bare `{elements}` (first key as root), blank lines, incomplete trailing line |
| 8 | Stateful input across patches, late `/state`, silent holes, per-element errors | **PARTIAL** | input bound to `/name`, a `/state/name` patch arriving after root seeded through `seededPaths`, user edit protected, remount restore (5 pass). Silent holes proven. Per-element error isolation is the library's quiet `console.error` boundary; TBAi's own boundary is Phase 3. |
| 9 | Send path from a GenUI action | **DEFERRED** | no GenUI action exists in Phase 0 (the plan adds `submitResponse` in 4B). The established `aui.thread().append(...)` path is already covered by the Direct composer tests. |
| 10 | Per-block LRU | **PASS** | same store across unmount/remount restores "Grace"; bounded eviction asserted |
| 11 | shadcn CSS emitted + theme renders | **PARTIAL** | CSS generation **PASS**: `@source` added for `.js` and `.mjs`; `vaul-drawer-direction` selector matches went 0 -> 50 and `animate-accordion-down` 0 -> 1; CSS 457.60 -> 481.92 kB (gzip 76.99 -> 80.80 kB). Theme rendering is a visual check owned by Phase 1's gallery. |
| 12 | Claim rule + non-blocking settle | **PASS** | lenient model in the parser spike; `autoFixSpec({lossy:false})` fixed nothing on a dangling child while `lossy:true` removed it (1 fix); `validateSpec` reports the issue while root/elements stay intact; `catalog.validate` issues do not mutate the spec |
| 13 | `nestedToFlat`/`createStateStore` imports, `mode: "chat"` deprecated | **PASS with correction** | both are root exports of `@json-render/core`; the d.ts marks `"chat"` deprecated in favour of `"inline"`. **Correction to the plan:** `flattenToPointers` is NOT a root export - it is on the documented `@json-render/core/store-utils` subpath. |
| 14 | Prompt size + on-demand path | **PASS (size) / PARTIAL (delivery)** | generated prompt measured at **25,528 chars** (the plan estimated ~15.4 KB - a bigger token tax, which reinforces on-demand delivery). The skill/toggle delivery is Phase 2. |
| 15 | Prompt fence assertion + real-model run | **PASS / UNVERIFIABLE** | the generated prompt already says "wrap all JSONL patches in a ```spec code fence" (5 fence mentions) plus our custom rule. Real-model run: **UNVERIFIABLE** - the prompt-injection seam that would put this guidance in front of the model is Phase 2 work; the backend at `localhost:3015` is reachable but using it would spend the user's provider tokens and write to real conversation data without proving the Phase 2 delivery path. |
| 16 | Deterministic fence identity | **PASS** | fence start index in the message text gives identical fences distinct identities; content+occurrence fallback tested |

## Additional findings (for the next phase)

- `catalog.validate` is strict about prop KEYS: the shadcn definitions declare nullable-but-required props, so a `Card` without `title`/`description`/... fails validation even though the renderer tolerates it. Settle validation must stay non-blocking, and the prompt should show complete props.
- `catalog.validate({root:"main",elements:{}})` succeeds - it does not replace `validateSpec`.
- `createSpecStreamCompiler` applies only newline-terminated lines; the final line is applied by `getResult()` (verified in source and tests).
- shadcn components are the package's own bundled implementations (it declares `radix-ui` itself), not TBAi's `components/ui/*` - as the plan suspected.
- Component event names measured in the implementation: `change` (13 uses), `press`, `select`, `blur`, `submit`, `focus`.
- Lazy split: Bun needs `--splitting` (without it the GenUI stack is inlined: one 1,148,421 B entry). With it, the entry is 0.86 KB and the stack lands in async chunks (396,750 B + 707,244 B + small ones). Vite splits dynamic imports by default, so the product build path is covered.

## Exit criteria

The packages typecheck and render together (catalog, registry, provider, renderer, state), the parser formats and the claim rule behave, the fence carrier delivers growing text with `isIncomplete`, and LRU/virtualization behavior is understood. Items 4, 8, 9, 11, 14, 15 are recorded as PARTIAL/DEFERRED/UNVERIFIABLE with their reasons above; none is a blocker for Phase 1.

## Clean install and repository gates (2026-12-13)

| Command | Result |
|---|---|
| `bun install --frozen-lockfile` | exit 0 - "Checked 517 installs across 604 packages (no changes)", so the committed lockfile reproduces the installed tree exactly |
| `bun run format:check` | exit 0 - 1364 files checked, no fixes needed |
| `bun run test:locations` | exit 0 - "every test file lives under ./tests" |
| `bun run typecheck` | exit 0 (backend + tests + web + web node projects) |
| `bun run lint` | exit 0 |
| `bun run test:dom` | 976 pass / 0 fail across 114 files |

The frozen install was run in THIS checkout: it verified the lockfile without changing anything ("no changes"), so no node_modules wipe and no detached worktree was needed.
