/**
 * The managed service profile id. TBAi owns exactly one managed OpenCode
 * profile (the default local profile); the former profile-resolution helpers
 * and legacy owner constants that lived here had no production consumers and
 * were deleted in P5 — owner-key canonicalization lives in
 * `historyBoundary.ts`.
 */
export const DEFAULT_PROFILE_ID = "default";
