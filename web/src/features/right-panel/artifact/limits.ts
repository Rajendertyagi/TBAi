/**
 * Display and execution budgets for the Artifact surface.
 *
 * These bound what is PAINTED or EXECUTED, never what is stored: the source
 * stays in conversation storage and Code view always shows it exactly. JSON
 * preview is the one renderer that reformats, so it is the one that needs a
 * display budget; the sandbox needs a size cap because its source becomes an
 * executed document.
 */

/** Longest formatted JSON preview painted (characters). */
export const ARTIFACT_JSON_MAX_CHARS = 20_000;

/** Most rows a formatted JSON preview paints. */
export const ARTIFACT_JSON_MAX_LINES = 500;

/**
 * Longest source executed in the sandboxed preview iframe (characters).
 *
 * A single-file HTML artifact is a whole page (markup + CSS + JS), so this is
 * generous; it is still a hard refusal, not a truncation - a cut document is a
 * broken document, and the note says so while Code view keeps the exact source.
 */
export const ARTIFACT_SRCDOC_MAX_CHARS = 512_000;

/**
 * Most console/error entries the bridge keeps.
 *
 * The log is a ring buffer: a runaway `console.error` loop in an artifact must
 * not grow the parent's memory without bound. The oldest entries are dropped
 * and the drawer reports how many.
 */
export const ARTIFACT_BRIDGE_MAX_ENTRIES = 100;

/** Longest text kept for one console/error entry (characters). */
export const ARTIFACT_BRIDGE_MAX_ENTRY_CHARS = 4_000;

/** Longest stack trace kept for one error entry (characters). */
export const ARTIFACT_BRIDGE_MAX_STACK_CHARS = 8_000;

/**
 * How long the blob URL of an externally opened artifact stays alive (ms).
 *
 * The new window loads the document asynchronously; revoking immediately can
 * pull the URL out from under it. One minute is far longer than a local blob
 * load needs and still lets the URL die on its own.
 */
export const ARTIFACT_EXTERNAL_URL_TTL_MS = 60_000;
