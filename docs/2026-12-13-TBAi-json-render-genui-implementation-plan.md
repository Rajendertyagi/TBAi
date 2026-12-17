# TBAi Generative UI Integration Plan

**Date:** 2026-12-13  
**Status:** Proposed implementation plan — study complete; implementation not started  
**Target repository:** `Rajendertyagi/TBAi`  
**Target branch reviewed:** `ui-foundation-upgrade`  
**Reviewed commit:** `6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534` (original review)  
**Updated 2026-12-13:** current HEAD is `96cf879`. The rendering substrate changed since the original review: TBAi now renders Vercel `<Streamdown>` directly (the `@assistant-ui/react-streamdown` wrapper was removed in commit `7c243d0`) and custom fence renderers live in `web/src/components/assistant-ui/elements/streamdownRenderers.ts`. Where this document names an older path or wrapper, the current paths above win.  
**json-render source revision reviewed:** `bcf640a72b9bec62d43d340de8c38b4c1dddcb3e` (`main`)  
**Primary packages:** `@json-render/core`, `@json-render/react`, `@json-render/shadcn`  
**Durable record:** this document belongs in the repository's `docs/` as the durable record of the decision; committing it is the orchestrator's job.

> This plan deliberately uses all three packages. The objective is a broad, useful, interactive GenUI system that works with TBAi's existing chat, tools, themes, history, and streaming behavior. It is not a security-hardening project. Existing TBAi architectural rules and normal input/interaction boundaries still apply.

---

## 1. Executive decision

Adopt **json-render as TBAi's GenUI layer**, using the three packages together:

| Package | Responsibility in TBAi |
|---|---|
| `@json-render/core` | Catalog/schema, component and action descriptions, generation prompt, JSONL patch protocol, spec parsing/merging, construction and validation. |
| `@json-render/react` | React renderer, state/visibility/validation/action providers, bindings, repeat, conditional rendering and component registry. |
| `@json-render/shadcn` | The ready-made Radix + Tailwind React components and matching catalog definitions. Use this as the primary component library rather than rebuilding its standard controls. |

**Keep TBAi's existing chat architecture.** assistant-ui remains the chat UI/runtime and AI SDK v7 remains the model/streaming layer. json-render owns only the generated interface representation and rendering. It does not replace `useChatRuntime`, `AssistantChatTransport`, the thread/history adapters, tool UI, or the provider abstraction.

**The carrier is the Streamdown fence renderer (locked 2026-12-13).** The model emits a dedicated ` ```spec ` fence (alias `ui-spec`) containing JSONL patches or a JSON spec, and `STREAMDOWN_RENDERERS` in `web/src/components/assistant-ui/elements/streamdownRenderers.ts` renders it. This one carrier serves BOTH Direct Chat and OpenCode Chat because the spec is ordinary Markdown text: persistence, history replay, resumable streams, compaction and OpenCode quarantine keep working untouched, and there is no backend stream transform.

The model should be able to return ordinary conversational text, generated UI, or both. When UI is useful, it should stream a UI progressively rather than waiting for a complete JSON document. Forms and common controls should be interactive locally; submitting a GenUI form becomes an ordinary user message in the current TBAi conversation in a later phase (§4.5), using the existing assistant-ui thread API - never a second chat protocol.

**Recommended initial release scope:** the fence carrier in both chat modes, all 36 standard shadcn components available, and local UI state/actions. The form-to-chat submission bridge is a separate later phase (§4.5).

### Why this is the best fit

TBAi already runs React 19, Tailwind CSS 4, and Zod 4. The json-render package manifests reviewed on the current upstream branch declare React 19 support in the React/shadcn packages, Tailwind 4 support in shadcn, and Zod 4 support in all relevant packages. This is a close match to the existing stack, not a framework migration.

The json-render chat example demonstrates the desired product behavior: natural-language text and streamed specs in the same message, with a catalog, registry, shadcn components, state bindings, and actions. The example's AI SDK version is irrelevant to this plan because the carrier is a Markdown fence, not an AI SDK stream transform - the only runtime contract is Streamdown's renderer registry, which TBAi already uses for `diff` and `mermaid`.

---

## 2. Repository baseline and constraints

The original repository review was pinned to commit `6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534` on `ui-foundation-upgrade`. **Updated 2026-12-13:** the current HEAD is `96cf879`, and the rendering substrate changed in between - TBAi now renders Vercel `<Streamdown>` directly (the `@assistant-ui/react-streamdown` wrapper was removed in commit `7c243d0`) and custom fence renderers live in `web/src/components/assistant-ui/elements/streamdownRenderers.ts`. Recheck the branch before implementation because it may move again.

### Existing architecture that must remain in place

- **Frontend:** React 19, Vite, TypeScript, Tailwind CSS v4, Radix/shadcn primitives, Zustand for UI state.
- **Chat runtime:** `@assistant-ui/react` + `@assistant-ui/ai-sdk`; the installed assistant-ui train is frozen by `AGENTS.md`.
- **AI execution:** AI SDK v7 on the Bun/Hono backend.
- **Persistence:** SQLite and the existing Direct thread/history adapters.
- **Direct chat transport:** `web/src/runtime.ts` owns the assistant-ui `useChatRuntime` / `AssistantChatTransport` connection to `/api/chat`, per-thread resumable-stream storage, and the send/recovery lifecycle.
- **Backend streaming:** `src/routes/chat/execute-direct-stream.ts` creates the UI-message stream and merges `toUIMessageStream(...)` from the provider stream. That path also owns error conversion, run settlement, final-message capture and persistence. Those responsibilities must not be pulled into a new GenUI subsystem.
- **Message rendering:** `web/src/components/ChatWindow.tsx` renders assistant-ui parts using `MessagePrimitive.GroupedParts` and a shared `AssistantPart` implementation. Text uses TBAi's `MarkdownText`, which renders Vercel Streamdown directly (the `@assistant-ui/react-streamdown` wrapper was removed in `7c243d0`); custom fence renderers are registered in `web/src/components/assistant-ui/elements/streamdownRenderers.ts`. Tool calls use the existing tool UI/fallback; reasoning, progress and compaction have their own presentation.
- **Host isolation:** `web/src/features/workspace/components/directHost.tsx` mounts named assistant-ui data renderers per host and inside the matching `AssistantRuntimeProvider`. `DirectChatHost.tsx` creates a runtime per thread. Do not move data UI registration to the outer isolation-only provider.
- **Virtualized transcript:** `web/src/components/VirtualizedTranscript.tsx` renders stable message/part rows using TanStack Virtual and assistant-ui row primitives. Rows can be mounted and unmounted as the user scrolls.
- **Themes:** `web/src/styles/globals.css` defines TBAi's CSS tokens and imports generated theme CSS. Tailwind v4 is already configured through `@tailwindcss/vite`.

### Existing project rules

1. Prefer the library and minimum custom code.
2. Do not add a second chat runtime, stream transport, state framework, router, or component framework.
3. Keep Direct and OpenCode runtimes isolated.
4. Do not upgrade assistant-ui as part of this work; its train is frozen pending a separate compatibility review.
5. Preserve the current stream, history, approval, retry, cancellation, and compaction behavior.
6. Do not implement before the plan is reviewed and explicitly approved.

The prior document `docs/2026-11-08-assistant-ui-generative-ui-study-plan.md` remains historical evidence for the assistant-ui-native option. This plan changes the proposed GenUI foundation to json-render; it does not require deleting or rewriting the earlier study.

---

## 3. Package study and exact APIs to use

### 3.1 `@json-render/core`

Use this package for the generation contract, catalog, prompt, stream parsing and validation.

Main APIs reviewed:

- `defineCatalog(schema, { components, actions })` - the React catalog schema has no `functions`; `functions` is a runtime/`JSONUIProvider` concern (e.g. `VisibilityContext`)
- `catalog.prompt({ mode: "inline", customRules })` - `mode: "chat"` is deprecated at `dist/index.d.ts:816` ("use inline instead")
- `catalog.validate(spec)` and `catalog.zodSchema()`
- `validateSpec(spec)` / `autoFixSpec(spec)` for structural inspection and optional repair
- `createSpecStreamCompiler` / `parseSpecStreamLine` / `applySpecStreamPatch` for the fence's JSONL patches
- `nestedToFlat(tree)` - the nested-tree-to-flat-spec helper (confirmed export in `@json-render/core@0.24.0`)
- `createStateStore(initialState)` - the built-in per-block state store, always seeded (the fence seeds from `spec.state`; no extra package)
- `flattenToPointers(state)` - flattens `spec.state` into JSON Pointer paths for incremental seeding
- `evaluateStaticSpec(input, options?)` for framework-free evaluation/validation; the catalog goes inside `options`, and the public limits are `maxDepth`, `maxNodes` and `maxValues` (there is no `maxStringLength` or `maxTextChars`)
- `sanitizeUrl` / `isSafeUrl` - UNCONFIRMED: not verified in the published core exports. Treat them as internal, do not present them as public API, and verify at install time.

The React schema import is `schema` from `@json-render/react/schema`, not a hand-written TBAi schema. The catalog combines that schema with component definitions. Catalog entries define each model-visible component's props, slots, events and description. The catalog is the vocabulary the model is instructed to use.

The fence path parses the model's Markdown text client-side; there is no data-part wire representation in this plan. The inline data-part transform (`pipeJsonRender` / `createJsonRenderTransform`) is a recorded ALTERNATIVE only (§4.1) and is not the carrier.

### 3.2 `@json-render/react`

Use the React package for the actual UI runtime:

- `defineRegistry(catalog, { components, actions })` maps catalog entries to React components and action handlers.
- `Renderer` renders a `Spec` using that registry.
- `JSONUIProvider` is the normal combined provider for state, visibility, validation, actions, functions and directives. It REQUIRES `registry` and takes `initialState`, `handlers`, `functions` and an optional `store`; it does NOT take `spec` or `catalog`. The spec goes to `<Renderer spec={spec} registry={registry} />`.
- `StateProvider` / `useStateStore` provide local state with JSON Pointer paths.
- `useBoundProp` supports two-way bound values in custom components.

The `Renderer` should receive the merged spec, the registry and the streaming/loading state. Use its normal fallback path for unknown component types, and add a TBAi wrapper/error presentation so a failed generated block does not remove the surrounding assistant message. The backend-side shared catalog may import only `@json-render/react/schema` - never the React runtime.

**Important:** retain `MarkdownText` as the renderer for ordinary text. Do not replace TBAi's Streamdown/Markdown path with `getTextFromParts()` from json-render. TBAi already has rendering behavior for code, math, Mermaid, links and streaming Markdown that should continue to own text.

### 3.3 `@json-render/shadcn`

Use both entry points:

```ts
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { shadcnComponents } from "@json-render/shadcn";
```

The catalog import supplies the Zod prop schemas and generation descriptions. The runtime import supplies the matching React implementations. Each catalog component must have a corresponding registry implementation with the same name. The backend-side shared catalog may import only `@json-render/shadcn/catalog` - never `shadcnComponents`. The upstream README reviewed at study time notes that its components use bundled shadcn/Radix primitives and are not TBAi's existing `components/ui/*` components; re-verify that against the installed package in Phase 0.

The package provides 36 components. Make the full component set available in the initial catalog unless Phase 0 exposes a concrete incompatibility. This is aligned with the user's requirement for a broadly capable interface, rather than starting with a tiny demo vocabulary.

| Group | Components |
|---|---|
| Layout | `Card`, `Stack`, `Grid`, `Separator` |
| Navigation | `Tabs`, `Accordion`, `Collapsible`, `Pagination` |
| Overlay | `Dialog`, `Drawer`, `Tooltip`, `Popover`, `DropdownMenu` |
| Content | `Heading`, `Text`, `Image`, `Avatar`, `Badge`, `Alert`, `Carousel`, `Table` |
| Feedback | `Progress`, `Skeleton`, `Spinner` |
| Input | `Button`, `Link`, `Input`, `Textarea`, `Select`, `Checkbox`, `Radio`, `Switch`, `Slider`, `Toggle`, `ToggleGroup`, `ButtonGroup` |

The definitions include props, descriptions, slots and component events. Input controls are documented to emit events such as `change`, `submit`, `focus` and `blur`; buttons expose `press`; selects expose `change`/`select`. Those names come from the upstream docs, not the installed schema (which types them as `events: string[]`) - confirm the actual names in Phase 0. Use them to wire actions instead of writing custom event handlers for every standard component.

### 3.4 Version decision

The current upstream `main` package manifests for all three packages declare version `0.24.0`, and the GitHub release page identifies `v0.24.0` as the latest release at the time of this study. The release date is not verifiable in this environment; confirm the published version and artifacts in Phase 0.

Proposed dependency versions, once approved:

```json
{
  "@json-render/core": "0.24.0",
  "@json-render/react": "0.24.0",
  "@json-render/shadcn": "0.24.0"
}
```

Declare these in BOTH the root `package.json` and `web/package.json` at the same exact versions, because the shared catalog/prompt under `src/shared/genui/` is compiled by both TypeScript programs. The backend imports only `@json-render/react/schema` and `@json-render/shadcn/catalog` (never the React runtime or the shadcn components), so it stays zero-React. `src/shared/genui/` itself stays zero-React too: no JSX and no React imports, only core, `/schema` and `/catalog`. Import direction (recorded in `docs/decisions.md`): the backend imports shared modules as `@/shared/...`; web code imports them as `@shared/...` (`web/tsconfig.json` paths + the matching Vite alias), never through `@/`, which means `web/src` in the web program and `src` in the backend program.

Pin exact versions; do not use caret ranges for this new, pre-1.0 integration. Before editing the project, confirm all three `0.24.0` artifacts are published and installable from the registry actually used by Bun. One cached npm package result was behind the upstream GitHub manifest for shadcn, so the registry check is a real Phase 0 step. If one package is not yet published at `0.24.0`, select the newest mutually compatible release set and document the exact three versions together. Do not mix unverified versions.

API facts confirmed against the `0.24.0` declarations are recorded in §3.1: `nestedToFlat` is exported, and `catalog.prompt`'s `mode: "chat"` is deprecated in favour of `inline`.

---

## 4. Target architecture

```text
            TBAi Direct Chat / OpenCode Chat (existing)

 User message
     |
 Existing assistant-ui / OpenCode runtime, transport and history
     |
 Existing backend stream (Direct) / OpenCode event projection
     |  (no GenUI change)
 assistant message is ordinary Markdown text
     |
 MarkdownText -> Vercel Streamdown
     |
 web/src/components/assistant-ui/elements/streamdownRenderers.ts
     |  dedicated `spec` / `ui-spec` fence only
 web/src/features/genui/parseSpec.ts
     |  SpecStream compiler / nestedToFlat / bare {elements}
 web/src/features/genui/GenUIFence.tsx
     |
 JSONUIProvider(store from per-block LRU, registry, handlers)
     |
 Renderer(spec, registry)
     |
 @json-render/shadcn components + TBAi-specific components
```

No backend arrow changes: the fence is text, so the existing stream, compaction, persistence and resumable-stream path is untouched. This keeps one transport and one canonical message history.

A model response may contain:

1. plain prose only;
2. prose followed by one generated UI;
3. prose, UI, more prose and later UI;
4. tool calls and results interleaved with prose and UI.

The rendering preserves the order in the original assistant message. One fence is one block: it gets one renderer and one state store. Multiple fences are independent blocks, not patches to one merged message spec.

### 4.1 Backend stream integration - none (locked 2026-12-13)

The carrier is the Streamdown fence renderer, so there is no backend change: no `pipeJsonRender`, no `data-spec` part, no route edit and no AI SDK stream transform. The spec is ordinary Markdown text in the assistant message, and the existing `toUIMessageStream` / writer / settlement / persistence path stays exactly as it is.

The previously studied data-part transform (`pipeJsonRender` + `createJsonRenderTransform`) is a recorded ALTERNATIVE only, not a second pipeline. It would return only if a future requirement needs structured UI parts outside Markdown; it is not part of this plan.

### 4.2 Prompt integration (on demand, not always-on)

Create one TBAi-owned GenUI prompt module around the catalog:

```ts
const genUiInstructions = catalog.prompt({
  mode: "inline",
  customRules: [
    "Use the available catalog components; do not invent component names.",
    "Use a UI block when it materially improves the answer; otherwise answer with prose only.",
    "Keep explanatory prose outside the spec fence.",
    "For a UI block, stream valid JSONL patches inside one spec fence.",
    "Prefer readable cards, tables, metrics, charts (when registered), and concise forms.",
    "Keep layouts responsive and avoid excessive nesting.",
    "Prefer structured props (gap, align, variant) over inventing className utilities.",
    "Do not repeat the same information in both prose and the generated UI unless useful."
  ]
});
```

Use the actual catalog's `prompt()` API. The above is illustrative custom-rule content; tune wording with real model runs rather than hard-coding one model's preferred style. The `className` rule matters because a model-invented Tailwind utility is not in the built CSS unless TBAi already uses it; structured props always resolve.

**Prompt-mode note:** there is no real conflict between `mode: "inline"` and the spec fence - the runtime prompt instructs wrapping patches in a ` ```spec ` fence, and the JSDoc's transform-flow wording is stale. The custom rules above already require the fence; Phase 0 task 15 still asserts the generated prompt says so and proves it with a real-model run.

**Do not append this to every turn.** The catalog guidance is a token tax on every request that never renders UI - the 36-component prompt is 25,528 characters (measured, Phase 0). Deliver it on demand through two opt-in surfaces:

- an **OpenCode skill** for Code/OpenCode mode, loaded only when the task involves generated UI;
- a **Direct Chat toggle/option** (UI state in Zustand) that enables GenUI for the conversation or the next message and only then injects the guidance.

The guidance must be GENERATED from the same catalog the registry uses - `catalog.prompt()` over `shadcnComponentDefinitions` plus the TBAi definitions - never a hand-maintained second list, so it cannot drift. Add a staleness test that fails when the shipped guidance and the catalog disagree (the OpenChamber `buildUiBlocksGuidance` precedent).

When the toggle is on, inject the instructions through TBAi's existing system-instruction assembly path. The verified seam is `src/routes/chat/execute-direct-stream.ts:418`, where `assembled.context.layerA.toStreamTextOptions()` is spread into `streamText`; extend the layer A assembly owner rather than adding a competing `system`/`instructions` path in the route. Keep provider/model selection generic. Do not add provider-specific GenUI code.

The model should be told that UI is optional. If a question is best answered in text, it should produce normal text. It should not force every response into a card. This matters for readability and avoids generated UI becoming noise.

### 4.3 Fence renderer integration

Target integration points:

- `web/src/components/assistant-ui/elements/streamdownRenderers.ts` - register the thin lazy wrapper in `STREAMDOWN_RENDERERS` (the single registry for custom fence languages).
- `web/src/components/assistant-ui/elements/streamdownGenUI.tsx` - thin lazy wrapper: dynamically imports `GenUIFence` on the first `spec`/`ui-spec` fence, with the retry pattern from `streamdownMermaid`; a load failure is an error state with retry, never an empty block.
- `web/src/features/genui/GenUIFence.tsx` - the block component (provider, renderer, toolbar, boundary).
- `web/src/features/genui/parseSpec.ts` - parsing and last-valid merging.

The renderer is a Streamdown custom fence for the reserved tags only (`spec` canonical, `ui-spec` alias already anticipated by the registry comment). It receives the raw fence text and renders one `JSONUIProvider` + `Renderer` per block. It does not need a data part or per-host registration: Streamdown renders it wherever `MarkdownText` renders, in both Direct and OpenCode Chat.

Block identity: Streamdown's `CustomRendererProps` exposes no ordinal or AST offset, so identity must be established deterministically in Phase 0 - either by matching the fence start index in the message text from `useMessagePartText()` (already used in `markdown-text.tsx:245`) or by a counter context provided by `MarkdownText`. Never key by the fence text (it changes every patch) or the mounted row index. Fallback for identical fences when no ordinal is available: content hash + occurrence counter from a stable context; if even that is impossible, render later identical fences as raw code rather than sharing interactive state.

**Reasoning blocks:** a spec fence inside a reasoning panel renders as PLAIN CODE, never an interactive UI card inside a collapsed panel. Mechanism: a small React context flag set by `reasoning.aui.tsx` around its `MarkdownText`, read by the GenUI fence renderer. DOM test: the same fence renders code inside reasoning and UI outside it.

Do not add a new message renderer. The fence composes inside `MarkdownText`; `ChatWindow`/`AssistantPart` structure stays unchanged.

### 4.4 Renderer and provider lifetime

The verified API contract is:

```tsx
// Normal path: a per-block store from the LRU. In controlled mode the
// provider IGNORES initialState/onStateChange - seed on an LRU miss and
// merge later /state paths (see below).
<JSONUIProvider store={store} registry={registry} handlers={handlers} functions={functions}>
  <Renderer spec={spec} registry={registry} loading={isStreaming} />
</JSONUIProvider>

// Only when no store is used: initialState seeds the provider.
<JSONUIProvider registry={registry} initialState={spec.state} handlers={handlers} functions={functions}>
  <Renderer spec={spec} registry={registry} loading={isStreaming} />
</JSONUIProvider>
```

`JSONUIProvider` REQUIRES `registry` and takes `initialState`, `handlers`, `functions` and an optional `store`; it does NOT take `spec` or `catalog`. The spec goes to `<Renderer>`. Do not build a second provider layer around it; a bare `Renderer` without providers throws. `StateProviderProps` documents that a provided `store` means controlled mode, where `initialState`/`onStateChange` are ignored - never pass both and expect `spec.state` to apply.

Keep catalog, registry, handlers and functions as module constants or `useMemo`-stable values: a fresh identity per render remounts the renderer and can reset interaction state. The renderer itself is memoized on stable identities so streaming patches do not remount settled blocks. (The Streamdown-specific `mode`/`plugins` memoization rules do not govern this renderer; only the stable-identity rule transfers.)

The provider and renderer must have stable identity for a block. New stream patches must update the same spec without resetting user-edited form values or tab selections. Scope each store to one block; never share it across messages, threads or hosts.

Per-block state uses `createStateStore(spec.state)` from `@json-render/core` (built in at 0.24.0 - no extra package). Keep each store in a small in-memory LRU keyed by host/conversation/message/block (§10A item 1) and pass it as `store`, so a virtualized remount restores form state instead of wiping it. The LRU capacity is the config constant `GENUI_STATE_LRU_SIZE` beside the other GenUI caps in `web/src/config/markdown.ts`; it is bounded and cleared with its message, and it is UI state, never persisted conversation content. Held (mounted) blocks are never evicted, so the effective LRU size is `max(GENUI_STATE_LRU_SIZE, mounted blocks)`, bounded by transcript virtualization.

Seeding is not one-shot. `/state/*` patches typically arrive after `/root` and `/elements`, and controlled mode ignores `initialState`, so a store created on an LRU miss would silently drop streamed defaults. Each LRU entry keeps a `seededPaths: Set<string>`; on every spec change, flatten `spec.state` with `flattenToPointers` and call `store.update(...)` only for newly arrived paths the user has not edited.

### 4.5 Form submission bridge (deferred reply phase)

**Phasing:** local interactivity ships first. The bridge below is the design for the later form-to-chat phase, kept separate so it cannot collide with tool approvals or OpenCode's native question forms. Do not implement the reply path in the first release.

Make the standard controls work locally first, not just render.

- Use json-render built-in state actions for local edits: `setState`, `pushState`, and `removeState`.
- Use `$bindState` / `$bindItem` for bound inputs and repeated form rows.
- Use `visible` conditions for dependent fields, sections and conditional buttons.
- Declare one TBAi action, such as `submitResponse`, in the catalog. It should take the form's relevant structured values and convert them into a readable user message.
- The action handler should use the current assistant-ui runtime's thread API from inside the correct host provider. TBAi already uses `aui.thread().append({ role: "user", content: [{ type: "text", text }], runConfig: aui.composer.getState().runConfig, startRun: true })` in its Direct composer/recovery path. Reuse this established flow after confirming its current guards and return behavior; do not invent a new `/api/genui` endpoint.
- Respect the same sendability rules as the existing composer. In particular, do not silently bypass an active run, offline state or runtime error/recovery state. If submission is not currently allowed, show an inline disabled/explanation state and let the user submit when the thread is ready.
- Prevent accidental double submission. After a successful submit, disable or mark the form as submitted for that message. A subsequent assistant turn gets a new message and independent state.
- Collect all decisions and append ONE synthetic user turn on submit, never one message per control press (see §8.3).

A GenUI action must not directly execute an AI tool, MCP tool, filesystem command, scheduler action or other privileged operation. For those tasks, send the user's intent as a normal chat message and let the existing AI SDK tool/approval lifecycle handle it.

### 4.6 OpenCode Chat

The same fence renderer is the carrier for OpenCode Chat. OpenCode messages render through the same `MarkdownText`/Streamdown path, so no OpenCode protocol, projection, permission or question handling changes. The spec stays ordinary text, which keeps OpenCode's runtime isolation and quarantine untouched.

Verify only that OpenCode's message rendering actually uses the same Streamdown renderer registry and does not run a separate Markdown pipeline. If it diverges, that is a rendering-path question to fix in the shared Markdown layer - never a reason to build a second GenUI pipeline or to parse OpenCode events for UI.

---

## 5. Catalog and component strategy

### 5.1 Start with the complete standard shadcn vocabulary

The initial catalog should include all components from `shadcnComponentDefinitions`, and the registry should include the matching `shadcnComponents` implementations. Every component definition must carry an `example`, so `catalog.prompt()` shows exact prop names instead of leaving the model to guess them. Use matching object spreads to avoid drift:

```ts
const catalog = defineCatalog(schema, {
  components: {
    ...shadcnComponentDefinitions,
    ...tbaiComponentDefinitions,
  },
});

const registry = defineRegistry(catalog, {
  components: {
    ...shadcnComponents,
    ...tbaiComponentRegistry,
  },
});
```

This is the Phase 1 sketch. `submitResponse` (and the typed handler factory bound to the active assistant-ui host) is added in Phase 4B, so Phase 1 ships no dead catalog action. Do not make the catalog depend on a global runtime singleton.

### 5.2 Add TBAi-specific components only where they add real value

Use the standard 36 (with the Tauri-safe `Link` wrapper) first. Then add a small TBAi-owned layer for things that the stock set cannot represent well. Candidates:

- `Metric` / `MetricGrid` for concise KPI summaries;
- `CodeSnippet` using the existing TBAi code rendering path;
- `Markdown` only if it can reuse the existing Streamdown behavior without duplicating the ordinary text path;
- `Chart` only after selecting a maintained chart implementation and checking whether a chart dependency already exists in the repository.

Do not add Recharts, Three.js, React Flow or other specialist libraries just because the upstream example uses them. First deliver the 36 component library. Add a chart package only when the product requirement and bundle/maintenance cost are justified. Charts can be a separate catalog extension later.

### 5.3 Component guidance in the prompt

Prompt rules should encourage readable, product-quality composition:

- Use `Card` to group distinct sections, not to wrap every paragraph.
- Use `Stack` / `Grid` for responsive layouts and avoid fixed-width designs.
- Use `Table` for genuinely tabular data; avoid forcing a table for short lists.
- Use `Badge` / `Alert` to highlight status, not for decoration.
- Use inputs and buttons only when the user can perform a meaningful action.
- Keep forms compact, label inputs, and provide helpful validation messages.
- Avoid repeated content and unnecessary nested panels.
- Use `Tabs`, `Accordion`, `Dialog` and `Drawer` only where interaction benefits the user.
- Keep generated content responsive and usable in a narrow desktop pane as well as the full chat view.

---

## 6. Styling and TBAi theme integration

`@json-render/shadcn` ships its own component implementations. They are styled with Tailwind classes and use the Radix package. They will not automatically inherit every visual detail from TBAi's existing `components/ui/*`; styling parity needs a deliberate integration pass.

### Required Tailwind v4 source

`web/src/styles/globals.css` already contains Tailwind v4 imports and `@source` directives for installed Streamdown packages. Add the json-render/shadcn distribution to that same source list, with a path relative to `web/src/styles/globals.css`:

```css
@source "../../node_modules/@json-render/shadcn/dist/*.js";
@source "../../node_modules/@json-render/shadcn/dist/*.mjs";
```

Follow the existing `globals.css` pattern: explicit globs per extension, because Vite resolves `index.mjs` and `chunk-*.mjs` as well as the `.js` files.

Without this, Tailwind may not generate classes used only inside the installed package.

### Theme compatibility

Map/verify the package against TBAi's existing tokens before adding parallel colors. The current stylesheet already defines common shadcn tokens such as:

- `--background`, `--foreground`
- `--card`, `--card-foreground`
- `--popover`, `--popover-foreground`
- `--primary`, `--primary-foreground`
- `--secondary`, `--secondary-foreground`
- `--muted`, `--muted-foreground`
- `--accent`, `--accent-foreground`
- `--destructive`, `--destructive-foreground`
- `--border`, `--input`, `--ring`
- `--radius`

Verify that TBAi's theme generator supplies the tokens required by every standard component in both light and dark modes. Test the full selectable theme set at least with representative light/dark palettes. Add only missing token mappings; do not replace the theme system.

### Visual acceptance

- No horizontal page overflow for tables, grids, cards or long text.
- Components shrink correctly inside narrow message columns and workspace panels.
- Dialogs, drawers, popovers, tooltips and dropdowns render above the virtualized transcript and are keyboard-operable.
- Inputs have visible focus, disabled, invalid and selected states.
- Components remain legible in light, dark and custom themes.
- Styling does not affect existing tool cards, progress, compaction, Markdown, Mermaid, code blocks or composer layout.

### Dependency integrity

Before adding packages, inspect the complete dependency graph. The shadcn package currently declares dependencies such as `radix-ui`, `lucide-react`, `class-variance-authority`, `clsx`, `tailwind-merge`, `embla-carousel-react` and `vaul`. Check the resolved versions against TBAi's existing versions and ensure React, React DOM, Radix and the json-render packages resolve cleanly. Declare the three packages in both root and web manifests (§3.4), and keep the backend's imports to the shallow `/schema` and `/catalog` entries. Follow the project's context/dependency integrity rules; do not fix a duplicate context by adding Vite dedupe/aliases/overrides without evidence.

---

## 7. Streaming and output behavior

### 7.1 Model output contract

When GenUI is enabled, the Direct system instructions should tell the model:

1. Answer normally in text when a generated interface adds no value.
2. For useful UI, write the conversational introduction as normal text.
3. Open one ` ```spec ` fence and emit JSONL patch operations on separate lines.
4. Use only catalogued components, props, slots and actions.
5. Prefer incremental patches that build a valid tree progressively.
6. Keep prose outside the fence; do not put explanations or Markdown inside the JSONL patch block.
7. Finish the spec fence before the end of the response.
8. Use forms for actual user input, with field values bound to spec state. `submitResponse` exists only from Phase 4B; until then, do not tell the model to use a submit action.

The fence tags are dedicated: claim only ` ```spec ` (canonical) and ` ```ui-spec ` (alias), or another explicitly reserved tag if renamed. Never claim plain ` ```json ` or ` ```jsonl ` fences - ordinary JSON code blocks must keep rendering as code. The fence is ordinary Markdown text: no tool call, data part or stream protocol is involved. Matching is exact and case-sensitive: only lowercase `spec`/`ui-spec` are claimed; ` ```Spec ` falls through to an ordinary code block (fail-open).

Do not require a specific UI for every answer. Do not ask the model to put tool calls or approval requests inside a GenUI spec.

### 7.2 Streaming states

Support and test these states:

- No spec has arrived yet: show the existing streamed prose only.
- First valid root/children patches arrive: render as soon as enough spec exists.
- Additional patches arrive: update the same renderer without remounting the message/provider.
- Prose resumes after a spec block: render it with existing `MarkdownText` in its original message order.
- Multiple spec fences: each fence is an independent block with its own renderer and state, rendered in message order.
- Stream ends normally: final spec remains interactive.
- Stream is aborted/interrupted: preserve whatever valid UI has arrived and do not invent completion; retry should follow the existing TBAi run recovery behavior.
- Malformed/incomplete spec while streaming: keep rendering the last valid spec with a subtle "Building UI..." indicator; never flash an error or blank. On settle, keep the last good tree rendered, surface schema warnings in the Raw view, and show the raw/error view only when parsing failed or a render crash was caught (§7.5).

**Claim rule (authoritative, corrected 2026-12-12):** strict validation on every tick would kill progressive streaming. While streaming, render as soon as `root` exists, `elements[root]` exists, and at least ONE received element's `type` is known to the catalog (definitions + registry) - unknown types still render through the readable fallback and are reported as warnings, never blocking the block. Do not run `validateSpec()`/`catalog.validate()` per tick - `root` normally lists children that have not streamed yet, so the block would stay raw JSON until the last line.

**On settle:** run `autoFixSpec(spec, { lossy: false })` (the default is lossy `true`; pass `false` for the lossless-only pass), then `validateSpec()` and `catalog.validate()` and SURFACE any warnings in the Raw view. Do not block rendering on schema warnings - fall back to the raw/error view only when parsing fails or the error boundary catches a render crash.

**During streaming, keep last-valid props per node** (monotonic, no flicker): a later invalid patch must not clear a value that was already valid.

**Salvage only plain display nodes; never salvage broken expressions or forms.** An expression over a broken name can evaluate to an invented value, and a malformed form field can submit the wrong value - both fail closed with an error state instead.

**Ownership of these behaviours:** last-valid props -> `web/src/features/genui/parseSpec.ts` (merge patches into a per-node last-valid map and render from it); per-frame batching -> `web/src/features/genui/GenUIFence.tsx` (coalesce patches and re-render at most once per animation frame, one final render on settle); display-only salvage -> `web/src/features/genui/GenUIFence.tsx` for the block policy, with display wrappers in `web/src/features/genui/registry.tsx` (forms stay fail-closed).

**Known Streamdown streaming characteristics (evidence, not blockers):** the block parse cache is a single module-global entry, so two concurrent streams thrash it (measured ~31-35x); footnote/reference-link documents collapse to one block, losing incremental block reuse. Neither breaks the fence carrier. Evidence: `docs/phase-6-evidence.md`, `docs/phase-7-evidence.md`.

### 7.3 Parser details to prove

The fence path uses the official SpecStream compiler client-side (`createSpecStreamCompiler().push(chunk)` -> `{ result, newPatches }`; `compileSpecStream` for stored messages), never a TBAi JSONL parser. Source-study facts to verify at install time:

- `parseSpecStreamLine` returns null on any bad line and never throws;
- `applySpecStreamPatch` is deliberately tolerant (`replace` sets regardless of existence; only `test` throws);
- the compiler buffers the incomplete last line and returns a shallow copy, but `elements` is mutated in place.

Test invalid JSON lines, an unclosed fence, a fence that never produces a root, and replay of the same accumulated text after reconnect. Do not assume the parser surfaces an error if a line is silently discarded; the block component must surface its own fallback.

### 7.4 Renderer durability and budget (source-verified 2026-12-12)

- **Partial specs render safely, but holes are SILENT.** Missing root/root element renders null; missing children render null per slot; unknown types fall back to `registry[type] ?? fallback`, else warn and render null. TBAi's fallback (owner: `web/src/features/genui/registry.tsx`) is readable rather than a warning: it shows string `title`/`label`/`heading`/`text`/`value` props and the children. The renderer gives no loading affordance, so TBAi must show its own loading indicator while streaming.
- **Error isolation is per element and quiet.** The internal error boundary renders null with `console.error` only, and `Renderer` has NO `onError` prop. TBAi needs its own boundary and logging (through the existing logger entry points) so a failed generated block is visible and does not remove the surrounding message; the TBAi boundary resets when the raw spec source changes so a repaired spec can recover. If any part of the stack is lazy-loaded, a load failure is an error state with retry - never an empty block.
- **`useElementSignatures` is O(whole spec) per patch** with deep structural compares. Batch patches (at most one render per animation frame) and keep specs small; the SpecStream compiler's `elements` object is mutated in place, so do not expect free memoization from it.
- **`repeat` mounts every item (no virtualization)** and keys by index unless `repeat.key` is set. Use `repeat.key` and small arrays to avoid mis-association on reorder.
- **`evaluateStaticSpec` is bounded by `maxDepth`/`maxNodes`/`maxValues`** (the public options; there is no `maxStringLength`/`maxTextChars`). Use it as an optional bounded validation path for stored/untrusted specs, not as a security layer.
- **URL-bearing components need a TBAi policy.** 0.24.0 has no `imageOrigins`/`referrerPolicy` mitigation, so a model-chosen image URL can beacon. Wrap `Image`, `Avatar` and `Link` with an origin/URL policy. The library's URL sanitization (source study) allows `http:` and relative paths, which TBAi's Tauri rules block - the wrappers must enforce TBAi's rules.
- **Surface chrome (owner: `web/src/features/genui/GenUIFence.tsx`).** A compact toolbar provides a UI/Raw toggle, Copy Spec and Reset State. Raw view renders the same source through the existing code renderer; Reset State clears only this block's GenUI UI state. The wrapper is `min-w-0` and uses `@container` with grid columns collapsing to one column when narrow, so 3-4 column specs do not overflow TBAi's narrow chat panes. Empty Card/Stack/Grid shells are hidden while streaming; the Raw view keeps the original spec.
- **Raw/oversized view budget (owner: `web/src/features/genui/GenUIFence.tsx`).** The raw view must apply `boundCodeFence` from `web/src/components/assistant-ui/elements/codeFenceBudget.ts`: renderer-owned languages skip the code dispatcher's budget, so a huge spec fence would otherwise be tokenized in full.

### 7.5 Forgiving spec parser, source caps and last-good contract

Owner: `web/src/features/genui/parseSpec.ts` (new module). It is the only place that turns raw spec source into a spec; the renderer never parses text itself.

Accepted input formats, in order:

1. **RFC 6902 JSONL patches** - use the official SpecStream compiler (`createSpecStreamCompiler` / `parseSpecStreamLine`); never hand-roll a JSONL parser.
2. **A single JSON object** - either flat `{ root, elements }` or a nested tree converted with `nestedToFlat` from `@json-render/core` (confirmed export at 0.24.0).
3. **A bare `{ elements }`** - infer `root` as the first key of `elements` (deterministic insertion order, documented).
4. **Tolerance** - ignore blank lines. The official compiler already buffers the incomplete trailing line, so no extra trailing-line handling is needed. JSONL has no comment syntax, so do not invent comment support.

**Incremental compiler rule:** push only the append-only delta into `createSpecStreamCompiler`; on any non-append text (edit, reset, reconnect replay) reset the compiler and replay from zero. This is what keeps patches applied exactly once.

**Parser state** is the discriminated union `empty | ready { root, dropped, unused } | invalid { errors }`, mirrored from the OpenChamber study: `empty` before any usable spec, `ready` with the root plus dropped/unused counts, `invalid` with structured errors. Never represent a failure as an empty spec.

**Diagnostics** are JSON/Spec-specific (named-argument misuse, stray quote, dangling paren) rather than raw parser errors, so the Raw view tells the user what to fix.

**Prop robustness (owner: `parseSpec.ts`):** `@json-render/shadcn` prop schemas are Zod objects compiled with `z.core.$strip`, so unknown keys are silently dropped and a component can render as an empty box. Normalize only a small, high-confidence alias set - `Tabs.items -> tabs`, `Alert.description -> message`, `Alert.variant -> type`, `Table.headers -> columns`, `Button.text -> label` - and surface unknown-prop diagnostics in the Raw view. Do not invent dozens of aliases upfront; the diagnostics reveal real guesses during testing. Every catalog component also carries an `example`, so `catalog.prompt()` shows exact prop names.

On a parse failure the parser returns the last good spec plus the error; §7.2 owns the streaming indicator and the non-blocking settle pass. Never flash an error or blank while the stream is still producing - if no good spec exists yet, show the raw code view with the indicator.

**Pre-parse size caps (owner: `parseSpec.ts`; constants in `web/src/config/markdown.ts` beside the existing Mermaid caps):** a character cap (~120 KB) and an element cap (~300) are checked BEFORE parsing. An oversized block is not parsed or rendered; it degrades to the raw code view with a Copy Spec button. The numbers are config constants, never inline literals, and are tuned against real specs.

---

## 8. Data, state, and action behavior

### 8.1 Local state

Each GenUI block gets its own state namespace, held by the per-block store (§4.4). The store is seeded from `spec.state` on creation, and later `/state/*` patches are merged through `seededPaths` (§4.4); `initialState` is only passed when no store is used, because controlled mode ignores it. Bindings use JSON Pointer paths such as `/form/name` or `/filters/status`.

Expected v1 behaviors:

- Text inputs, text areas, select, checkboxes, radio groups, switches and sliders update local state.
- Tabs, toggles, toggle groups and conditional visibility respond to state.
- Repeated rows can be added/removed with `pushState` / `removeState`.
- Validation feedback from standard input `checks` is displayed inline.
- A component's local state does not leak to another block, message, thread or host.

### 8.2 Actions

Use built-in local actions wherever possible. Define the smallest useful app action set:

| Action | Purpose | v1 behavior |
|---|---|---|
| `setState` | Set an input or UI value | Local to this GenUI block |
| `pushState` | Add a form/list item | Local to this GenUI block |
| `removeState` | Remove a form/list item | Local to this GenUI block |
| `submitResponse` (deferred reply phase) | Submit a completed GenUI form/selection | Appends one normal user message in the active Direct thread and starts a normal assistant run when the thread is sendable |

The package also ships `validateForm`; use it with the standard input `checks` for form-level validation instead of hand-rolling validation.

Do not expose a generic `runTool`, `executeCode`, arbitrary URL callback or unrestricted app action. A model-generated button can ask TBAi to do something by sending a user message; the existing assistant can then invoke its tools and approvals normally.

### 8.3 Action-provider lifetime and duplicate prevention

`JSONUIProvider` receives handlers. Ensure the handler closure belongs to the current assistant-ui host, not a module-global `aui` handle. Use a per-host or per-block registry factory if necessary. Keep the catalog static and shareable; bind the runtime-specific handler at render time.

For `submitResponse`:

- serialize structured fields predictably (labels and values, not raw object dumps);
- trim empty fields and handle checkbox/radio/multi-select values;
- avoid sending an empty response;
- verify the correct current thread and `runConfig`;
- reject or disable while offline or while the runtime cannot accept a send;
- make the action idempotent for a given message/form submit;
- append ONE synthetic user turn built from all fields for a multi-decision form, never one message per control press;
- report failure inline without clearing the user's entered values.

---

## 9. History, reconnect, retries, and virtualization

These are primary acceptance requirements, not optional polish.

### History

The spec is ordinary Markdown text, so it persists, reloads and replays through the existing message pipeline with no new data part and no adapter work. Add a regression test that a message containing a spec fence reloads into the same rendered UI (deterministic replay - a spec is message text).

### Resume/reconnect

The existing resumable stream already replays text bytes; a partially streamed fence re-renders from the same accumulated text on reconnect. Reconnect replay is non-append text: reset the compiler and replay from zero (§7.5), never push a replayed prefix on top of existing patches. Verify no duplicate patch application and that the last-good tree matches the pre-disconnect UI.

### Retry and cancellation

Do not move retry/cancel ownership into json-render. Preserve the existing Direct stream status/recovery implementation. Test cancellation during a spec fence, retry after interruption, provider errors during a partial spec, and normal completion after one or more patches.

### Virtualized rows

Message rows can be mounted and unmounted as the user scrolls. Verify that:

- a GenUI block remount restores its state from the per-block LRU instead of wiping form values;
- the LRU entry is cleared when its message is removed and does not leak across conversations;
- overlays remain usable even when their trigger row is virtualized.

If the LRU does not cover a real case, extend the same bounded store - do not add a second state framework. Do not persist generated state into SQLite as a new business-data model unless a real product requirement emerges.

---

## 10. Implementation phases

All phases below are future implementation work. None are authorized by this document alone. Independent-audit remediation for the implemented GenUI surface is in §10A.

### Phase 0 — Compatibility spike and registry verification

**Goal:** Prove the exact package/API combination against this branch before broad wiring.

Tasks:

1. Confirm registry availability for the same mutually compatible versions of all three packages (proposed `0.24.0`).
2. Install only after implementation approval; inspect the resolved lockfile tree, including `radix-ui`, React, React DOM, Zod, Tailwind-related packages and any duplicated context-bearing packages. Expect `radix-ui` to dedupe with TBAi's 1.8.1 while `lucide-react` does NOT (shadcn wants `^0.564`, TBAi has 1.89.0, so a second copy installs); record the bundle cost instead of deduping by alias.
3. Build a small isolated TypeScript proof using the actual TBAi versions: import catalog schema, all shadcn definitions/implementations, `defineCatalog`, `defineRegistry`, `JSONUIProvider`, `Renderer`, `createSpecStreamCompiler`, `nestedToFlat` and `createStateStore`. Use the verified provider contract: `JSONUIProvider` requires `registry`; the spec goes to `<Renderer>`.
4. Register a trivial `spec` fence renderer in `STREAMDOWN_RENDERERS` and prove Streamdown selects it by language in BOTH Direct and OpenCode message rendering, with no backend change.
5. Prove the existing stream/settlement path is untouched: no new data parts, no route change, and progress/compaction/tools/errors/abort still behave.
6. Prove a message containing a spec fence persists, reloads and replays as identical Markdown text.
7. Test the forgiving parser formats: JSONL patches, flat JSON, nested JSON via `nestedToFlat`, bare `{elements}`, blank/comment lines and the incomplete trailing line.
8. Test one stateful input across patches, and verify no state reset when the spec grows. Assert that a spec-declared default value (from `spec.state`) actually renders in the seeded store, including the late case: a `/state` patch arriving AFTER root renders its default. Also verify silent holes while streaming (TBAi loading affordance required) and per-element errors (`console.error` only; TBAi boundary required).
9. Verify the existing send path (`aui.thread().append(...)` guarded by the composer's sendability rules) works from a GenUI action in the right host.
10. Test the per-block LRU: scroll-away/scroll-back restores form state, and the entry clears with the message.
11. Verify shadcn CSS classes are emitted with TBAi's Tailwind v4 source path and that core theme variables render correctly.
12. Exercise the claim rule: lenient while streaming (`root` + `elements[root]` + known received types), and a non-blocking settle pass (`autoFixSpec({ lossy: false })` -> `validateSpec` -> `catalog.validate`; warnings in the Raw view, no render block).
13. Confirm `nestedToFlat` and `createStateStore` import from `@json-render/core@0.24.0`, and that `mode: "chat"` is deprecated in favour of `inline`.
14. Measure the 36-component prompt size (Phase 0 measured 25,528 characters) and confirm the on-demand delivery path (OpenCode skill + Direct toggle).
15. Assert the generated `catalog.prompt({ mode: "inline" })` guidance tells the model to wrap patches in the ` ```spec ` fence (the custom rules already require it), and run one real-model request proving the model actually emits the fence.
16. Establish deterministic fence/block identity: Streamdown's `CustomRendererProps` has no ordinal or AST offset. Prove matching the fence start index in the message text from `useMessagePartText()` or a counter context from `MarkdownText`, and document the identical-fence fallback (§4.3).

**Exit criteria:** the three packages typecheck and render together through the fence in both modes; parser formats and claim rule behave; ordinary text/tool/data parts still work; the deferred submit bridge's append path is deferred to Phase 4B (the existing composer tests already cover the `aui.thread().append(...)` path); history/replay, LRU state and virtualization behavior are understood. Any failed point must be resolved or explicitly documented before Phase 1.

### Phase 1 — Package integration, catalog and visual foundation

**Goal:** Establish the complete GenUI feature foundation.

Likely changes:

- `web/package.json` and `bun.lock`: exact aligned versions of the three packages.
- `web/src/styles/globals.css`: add the shadcn distribution Tailwind `@source` directive.
- New `src/shared/genui/catalog.ts`: full 36-component catalog plus TBAi action schema and descriptions (zero-React).
- New `src/shared/genui/prompt.ts`: catalog-generated guidance and the staleness test (zero-React).
- New `web/src/features/genui/registry.tsx`: corresponding component registry and action factory bound to the active host.
- New `web/src/features/genui/types.ts`: fence/spec types and parser result types.

Tasks:

1. Keep catalog and registry names in one source of truth; test that every catalog component is registered and that the shipped guidance matches the catalog (staleness test).
2. Include all standard shadcn definitions and implementations.
3. Add custom components only where the stock library is insufficient and a real implementation exists. Wrap `Image`, `Avatar` and `Link` with the URL/origin policy (moved here from Phase 0 by the audit: it is product code, and 0.24.0 has no `imageOrigins`/`referrerPolicy`).
4. Verify CSS tokens, theme variants, narrow-column layouts and overlays.
5. Record the dependency decision in `docs/decisions.md` as required by AGENTS.
6. Add the small prop-alias normalizer in `parseSpec.ts` (§7.5) and surface unknown-prop diagnostics in the Raw view; do not grow the alias map beyond the five high-confidence entries without evidence.
7. Require an `example` on every catalog component so `catalog.prompt()` shows exact prop names.
8. Harden the `GenUIFence` wrapper for narrow panes: `min-w-0`, `@container` with grid columns collapsing to one column, and hide empty Card/Stack/Grid shells while streaming (Raw view keeps the original spec).
9. Add the prompt rule preferring structured props over invented `className` utilities.

**Exit criteria:** full catalog passes schema validation with an `example` on every definition, full registry renders fixture specs, full shadcn set can be selected by the model prompt, and the component gallery passes theme/layout tests including narrow-pane container queries.

### Phase 2 — Fence renderer, parser and streaming states

**Goal:** Render progressively streamed specs from the dedicated fence in both chat modes.

Likely changes:

- `web/src/components/assistant-ui/elements/streamdownGenUI.tsx`: thin lazy wrapper with retry.
- `web/src/components/assistant-ui/elements/streamdownRenderers.ts`: register the wrapper for the reserved fence tags.
- `web/src/features/genui/GenUIFence.tsx`: block component (provider, renderer, toolbar, boundary).
- `web/src/features/genui/parseSpec.ts`: forgiving parser, last-valid merge and caps.
- `web/src/features/genui/stateStore.ts`: per-block `createStateStore(spec.state)` LRU with `seededPaths`.
- `src/shared/genui/prompt.ts` plus the OpenCode skill and the Direct toggle.
- `web/src/config/markdown.ts`: source caps beside the Mermaid caps.
- The existing context/prompt assembly owner for the on-demand guidance seam.

Tasks:

1. Claim only the reserved tags; never `json`/`jsonl`; keep the claim rule (lenient while streaming, non-blocking settle pass).
2. Parse JSONL through the SpecStream compiler, plus flat/nested JSON and bare `{elements}`.
3. Keep last-good while streaming with the "Building UI..." indicator; show raw/error only on parse failure or a caught render crash.
4. Wire the catalog-generated guidance through the on-demand path (OpenCode skill + Direct Chat toggle) into the current Direct generation-instruction seam. Never append it to every turn.
5. Keep model output optional: text-only remains the default.
6. Test text-only, one fence, multiple patches, prose after UI, tool calls interleaved, invalid/incomplete spec, abort and retry.
7. Verify no backend change and no new stream parts.
8. Prove lazy loading: the startup chunk does not grow by the GenUI stack, the fence loads on first use, and a load failure shows an error with retry - never an empty block.

**Exit criteria:** both chat modes render the same streamed fence UI; all existing stream lifecycle tests remain green; there is no GenUI endpoint, runtime or data part.

### Phase 3 — Surface chrome, state and virtualization

**Goal:** Make a rendered block durable and inspectable.

Likely changes:

- `web/src/features/genui/GenUIFence.tsx`: toolbar, boundary, batching.
- `web/src/features/genui/stateStore.ts`: bounded per-block store.
- `web/src/features/genui/registry.tsx`: fallback and display wrappers.

Tasks:

1. Add the readable unknown-component fallback.
2. Add the block error boundary (reset on rawCode) and logging.
3. Add the compact toolbar: UI/Raw, Copy Spec, Reset State.
4. Add the per-block state LRU keyed by host/conversation/message/block (§10A item 1); prove remount restoration.
5. Verify pre-parse caps degrade to the raw view with Copy Spec.
6. Verify responsive/theme behavior of the component gallery.
7. Add DOM tests through `MarkdownText`.
8. Add the reasoning-context DOM test: a spec fence inside reasoning renders plain code, outside renders UI.

**Exit criteria:** a streamed spec survives scrolling, reload and error states; the raw view is always available; no state leaks across blocks.

### Phase 4A — Interactive controls (local)

**Goal:** Make the standard shadcn controls functional without any server round-trip.

Tasks:

1. Prove local state updates for `Input`, `Textarea`, `Select`, `Checkbox`, `Radio`, `Switch`, `Slider`, `Tabs`, `Toggle` and repeated sections.
2. Exercise visibility and validation using the documented `visible`, checks and `validateForm` APIs.
3. Keep every action local: no action may call the server, a tool or the AI.
4. Preserve entered values across streaming patches and virtualized remounts (or the bounded per-block store from §4.4).

**Exit criteria:** a model-generated form can be filled and validated locally; standard local state controls work without a server round-trip; no reply path exists yet.

### Phase 4B — Form-to-chat submission (deferred reply phase)

**Goal:** Send one completed GenUI form back as one ordinary user message.

Tasks:

1. Add `submitResponse` as the one app-owned action that bridges to the current Direct thread.
2. Match the app's current composer availability/send guards and runConfig behavior.
3. Keep all actual tool execution behind the normal assistant response, AI SDK tool layer and approval cards.
4. Preserve entered values and show a useful inline error when a submit cannot be accepted.
5. Collect all decisions and append ONE synthetic user turn, never one message per press.

**Exit criteria:** a model-generated form can be submitted as exactly one user message in the correct conversation, with clear blocked/error states.

### Phase 5 — History, virtualization, recovery and complete UX

**Goal:** Make GenUI dependable as a normal part of chat, not a demo-only stream.

Tasks:

1. Add a history regression test (the fence is just text; no serialization work is expected).
2. Add resumable-stream tests proving replay applies patches exactly once.
3. Prove the per-block LRU restores form state across virtualized remounts and clears with the message.
4. Add responsive/theme visual tests for the standard component gallery.
5. Test several simultaneous Direct hosts with different conversations to prove action/state isolation.
6. Exercise retries, partial output, aborts, provider errors, empty answers and text-only answers.
7. Add a large-spec budget test: batched patch application, `repeat.key` item identity, bounded `evaluateStaticSpec` limits, and pre-parse cap degradation to the raw view.
8. Tune the model prompt against several providers/models to improve component selection and layout quality without adding provider-specific code.

**Exit criteria:** all listed end-to-end scenarios pass; generated UI is reliable after reload, reconnect and scrolling; the existing chat feature set remains intact.

### Phase 6 — OpenCode parity (same fence carrier)

**Goal:** Prove the one fence carrier renders in OpenCode Chat without touching its runtime.

Tasks:

1. Confirm OpenCode messages render through the same `MarkdownText`/Streamdown renderer registry.
2. If they do not, fix the shared Markdown path - never add a second GenUI pipeline.
3. Preserve OpenCode permissions, questions, cancellation, session ownership and quarantine.
4. Add OpenCode fixture tests for a spec fence rendering, plus a no-change test for its tool/approval UI.

**Exit criteria:** the same fence renders in both modes from the same registry, with OpenCode runtime and permissions unchanged.

---

## 10A. GenUI independent-audit remediation (2026-12-13)

Independent audit of the implemented GenUI surface, not Phase 0. Each item is one small commit in the phase named at the end, with its test in the same commit. Locations were re-checked against the tree on 2026-12-13.

### 1. P2 - LRU key omits conversation/host identity

- **Location:** `web/src/features/genui/stateStore.ts:17-19` (`blockStateKey`), consumed at `web/src/features/genui/GenUIFence.tsx:141-143`.
- **Fix:** extend the key to `blockStateKey(hostId, conversationId, messageId, identity)` -> `${hostId}:${conversationId}:${messageId}:${identity}`. The collision fix is a PER-PROVIDER host id, created once per `AssistantRuntimeProvider` instance (WeakMap keyed by the runtime object, or a context value) so it survives remounts inside one host but differs between hosts. The conversation id source is the existing `resolveThreadConversationId` (`web/src/lib/thread-conversation-id.ts`) fed from `useAuiState((s) => s.threadListItem)` - the same source `DirectViewportBridge` and `runtime.ts:344-347` use; no new identity concept.
- **Alternative considered:** one cache instance per host (cleaner isolation, but it moves the cache out of module scope and needs context plumbing); a conversation-only key (fails when the same thread is shown in two hosts).
- **Product note:** isolating the SAME message per host is a choice, not an inevitability - sharing state between two views of one conversation could be desirable. Isolation wins here because a hidden submit must not flip another pane's submitted flag; revisit only with an explicit UX decision.
- **Acceptance test:** in `tests/dom/genui/genui-durability.test.tsx`, mount the SAME message id in two hosts, edit in A, assert B is unchanged, submit in A, assert B's submitted flag is still false. The current two-host test uses different message ids and is vacuous for this bug.
- **Risk:** a host id that changes on remount loses form state. Derive it once per provider and add a remount assertion.
- **Ordering:** Phase 5, one commit.

### 2. P2 - Settle validation can run on stale parser output

- **Location:** `GenUIFence.tsx:131-133` parses `throttledCode`; the settle effect at `:196-201` compares and records `code`.
- **Fix:** gate the pass on the parsed source: run only when `throttledCode === code && !isIncomplete`, record `settledSource.current = throttledCode`, and add `throttledCode` to the effect deps. Ensure the throttle flushes the final value on completion.
- **Alternative considered:** a separate unthrottled parse on settle (correct, but it duplicates parsing and can disagree with the rendered spec).
- **Acceptance test:** a final chunk containing a validation issue arrives while the throttle is mid-flight and completion follows; assert exactly one settle pass runs on the FINAL source (`throttledCode === code`), the Raw view shows that source's diagnostics, and a later change still triggers a new pass.
- **Risk:** if the throttle never emits the final value, settle never runs - assert the flush.
- **Ordering:** Phase 3, one commit.

### 3. P2 - Parser diagnostics not surfaced

- **Location:** `GenUIFence.tsx:289-315` (`rawView` renders only `parsed.errors` and `settleWarnings`); `parseSpec.ts:257-265` already returns `warnings`, `unused` and `dropped`.
- **Fix:** in the Raw view, render the ready-state diagnostics separately from settle warnings: normalized/unknown props (`warnings`), unused element keys (`unused`) and the dropped-patch count. Cap the list and show a remainder count.
- **Alternative considered:** console-only logging (rejected: the user cannot see or fix it).
- **Acceptance test:** through the actual fence UI, cover all three lists: an unknown prop (e.g. `Card.titel`) for `warnings`, an invalid JSONL line for the dropped-patch count, and an orphan element for `unused`. A clean spec shows none.
- **Risk:** noisy output on large specs - the cap handles it.
- **Ordering:** Phase 3, one commit.

### 4. P2 - Direct toggle is global and sticky

- **Location:** `web/src/features/chat/state/genUiToggle.ts:18-22`, read at `web/src/runtime.ts:30` and `web/src/components/Composer.tsx:15`.
- **Decision (recommended): scope per conversation.** Keep `Record<conversationId, boolean>` (a draft key before the first send), default off. Reason: the guidance is a per-send system-prompt cost - 25,528 characters, measured - and a global sticky flag silently taxes unrelated chats. UI wording: "GenUI guidance (this chat)" with the tooltip "Adds the component catalog to this conversation's system prompt".
- **Alternative considered:** keep it global, rename it "GenUI guidance (all Direct chats)" and persist it. Simpler, but the cost follows the user into every later conversation.
- **Acceptance test:** enable in conversation A, send in B, and assert at the request boundary that B's outgoing `/api/chat` body has `genui !== true` (the field validated in `src/lib/validation.ts:61-63` and read in `src/routes/chat/validate-and-resolve.ts:84`); the lower-level guard remains `composeLayerAInstructions` output (`tests/unit/context/layer-a-genui.test.ts`). Return to A and assert it is still on for the session.
- **Risk:** re-enabling per chat is friction - the tooltip explains the cost.
- **Ordering:** Phase 2, one commit.

### 5. P3 - Clipboard failure is unhandled

- **Location:** `GenUIFence.tsx:261-265` (`copySpec`).
- **Fix:** handle both a missing clipboard and a rejected `writeText`: `.then` -> copied, `.catch` -> a visible "Copy failed" state (destructive text, reset on the same timeout). Never swallow the rejection.
- **Alternative considered:** a hidden textarea + `execCommand("copy")` fallback (legacy, not worth it).
- **Acceptance test:** cover BOTH branches - mock `navigator.clipboard.writeText` to reject, click Copy Spec, assert the failure state; then remove `navigator.clipboard` entirely and assert the same visible failure (a `.catch` alone never runs on the short-circuited optional chain); assert no failure state when the write resolves.
- **Risk:** timer flakiness - use fake timers or `waitFor`.
- **Ordering:** Phase 3, one commit.

### 6. P3 - Settle warnings survive a source change (pre-existing)

- **Location:** `GenUIFence.tsx:195-212` - `settleWarnings` is replaced only when the next pass runs; the `settledSource`/`isIncomplete` early returns can leave the previous source's warnings visible.
- **Fix:** clear `settleWarnings` immediately when `code` changes (a small effect on `code`, or clear before the early returns), so warnings always describe the current source.
- **Alternative considered:** keying the warnings by source and rendering only on a match (equivalent, more state).
- **Acceptance test:** render source A with a warning, change to source B (clean or still throttled), assert A's warning is gone before B's settle pass completes; B's pass then shows only B's warnings.
- **Risk:** an extra render per delta - clear only when the source actually changed.
- **Ordering:** Phase 3, one commit (with item 2).

### 7. P2 - Form validation does not block submission

- **Location:** `web/src/features/genui/submitResponse.ts:108-133` (`createSubmitResponseHandler` only trims empty fields via `serializeResponse`); the surface renders validation but does not gate on it. json-render's docs warn that `validateForm` does not prevent the next action from submitting.
- **Fix:** the handler enforces validation before appending: read the validation result the surface already computes (or run the catalog checks over the bound values) and, while invalid, set `onStatus({ kind: "error", message: ... })` with the field errors and return without calling `thread().append()`. Keep the existing empty/running/offline/send-disabled gates first.
- **Alternative considered:** rely on the UI disabling the submit button - not sufficient: a generated spec can wire any button to the action, and keyboard/programmatic submits bypass a disabled visual.
- **Acceptance test:** an invalid form (bad email in an `Input` with `checks`) appends NO user message and shows the inline error; a valid one appends exactly one. Count `thread().append` calls, not just the status.
- **Risk:** validation state may be stale at submit; read it synchronously from the same store snapshot the form renders.
- **Ordering:** Phase 4B, one commit.

### 8. P2 - GenUI guidance not snapshotted per logical send

- **Location:** `web/src/runtime.ts:505` reads the live `useGenUiToggleStore.getState().enabled`, while the per-send snapshot (`sendKey`, around `:455`) already fixes provider/model/reasoning/operation.
- **Fix:** include the GenUI flag in the same per-send configuration snapshot, so continuation requests reuse the value captured at send time.
- **Alternative considered:** freeze the toggle in the composer - it still races with continuations triggered outside the composer.
- **Acceptance test:** send with GenUI on, toggle it off, let a continuation request fire, and assert the continuation body still carries `genui: true` (and the reverse).
- **Risk:** a stale snapshot across a genuinely new send; key it by the existing `sendKey` so a new send re-reads.
- **Ordering:** Phase 2, one commit.

### 9. P2 - Mutable work during render

- **Location:** `GenUIFence.tsx:133` (`parser.push(throttledCode)` inside `useMemo`) and `:220-221` (`stateCache.ensure()/get()` during render, mutating the module LRU).
- **Fix:** make render idempotent: move `parser.push` to a ref updated in a layout effect (or use an immutable parse of the throttled source), and make LRU access pure during render - read-only `get` in render, `ensure` in an effect (the provider mounts after commit anyway).
- **Alternative considered:** prove safety under StrictMode double-render, interrupted rendering and remount. Prefer the redesign; the proof is brittle and does not fix double mutation.
- **Acceptance test:** mount under StrictMode and assert one UI result and one parser advance; mount a fence that unmounts before commit and assert no LRU entry was created.
- **Risk:** a layout-effect parse adds one frame of latency; acceptable for a fence block.
- **Ordering:** Phase 2, one commit.

### 10. P2 - Submission reports success before transport success

- **Location:** `submitResponse.ts:127-133` sets `{ kind: "sent" }` right after `thread().append()` (which returns void); `GenUIFence.tsx:245` flips the block's `submitted` flag and `:375` shows "Response sent.".
- **Fix:** word it as "added to conversation", not sent; subscribe to the thread's send error the way the composer does and clear/mark the block failed when the runtime reports one. Keep block-level idempotency (no duplicate append on retry).
- **Alternative considered:** await a transport promise - `append()` does not expose one in this AUI version, so the error subscription is the available signal.
- **Acceptance test:** force a send error after append; assert the UI shows a failure state and the submitted flag is cleared (or marked failed), and that retrying appends once, not twice.
- **Risk:** thread error state may also describe a previous run; match it to the append's operation/time window.
- **Ordering:** Phase 4B, one commit.

### 11. P3 - Repeat runtime budget

- **Location:** the live render path (no `evaluateStaticSpec` limits applied) and `repeat` in `@json-render/react`, which maps the whole array into elements.
- **Fix:** cap rendered repeat items with the config constant `GENUI_MAX_REPEAT_ITEMS` (beside the other caps in `web/src/config/markdown.ts`) and show a visible "showing first N of M" note; alternatively enforce the item budget at parse time so an oversized spec degrades to the Raw view.
- **Alternative considered:** rely on the source caps only - they bound the text, not the mounted element count after `repeat` expansion.
- **Acceptance test:** a 500-item array renders at most N items with the note, and no more than N item components mount.
- **Risk:** legitimate large tables lose rows - the note and the Raw view keep the data accessible.
- **Ordering:** Phase 3, one commit.

### Record corrections

- **Phase 1 status:** restate as "accepted with documented open items". The earlier "PERFECT" wording overstated it: only 12/36 components have examples, and the browser gallery remains open. History elsewhere is not rewritten.
- **Stale open item removed:** "Copy/Reset DOM cases" is closed - both exist at `tests/dom/genui/genui-surface.test.tsx:294` (Reset State) and `:318` (Copy Spec).
- **Line 1091:** verified at character level - it already contains U+00A7 twice ("§4.2, §13"). The display drops the glyph; inserting it again would duplicate it, so no text change was made.

---

## 11. Test and acceptance matrix

| Area | Required cases | Expected result |
|---|---|---|
| Package integration | exact package set; TypeScript; dependency tree; React context identity; startup bundle | one clean compatible dependency graph; no duplicated runtime/context; the GenUI stack stays in its async chunk |
| Catalog | all 36 definitions and matching implementations; custom actions; props/slots/events | catalog and registry stay in sync; generated specs validate |
| Streaming | text-only; prose + spec; multiple patches; multiple text sections; incomplete fence; malformed patch | normal prose preserved; UI updates progressively; no crash |
| Streaming claim | partial root/children; unknown received type; settle warnings | lenient render while streaming; settle warnings surfaced in Raw without blocking; no per-tick `validateSpec` |
| Spec parsing | JSONL patches; flat JSON; nested JSON; bare `{elements}`; blank lines; incomplete trailing line; oversized source | all formats normalize to one spec; no crash on the trailing line; oversized degrades to raw view + Copy Spec |
| Renderer durability | silent missing child; element throws; large spec; repeated rows; reasoning fence; lazy-load failure | TBAi loading affordance; TBAi boundary logs; batched patches; `repeat.key` identity; reasoning renders code; retry never empty |
| URL policy | model-chosen `http:`/external `Image`/`Avatar`/`Link` | blocked or rewritten by the TBAi wrapper policy |
| Guidance delivery | GenUI off/on in Direct; OpenCode skill load | no catalog tokens in normal turns; generated guidance matches catalog (staleness test) |
| Forms phasing | local edits; reply bridge absent/present | local interactivity works in 4A; one synthetic turn only in 4B |
| Existing stream parts | progress, compaction, tool calls, tool results, reasoning, step boundaries | unchanged display and lifecycle behavior |
| Error/abort | provider error before/after a fence; abort mid-fence; retry; reconnect | partial valid spec preserved; existing recovery contract remains authoritative |
| Message ordering | prose → fence → prose; tool → fence; multiple fences separated by text | each fence renders in order with its own renderer/state |
| State | bindings, defaults arriving after root, repeated rows, conditional visibility, validation, user-edited paths | defaults render once, user edits are never overwritten, and state stays scoped to the block (LRU) |
| Form submission (4B) | empty form, valid form, invalid form, double click, active run, offline state | exactly one valid user message or a clear blocked/error state |
| History | save, close, reopen, reload, older history page | fence text reloads and renders identically |
| Resumption | detach, resume, replay full/partial text | no lost or duplicate patch application |
| Virtualization | scroll away/back, many rows, live streaming, overlay open | state restored from the LRU after remount; no cross-conversation leaks |
| Host isolation | multiple Direct hosts and threads | no cross-thread spec, state, action or form submission |
| Styling | light/dark/themes, narrow width, tables, overlays, focus/disabled/error | no clipping/overflow; visual style consistent with TBAi |
| Regressions | existing Direct chat, tools, approvals, Markdown, Mermaid, progress, compaction, retry, composer | all remain functional |
| OpenCode | same fence renders in OpenCode Chat; tool/approval UI unchanged | runtime, permissions and quarantine remain isolated |

### Exact repository verification gates

After implementation, use the repository's documented commands. At minimum:

```bash
bun run typecheck
bun run lint
bun run format:check
bun run build
bun run test
bun run test:dom
bun run verify
```

`bun run verify` already sequences typecheck, lint, format, test-location check, build, unit/integration tests, lifecycle suites and DOM contracts. Follow `docs/engineering-quality.md`: do not substitute bare `bun test` for the scoped `bun run test`. Add targeted tests under the repository's `tests/` structure, not inside application source. Add browser E2E coverage for a real stream, history reload and virtualized scroll behavior where appropriate, plus form submit once Phase 4B lands.

The implementation agent must report commands, exit codes, branch and commit. The independent review must inspect the pushed diff and verify the tests; an agent summary alone is not evidence.

---

## 12. Proposed file map

This is the expected change surface, subject to exact ownership checks during implementation.

| File/path | Expected responsibility |
|---|---|
| `package.json` (root) | Declare the same three exact json-render dependencies for the shared `src/shared/genui/` modules compiled by the backend. |
| `web/package.json` | Add the three exact json-render dependencies. |
| `bun.lock` | Resolve and pin the complete dependency graph. |
| `web/src/styles/globals.css` | Add `@source` for `@json-render/shadcn/dist`; add only missing theme-token mappings. |
| `src/shared/genui/catalog.ts` | Zero-React shared catalog: full 36-component catalog, custom component schemas and action descriptions. |
| `src/shared/genui/prompt.ts` | Catalog-generated guidance, TBAi generation rules and the staleness test; imported by the web toggle and the OpenCode skill. |
| `web/src/features/genui/registry.tsx` | Standard shadcn implementations, TBAi custom renderers (including the display-only salvage wrappers and the readable unknown-component fallback), URL policy wrappers and the action factory bound to the active host. |
| `.opencode/skills/genui/SKILL.md` | Project skill that delivers the same catalog-generated guidance on demand in OpenCode/Code mode; never per-turn. |
| `web/src/features/genui/urlPolicy.ts` | Origin/URL policy used by the Image, Avatar and Link registry wrappers. |
| `web/src/features/genui/parseSpec.ts` | Forgiving multi-format spec parser (JSONL patches, flat/nested JSON via `nestedToFlat`, bare `{elements}`), trailing-line tolerance, pre-parse size caps, last-valid merge and last-good result. |
| `web/src/features/genui/stateStore.ts` | Per-block `createStateStore(spec.state)` instances with `seededPaths`, in a bounded in-memory LRU keyed by host/conversation/message/block (§10A item 1). |
| `web/src/features/genui/GenUIFence.tsx` | Stable per-block provider, spec renderer, per-frame patch batching, last-good state, display-only salvage policy, error boundary (resets on rawCode), compact toolbar (UI/Raw, Copy Spec, Reset State), reasoning plain-code gate and fallback state. |
| `web/src/config/markdown.ts` | GenUI source caps and `GENUI_STATE_LRU_SIZE` beside the existing Mermaid caps. |
| `web/src/components/assistant-ui/elements/streamdownRenderers.ts` | Register `streamdownGenUI` for the reserved `spec`/`ui-spec` fences; the single carrier for both chat modes. |
| `web/src/components/assistant-ui/elements/streamdownGenUI.tsx` | Thin lazy wrapper: dynamic import of `GenUIFence`, mermaid-style retry, never an empty block. |
| Existing context/prompt assembly owner | Add catalog-generated guidance through the current system prompt seam only when GenUI is enabled. |
| `tests/unit/web/` | Catalog (shared), parser, renderer, actions, state, guidance-staleness and backend import-boundary tests. |
| `tests/dom/` | Mounted Streamdown fence / provider / renderer contract tests. |
| `tests/e2e/` | Streamed fence in both modes, history reload, virtualized scroll and form submission (4B) coverage. |
| `docs/decisions.md` | Record the dependency and architecture decision as required by `AGENTS.md`. |

Avoid scattering GenUI-specific logic into the composer, generic tool renderers, OpenCode feature or general runtime. Keep it grouped under `features/genui` with only the minimal shared chat integration points.

---

## 13. Risks and decisions to close in Phase 0

| Risk | Why it matters | Required resolution |
|---|---|---|
| Fence claiming | A custom fence renderer intercepts Markdown code blocks. | Claim only `spec`/`ui-spec`; DOM tests prove `json`/`jsonl` still render as code. |
| Parser format ambiguity | JSONL, flat JSON, nested JSON and bare `{elements}` can overlap. | One parser owner (`parseSpec.ts`) with ordered detection and unit tests per format. |
| OpenCode Markdown divergence | OpenCode may render through a different pipeline. | Verify the shared Streamdown registry in Phase 6; fix the shared layer, never add a second pipeline. |
| Per-block state LRU | Form state can be lost on remount, or the LRU can grow unbounded. | Bounded LRU keyed by host/conversation/message/block (§10A item 1), cleared with the message; remount and two-host tests. |
| Form submission during busy/offline states | A generated button must not bypass current composer controls. | Reuse the established AUI thread append flow and existing sendability guards. |
| Package styling differs from TBAi primitives | Package components are bundled implementations, not TBAi's own components. | Verify tokens and visual quality; add limited TBAi wrappers only where needed. |
| Bundle/dependency growth | shadcn brings several packages and overlays/carousel support. | Inspect production bundle and resolved tree; keep one package set and avoid extra chart/3D libraries in v1. |
| 0.x API movement | json-render is pre-1.0 and active. | Exact version pin, lockfile review, compatibility tests before any update. |
| Invalid model specs | The model may emit malformed JSON or unsupported component props. | Parsing fallback, catalog warnings in Raw view and inline error; preserve the rest of the chat. |
| Silent streaming holes | Missing children render null with no affordance. | TBAi loading indicator while streaming; partial-spec tests. |
| No `Renderer` `onError` | Per-element errors only `console.error`. | TBAi-owned boundary + logger; inline fallback. |
| O(whole spec) signature pass | Large specs streamed line-by-line can drop frames. | Batch patches per frame; keep specs small; budget test. |
| `repeat` has no virtualization | Many items mount at once and index keys mis-associate. | Use `repeat.key`; document item caps. |
| Model-chosen URLs beacon | 0.24.0 has no `imageOrigins`/`referrerPolicy`. | Origin/URL policy in the Image/Avatar/Link wrappers. |
| Duplicate `lucide-react` | shadcn wants `^0.564`, TBAi has 1.89.0. | Measure the second copy's bundle cost; do not alias/dedupe without evidence. |
| Prompt token tax | Always-on catalog guidance costs every turn (25,528 characters, measured). | On-demand skill/toggle + staleness test. |
| Provider API misuse | `JSONUIProvider` requires `registry`; the spec belongs on `Renderer`. | Pin the verified contract in tests. |

### Deliberate non-goals for v1

- Replacing assistant-ui or AI SDK.
- Adding a second chat endpoint, transport or message database.
- Automatically making every model response a card.
- Allowing generated components to execute arbitrary source code.
- Allowing generated UI to bypass existing tools and approval flows.
- Adding Recharts/Three.js/React Flow before a real requirement and dependency review.
- Forcing OpenCode to share Direct's stream pipeline.
- Upgrading the frozen assistant-ui train as part of this task.

---

## 14. Final recommendation and approval boundary

Proceed with the package combination **`@json-render/core` + `@json-render/react` + `@json-render/shadcn`**, initially at one exact, mutually published version set (target `0.24.0`). Use all 36 standard shadcn components from the start. Add a small TBAi-owned extension only where the stock component library cannot express a useful product UI.

The stable product architecture is:

- AI SDK v7 generates normal text and a dedicated fenced spec; no stream transform is involved.
- Streamdown renders the reserved fence through `STREAMDOWN_RENDERERS` in both Direct and OpenCode Chat.
- assistant-ui owns transport, messages, thread state, tool calls, approvals and history.
- `@json-render/react` renders the parsed spec inside the fence.
- `@json-render/shadcn` supplies the visible controls and layouts.
- `@json-render/core` supplies the shared catalog, prompt, parsing helpers and validation.
- Local actions update form/UI state; in the deferred reply phase, one submit action sends the user's response through the existing Direct thread runtime.

**Implementation remains unapproved.** The first authorized coding task should be Phase 0 only. Do not install packages, edit code, alter lockfiles, commit or push until the owner explicitly approves implementation.

---

## 15. Research sources

### Official json-render documentation

- [Introduction](https://json-render.dev/docs)
- [Quick Start](https://json-render.dev/docs/quick-start)
- [AI SDK integration and inline mode](https://json-render.dev/docs/ai-sdk)
- [Catalog API](https://json-render.dev/docs/catalog)
- [Registry API](https://json-render.dev/docs/registry)
- [React API](https://json-render.dev/docs/api/react)
- [Core API](https://json-render.dev/docs/api/core)
- [shadcn API and complete component list](https://json-render.dev/docs/api/shadcn)
- [Streaming](https://json-render.dev/docs/streaming)
- [Data binding](https://json-render.dev/docs/data-binding)
- [Releases / v0.24.0 changelog](https://github.com/vercel-labs/json-render/releases)

### Upstream source files studied (`vercel-labs/json-render`, `main` at `bcf640a72b9bec62d43d340de8c38b4c1dddcb3e`)

- [`packages/core/package.json`](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/core/package.json)
- [`packages/core/src/types.ts` — SpecStream compiler and spec types](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/core/src/types.ts)
- [`packages/core/src/schema.ts` — catalog API and validation schema](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/core/src/schema.ts)
- [`packages/core/src/spec-validator.ts`](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/core/src/spec-validator.ts)
- [`packages/react/package.json`](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/react/package.json)
- [`packages/react/src/schema.ts`](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/react/src/schema.ts)
- [`packages/react/src/hooks.ts` — React hooks](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/react/src/hooks.ts)
- [`packages/react/src/renderer.tsx` — Renderer, JSONUIProvider, defineRegistry](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/react/src/renderer.tsx)
- [`packages/react/src/contexts/actions.tsx`](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/react/src/contexts/actions.tsx)
- [`packages/shadcn/package.json`](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/shadcn/package.json)
- [`packages/shadcn/README.md` — installation, Tailwind v4 source, components](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/shadcn/README.md)
- [`packages/shadcn/src/catalog.ts`](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/shadcn/src/catalog.ts)
- [`packages/shadcn/src/components.tsx`](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/packages/shadcn/src/components.tsx)
- [`examples/chat/README.md`](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/examples/chat/README.md)
- [`examples/chat/package.json` — AI SDK v6 example dependency](https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/examples/chat/package.json)

### TBAi source reviewed (`ui-foundation-upgrade`, `6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534`)

TBAi source links below are pinned to the original review commit. Re-resolve them against current HEAD before using a path from this list.

- [`AGENTS.md`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/AGENTS.md)
- [`docs/PROJECT_MANAGER_PROTOCOL.md`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/docs/PROJECT_MANAGER_PROTOCOL.md)
- [`docs/engineering-quality.md`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/docs/engineering-quality.md)
- [`docs/2026-11-08-assistant-ui-generative-ui-study-plan.md`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/docs/2026-11-08-assistant-ui-generative-ui-study-plan.md)
- [`web/package.json`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/web/package.json)
- [`web/src/runtime.ts`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/web/src/runtime.ts)
- [`web/src/components/ChatWindow.tsx`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/web/src/components/ChatWindow.tsx)
- [`web/src/components/VirtualizedTranscript.tsx`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/web/src/components/VirtualizedTranscript.tsx)
- [`web/src/features/workspace/components/directHost.tsx`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/web/src/features/workspace/components/directHost.tsx)
- [`web/src/features/workspace/components/DirectChatHost.tsx`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/web/src/features/workspace/components/DirectChatHost.tsx)
- [`web/src/components/Composer.tsx` — existing assistant-ui thread append pattern](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/web/src/components/Composer.tsx)
- [`src/routes/chat/execute-direct-stream.ts`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/src/routes/chat/execute-direct-stream.ts)
- [`web/src/styles/globals.css`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/web/src/styles/globals.css)
- [`web/vite.config.ts`](https://github.com/Rajendertyagi/TBAi/blob/6a8f18bbbe64045a100fe2ddb3148a7e0f4b2534/web/vite.config.ts)

---

## Reconciliation notes (2026-12-13)

This plan is the base. The earlier json-render entry in `docs/2026-12-11-streamdown-migration-plan.md` was read in full, and only its genuinely better material was adopted. The baseline was also corrected to current HEAD `96cf879` (Streamdown rendered directly since `7c243d0`; fence renderers in `streamdownRenderers.ts`).

### Adopted from the old entry

| Old-entry material | Where it lives now |
|---|---|
| On-demand catalog instructions (OpenCode skill + Direct Chat toggle, never per-turn) | §4.2, Phase 2 task 1, §12 |
| Display + local interactivity first; form-to-chat reply as its own later phase | §4.5, Phase 4A/4B, §8.2/§8.3, §14 |
| Authoritative streaming claim rule (lenient while streaming; strict on settle) | §7.2 |
| Source-verified renderer facts (silent holes, no `onError`, O(spec) signatures, `repeat` behavior, in-place mutation, bounded `evaluateStaticSpec`) | §7.4, Phase 0 |
| Verified provider contract (`JSONUIProvider` requires `registry`; spec on `Renderer`) | §3.2, §4.4 |
| `zustandStateStore({store, selector?, updater?})` for a controlled external store | Superseded in round 4 by the per-block `createStateStore()` LRU (§4.4) |
| URL/origin policy for model-chosen URLs (Image/Avatar, now also Link) | §6, §7.4, Phase 0/1 |
| `lucide-react` second-copy warning (radix-ui dedupes) | §6, Phase 0, §13 |
| Dedicated fence tag; never claim plain `json`/`jsonl` | §7.1 |
| OpenCode fallback to a dedicated-fence renderer through Streamdown's renderer registry | §4.6, Phase 6 |
| OpenChamber lessons: catalog-generated guidance with a staleness test; last-valid props; salvage display only, never forms; one synthetic reply turn | §4.2, §7.2, §8.3 |
| Stable renderer identities (module constants / `useMemo`; memoized renderer) | §4.4 |

### Rejected or narrowed

- **Superseded 2026-12-13 (round 4): fence-renderer-only mechanism for Direct Chat.** The old entry made a Streamdown fence the primary path. At the time this plan kept the server-side `pipeJsonRender` transform; the final merge returns to the fence as the single carrier for both modes (see Final merge below).
- **Display-only Phase 1 shortlist and deferral of every form control.** This plan ships all 36 components with local state; only the two-way reply is deferred. Guardrail 3 is about forms replying to the AI, not about local input state.
- **Tag names `ui-spec`/`json-render`.** The dedicated tag stays `spec` (with `ui-spec` accepted as the registry's anticipated alias), matching the `SPEC_DATA_PART` wire name; the rule (dedicated tags only) is what was adopted.
- **Superseded 2026-12-13 (round 4): "Not yet `@json-render/zustand`".** It was admitted for bounded UI state, then replaced by the built-in `createStateStore()` LRU (no extra package).
- **Streamdown-specific memoization details (`mode` flip, `plugins` arrays).** They govern the Streamdown renderer, not the GenUI renderer; only the stable-identity rule transfers.
- **Dockview-tab option.** No requirement in this plan; revisit only if a standalone surface is requested.

### Audit corrections (round 2)

Folded in from the full audit:

1. `defineCatalog` takes only `components` and `actions`; `functions` is a runtime/`JSONUIProvider` concern (§3.1).
2. `evaluateStaticSpec(input, options?)` - the catalog goes inside `options` (§3.1).
3. `sanitizeUrl`/`isSafeUrl` marked unconfirmed/internal; verify at install time (§3.1).
4. `SPEC_DATA_PART`/`SPEC_DATA_PART_TYPE` strings are now CONFIRMED in the published `@json-render/core` store-utils d.ts (no longer source-study only); the fence path does not use them (§4.1).
5. Component event names are docs-derived; the installed schema types them as `events: string[]` (§3.3).
6. `submitResponse` moved out of the Phase 1 catalog sketch into Phase 4B (§5.1).
7. Renderer-ownership hazard recorded; added to §4.3, §9, Phase 0 task 10 and Phase 5 task 3.
8. Last-valid props, per-frame batching and display-only salvage assigned owners in §7.2 and §12.
9. Prompt seam replaced with the verified `execute-direct-stream.ts:418` (`assembled.context.layerA.toStreamTextOptions()`) (§4.2, Phase 2).
10. OpenCode skill file added to the file map (`.opencode/skills/genui/SKILL.md`) (§12).
11. README claim marked study-time only and the 2026-12-09 release date dropped as unverifiable (§3.3, §3.4).
12. `DataMessagePart.id` used for renderer identity in the adapter sketch (§4.3).

### Doc 2 adoption (round 3)

1. Forgiving multi-format parser (JSONL via SpecStream, single flat/nested JSON, bare `{elements}` root inference, blank/comment tolerance, incomplete trailing line) -> §7.5; owner `web/src/features/genui/parseSpec.ts`; nested-to-flat export name confirmed in round 4 as `nestedToFlat`.
2. Last-good retention with a subtle "Building UI..." indicator while streaming -> §7.2; the settle error card already existed.
3. Surface chrome: readable unknown-component fallback -> §7.4 + `registry.tsx`; error boundary reset on rawCode -> §7.4 + `GenUIMessagePart.tsx`; UI/Raw, Copy Spec, Reset State toolbar -> §7.4 + `GenUIMessagePart.tsx`.
4. Pre-parse caps (~120 KB / ~300 elements) -> §7.5; constants in `web/src/config/markdown.ts` beside the Mermaid caps; oversized blocks show the raw view + Copy Spec.
5. **Phase 0 question:** fence renderer as the main carrier for both chat modes -> §4.1 / Phase 0 task 4 (resolved in round 4). Evidence: fence renderers are proven in TBAi for diff/mermaid; the Direct data-part transform is unproven on AI SDK v7. The current mechanism is unchanged.

### Final merge (round 4)

**LOCKED CARRIER CHANGE** - supersedes the earlier "Fence-renderer-only mechanism for Direct Chat" rejection and the Phase 0 carrier question from round 3:

1. **Carrier:** the Streamdown fence renderer (`spec`/`ui-spec` via `STREAMDOWN_RENDERERS`) is the SINGLE carrier for both Direct Chat and OpenCode Chat. The data-part/`pipeJsonRender` transform is no longer the primary Direct mechanism; it survives only as a recorded alternative in §4.1. Why: the spec is ordinary Markdown text, so persistence, history replay, resumable streams, compaction and OpenCode quarantine keep working untouched; it also removes the unproven AI SDK v7 transform risk and a second pipeline.
2. **Confirmed facts** against `@json-render/core@0.24.0`: `nestedToFlat` is exported (`dist/index.d.ts` re-export from `store-utils-fdfDHtNl`), and `mode: "chat"` is deprecated at `dist/index.d.ts:816` ("use inline instead"). Recorded in §3.1/§3.4/§7.5.
3. **Settle validation is non-blocking:** warnings surface in the Raw view; raw/error only on parse failure or a caught render crash. Recorded in §7.2 and Phase 0.
4. **Virtualization state:** per-block `createStateStore()` (built into core 0.24.0, no new package) in a bounded in-memory LRU keyed by conversation/message/block, passed as `<JSONUIProvider store={...}>`; `@json-render/zustand` is no longer adopted. Recorded in §4.4/§9/Phase 3/Phase 5/§12.
5. **Kept (verified present):** on-demand catalog guidance (skill + Direct toggle; the 36-component prompt is 25,528 characters (measured, Phase 0)), Doc 1's Phase 0 spikes/exit criteria/non-goals, the normal send gate, and the 36 shadcn components + Tauri-safe Link before custom Metric/CodeSnippet.
   - `sendPrompt`: no helper of that name exists in the tree (checked `web/src` and `src`); the plan keeps the existing `aui.thread().append(...)` path guarded by the composer's sendability rules, which is the same send gate.
6. **Superseded material from earlier rounds:** the data-part adapter sketch and `DataMessagePart.id` identity (round 2 item 12), the renderer-ownership hazard (round 2 item 7), and the Phase 0 carrier question (round 3 item 5) - the fence carrier removes the first two and answers the third. The renderer file is renamed `GenUIFence.tsx`, and `parts.ts` is folded into `parseSpec.ts`.

### Audit corrections (round 5)

- **MAJOR 1 - state seeding:** `StateProviderProps` documents that a provided `store` means controlled mode and `initialState`/`onStateChange` are IGNORED. The per-block store is seeded from `spec.state` on an LRU miss; `initialState` is passed only when no store is used (§4.4, §8.1). Phase 0 task 8 now asserts that a spec-declared default value actually renders.
- **Minor 1 - compiler reset:** push only the append-only delta into `createSpecStreamCompiler`; reset and replay from zero on non-append text (edit/reset/reconnect replay) so patches apply exactly once (§7.5, §9).
- **Minor 2 - raw view budget:** the raw/oversized view applies `boundCodeFence`; renderer-owned languages skip the dispatcher budget (§7.4).
- **Minor 3 - LRU capacity:** named `GENUI_STATE_LRU_SIZE` beside the other caps in `web/src/config/markdown.ts` (§4.4, §12).
- **Minor 4 - stale reference:** the round-3 note pointed at "Phase 0 task 16"; Phase 0 has 16 tasks, so it now points at §4.1 / Phase 0 task 4 (resolved in round 4).
- **Minor 5 - submit action:** §7.1 item 8 no longer tells the model to use a submit action before Phase 4B.
- **Minor 6 - durable record:** the header now records that this document is the durable record in the repository's `docs/`, committed by the orchestrator.

### Audit corrections (round 6)

1. **Prompt-mode conflict risk:** `mode: "inline"` guidance targets the transform flow while the fence carrier parses only inside the fence. §4.2 notes the caveat; Phase 0 task 15 asserts the generated prompt contains the fence instruction and runs a real model to prove it emits the fence (the custom rules already require it).
2. **Case sensitivity:** fence matching is exact and case-sensitive - only lowercase `spec`/`ui-spec` are claimed and ` ```Spec ` falls through to an ordinary code block (fail-open). Stated in §7.1.
3. **Store creation:** every creation site now uses `createStateStore(spec.state)`, matching the round-5 seeding fix (§3.1, §4.4, Phase 2, §12).
4. **Round-2 note:** `SPEC_DATA_PART === "spec"` and `SPEC_DATA_PART_TYPE === "data-spec"` are CONFIRMED in the published `@json-render/core` store-utils d.ts, no longer source-study only.
5. **§7.5 tolerance:** the redundant trailing-line instruction is removed (the official compiler buffers it), and comment support is no longer invented (JSONL has no comment syntax).
6. **Streamdown streaming evidence:** the single module-global block parse cache (concurrent streams thrash it, measured ~31-35x) and the footnote/reference-link one-block collapse are recorded in §7.2 as known characteristics, citing `docs/phase-6-evidence.md` and `docs/phase-7-evidence.md`. Neither breaks the carrier.
7. **Durable record:** the header note is kept (no change).

### Audit corrections (round 7)

1. **State seeding on an LRU hit:** `/state/*` patches arrive after root/elements and controlled mode ignores `initialState`, so streamed defaults would be dropped. Each LRU entry keeps `seededPaths`; `flattenToPointers` + `store.update(...)` apply only newly arrived, unedited paths (§3.1, §4.4, §8.1); Phase 0 task 8 covers a `/state` patch arriving after root.
2. **Backend-accessible catalog:** the zero-React catalog and prompt move to `src/shared/genui/` (`catalog.ts`, `prompt.ts`) because the root tsconfig includes only `src`/`scripts`. Both root and web manifests declare the three packages; the backend imports only `@json-render/react/schema` and `@json-render/shadcn/catalog` (§3.2, §3.3, §3.4, §6, Phase 1, §12).
3. **Deterministic fence ordinal:** Streamdown's `CustomRendererProps` has no ordinal/AST offset. Phase 0 task 16 proves message-text index matching (`useMessagePartText()`) or a counter context; the identical-fence fallback is documented (§4.3).
4. **Lazy loading:** `streamdownGenUI.tsx` is the registered thin wrapper, dynamically importing `GenUIFence` with mermaid-style retry; a load failure is an error with retry (§4.3, §7.4, Phase 2 task 8, §12). The startup-chunk bundle assertion is in Phase 2 and the package-integration matrix row.
5. **Prompt mode cleanup:** the apparent `mode: "inline"` conflict is a stale JSDoc - the runtime prompt already requires the fence. Phase 0 task 15 is kept; the conflict framing is removed (§4.2).
6. **Tailwind `@source`:** explicit `*.js` and `*.mjs` globs follow the existing globals.css pattern (§6).
7. **Reasoning blocks:** a spec fence inside reasoning renders plain code via a React context flag from `reasoning.aui.tsx`; DOM test in Phase 3 task 8 (§4.3).
8. **OpenChamber keepers:** parser state union `empty | ready {root, dropped, unused} | invalid {errors}` and JSON/Spec-specific diagnostics in §7.5; salvage restricted to plain display nodes (never expressions or forms) in §7.2.
9. **Not added:** no "no dynamic props" gating and no chart caps.

### Audit corrections (round 8) - Phase 1 addendum

1. **Prop robustness in `parseSpec.ts`:** a small high-confidence alias map (`Tabs.items -> tabs`, `Alert.description -> message`, `Alert.variant -> type`, `Table.headers -> columns`, `Button.text -> label`), unknown-prop diagnostics in the Raw view, and an `example` required on every catalog component. Rationale: shadcn prop schemas compile with `z.core.$strip`, so unknown keys are silently dropped and a component can render as an empty box (§5.1, §7.5, Phase 1 tasks 6-7).
2. **Narrow-pane hardening:** `min-w-0`, `@container` grid collapse, and hidden empty Card/Stack/Grid shells while streaming; the Raw view keeps the original spec (§7.4, Phase 1 task 8).
3. **Prompt rule:** prefer structured props (`gap`, `align`, `variant`) over invented `className` utilities, which do not exist in the built CSS unless TBAi already uses them (§4.2, Phase 1 task 9).

Phase 0 tasks are unchanged.


### Phase 0 audit corrections (round 9, after `f119fd0`)

Supersedes the "Phase 0 tasks are unchanged" line above.

1. **test:dom count:** the Phase 0 evidence doc's stale 975 is corrected to the measured **976 pass / 0 fail across 114 files** (`bun run test:dom`).
2. **`src/shared` ownership:** recorded as an ADR in `docs/decisions.md`. Import direction is `@shared/*` for web code (`web/tsconfig.json` paths + the matching Vite alias) and `@/shared/*` for the backend - no relative escapes.
3. **Prompt size:** §4.2, §13 and the kept-items note now say **25,528 characters (measured)** instead of ~15.4 KB.
4. **Phase 0 task 13 (URL policy wrappers) moved to Phase 1 task 3:** it is product code. Phase 0 now has 16 tasks.
5. **Exit criteria wording:** the submit bridge's append path is deferred to Phase 4B; the existing composer tests cover `aui.thread().append(...)`. It is no longer described as proven.
6. **Clean install and gates:** `bun install --frozen-lockfile`, `bun run format:check` and `bun run test:locations` results are recorded in `docs/genui-phase-0-evidence.md`.

### Independent-audit remediation (round 10)

Full plan in §10A. Items: (1) host id in the LRU key, (2) settle gated on the parsed source, (3) ready-state diagnostics in the Raw view, (4) per-conversation GenUI toggle, (5) clipboard failure state. Record corrections: Phase 1 is "accepted with documented open items" (12/36 examples, browser gallery open); the "Copy/Reset DOM cases" item is closed at `tests/dom/genui/genui-surface.test.tsx:294,318`. Two Latin-1 `§` bytes in the round-9 entry were also repaired to UTF-8 with no text change.

### Independent-audit remediation (round 11)

Minor edges folded into §10A: (1) item 2 asserts exactly one settle pass on the final source when completion races the throttle; (2) item 3 tests all three diagnostic lists (unknown prop, dropped patch, orphan element); (3) item 5 tests the missing-clipboard branch as well as a rejected write; (4) item 1 names `resolveThreadConversationId` as the conversation-id source and records per-host isolation as a product choice; (5) item 4 asserts at the `/api/chat` body's `genui` field plus the `composeLayerAInstructions` unit guard; (6) new item 6 covers stale settle warnings; (7) line 1091 was verified to already contain U+00A7 twice - the display drops it, so no text change was made.

### Official-docs audit (round 12)

§10A items 7-11 added from the independent docs/API audit (the overlapping state-key, settle, diagnostics, clipboard and toggle findings remain items 1-6): form validation blocks submission (7); the GenUI toggle joins the per-send snapshot (8); render-time mutation of the parser and LRU is redesigned to be idempotent (9); submission wording becomes "added to conversation" and clears on a runtime send error (10); repeat rendering is capped by `GENUI_MAX_REPEAT_ITEMS` with a visible note (11). No duplicate sections were added.
