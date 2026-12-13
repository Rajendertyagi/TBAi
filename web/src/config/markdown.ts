/**
 * Markdown rendering policy: Mermaid resource limits.
 *
 * Owner: `web/src/config/` (shared configuration). Consumers:
 * `streamdownMermaid.tsx`. Rationale:
 * `docs/2026-12-13-streamdown-audit-remediation-plan.md`.
 */

/**
 * Mermaid's own text cap, pinned as ours.
 *
 * Mermaid substitutes a placeholder diagram for text above `maxTextSize`
 * (default 50,000) instead of parsing it, so anything larger can never render
 * as a real diagram. We refuse before the engine and say so.
 */
export const MERMAID_MAX_CHARS = 50_000;

/** Mermaid's flowchart edge cap, pinned as ours (upstream default 500). */
export const MERMAID_MAX_EDGES = 500;
