/**
 * GenUI fence and parser types.
 *
 * Owner: `web/src/features/genui/`. Pure types - no React, no runtime.
 */

import type { Spec } from "@json-render/core";

/** Why a spec source could not be accepted (or was accepted with caveats). */
export type GenUIDiagnosticCode =
  | "empty-source"
  | "invalid-json"
  | "invalid-patch"
  | "no-root"
  | "elements-not-object"
  | "oversized-source"
  | "too-many-elements"
  | "unsupported-format"
  | "unknown-type"
  | "unknown-prop"
  | "binding-normalized"
  | "binding-unknown-action"
  | "binding-conflict";

/** One structured, Spec-specific diagnostic (never a raw parser error). */
export interface GenUIDiagnostic {
  readonly code: GenUIDiagnosticCode;
  readonly message: string;
  /** 1-based source line when the diagnostic belongs to one line. */
  readonly line?: number;
}

/** A usable spec: root exists and its element exists. */
export interface GenUIReadyState {
  readonly status: "ready";
  readonly spec: Spec;
  /** Lines the official compiler silently discarded. */
  readonly dropped: number;
  /** Element keys present in the source but unreachable from the root. */
  readonly unused: readonly string[];
  /** Non-blocking settle warnings and prop diagnostics (shown in Raw). */
  readonly warnings: readonly GenUIDiagnostic[];
}

/** No usable spec yet. Never used for a failure. */
export interface GenUIEmptyState {
  readonly status: "empty";
}

/** A failure that kept the last good spec, if one existed. */
export interface GenUIInvalidState {
  readonly status: "invalid";
  readonly errors: readonly GenUIDiagnostic[];
  readonly lastGood: Spec | null;
}

export type GenUIParseState = GenUIEmptyState | GenUIReadyState | GenUIInvalidState;

/** Pre-parse limits (config constants, never inline literals). */
export interface GenUIParseCaps {
  readonly maxChars: number;
  readonly maxElements: number;
}

/** One catalog element as the parser tolerates it (partial while streaming). */
export interface GenUIElementLike {
  readonly type?: unknown;
  readonly props?: Record<string, unknown>;
  readonly children?: string[];
  readonly [key: string]: unknown;
}
