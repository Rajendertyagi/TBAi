# Mermaid parity evaluation: custom renderer vs native Streamdown

Date: 2026-12-13. Status: evaluation, decision recorded below. Substrate commits
accepted before this evaluation: `7c243d0`, `18f2a5f`, `5535e89`, `d804fe9`.

**Question:** can TBAi's custom Mermaid renderer (`streamdownMermaid.tsx`,
756 lines + `mermaidZoomMath.ts`) be replaced by native Streamdown Mermaid
(`plugins.mermaid` + `controls.mermaid` + `mermaid.config`)?

**Answer: NO-GO.** The native path fails the failure/zoom standard the custom
renderer exists for. Keep the custom renderer.

## How this was measured

A dedicated Playwright page (`tests/e2e/mermaid-parity/entry.tsx`, spec
`tests/e2e/mermaid-parity.spec.ts`) renders the same source through the REAL
custom renderer and through native Streamdown in one real Chromium page. All 8
spec cases pass (`8 passed`, 21.9 s, exit 0). Verdicts marked *source* were read
from the installed code because no DOM fact distinguishes them.

## Matrix

| # | Criterion | Custom renderer | Native Streamdown | Verdict |
|---|---|---|---|---|
| 1 | Zoom mechanism | Width-based: the scale container's `width` grows (`100%` → `125%`); no transform on it | `transform: translate(...) scale(1.1)` on the pan/zoom container (measured style before/after zoom) | **Native FAILS** the no-transform rule (blur defect) |
| 2 | Zoom sharpness | Text re-lays out at the new width: always sharp | `scale()` rasterizes the SVG layer at zoom | **Native FAILS** |
| 3 | Pan | Overlay drag translates the content; clamped to content bounds (no pan at 100%) | Drag translates the scaled container (measured) | Parity |
| 4 | Fullscreen | Own overlay (expand trigger) | Own fullscreen dialog | Parity |
| 5 | Download formats | SVG only | SVG, PNG, MMD menu | Native better |
| 6 | Copy | Copy source | Copy code | Parity |
| 7 | Off-screen deferral | IntersectionObserver, 600 px margin; deferred then rendered on scroll | IntersectionObserver, 300 px margin + idle; deferred then rendered on scroll | Parity (both measured) |
| 8 | Stale SVG on theme-switch failure | Keeps the last good SVG **and says so** ("Diagram could not be updated.") | Keeps the last good SVG **silently** - no error card, no notice (measured with an oklch theme config) | **Native partial**: retention yes, honesty no |
| 9 | Stale SVG on source change | Clears immediately for a new source (a stale diagram never depicts another source) | Source *keeps* the previous SVG when the new chart fails (`X = f || y`, *source*) - old diagram under a new fence | **Native FAILS** |
| 10 | Error handling + retry | Error card with the engine message, Source disclosure, Retry always | Default: error text + details, **no Retry**; retry exists only via a host-supplied `errorComponent` (*source*) | Native needs custom code to match |
| 11 | Theming | Subscribes to theme/font changes and re-renders (measured: SVG changed after `.dark`); normalizes oklch through a probe | No theme subscription of its own (measured: SVG unchanged after `.dark`). Mermaid rejects oklch colors; the failure is swallowed (see 8) - the host must pre-normalize and rebuild the config | **Native FAILS** without porting our probe |
| 12 | Streaming / incomplete gating | Never enqueues while the fence is incomplete (skeleton + source) | Renders an incomplete fence (measured); re-renders per chart change behind an internal queue (*source*) | **Native FAILS** the no-work-while-streaming rule |

## Decision

**NO-GO** for replacing the custom renderer now. The gaps are exactly the
defects the renderer was built for: blurry `transform: scale()` zoom, no theme
subscription (and oklch normalization still required), no incomplete-fence
gating, and silent stale output. Replacing it would trade a working, tested
renderer for native controls (PNG/MMD download is the one genuine gain) plus a
port of the same fixes back into a wrapper.

Revisit when upstream: (a) zooms without rasterizing, (b) gates rendering on an
incomplete fence, (c) surfaces render failures with retry, and (d) accepts the
host's theme colors as-is.
