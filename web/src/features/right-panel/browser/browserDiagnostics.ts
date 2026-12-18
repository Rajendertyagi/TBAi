/**
 * Client for the browser install diagnostics route
 * (`GET /api/workbench/browser/diagnostics?scopeKey=`).
 *
 * A missing Agent Browser CLI or Chrome is a first-class UI state, not a blank
 * viewport: the route returns a typed diagnostic (stable state + one message +
 * an actionable hint, never a host path) and this module only transports and
 * validates it through the existing `apiFetch` layer.
 */
import { logger } from "../../../lib/logger";
import { apiFetch } from "../../../lib/platform";
import { isRecord } from "./relayProtocol";

/** Stable install states the UI switches on - never message text. */
export type BrowserInstallState = "ready" | "cli_missing" | "chrome_missing" | "doctor_failed";

const INSTALL_STATES: readonly BrowserInstallState[] = [
  "ready",
  "cli_missing",
  "chrome_missing",
  "doctor_failed",
];

/** The subset of the backend diagnostic this surface renders. */
export interface BrowserInstallDiagnostic {
  state: BrowserInstallState;
  message: string;
  installHint: string | null;
  version: string | null;
  failedChecks: string[];
}

/** Validate an unknown diagnostics body; null when it is not a diagnostic. */
export function parseBrowserDiagnostic(value: unknown): BrowserInstallDiagnostic | null {
  if (!isRecord(value)) return null;
  const state = INSTALL_STATES.find((candidate) => candidate === value.state);
  if (!state) return null;
  const failedChecks = Array.isArray(value.failedChecks)
    ? value.failedChecks.filter((check): check is string => typeof check === "string")
    : [];
  return {
    state,
    message: typeof value.message === "string" ? value.message : "",
    installHint: typeof value.installHint === "string" ? value.installHint : null,
    version: typeof value.version === "string" ? value.version : null,
    failedChecks,
  };
}

/**
 * Read the install diagnostic for one scope.
 *
 * Never throws: a failed request is logged by stable scope key and resolves
 * null, so the surface shows a retry instead of a rejected promise. The
 * diagnostic behind it runs a live doctor check, so callers request it only
 * when the relay is actually unavailable - never on every mount.
 */
export async function fetchBrowserDiagnostics(
  scopeKey: string,
): Promise<BrowserInstallDiagnostic | null> {
  try {
    const response = await apiFetch(
      `/api/workbench/browser/diagnostics?scopeKey=${encodeURIComponent(scopeKey)}`,
    );
    if (!response.ok) {
      logger.warn("right-panel", "browser_diagnostics_failed", {
        scopeKey,
        status: response.status,
      });
      return null;
    }
    return parseBrowserDiagnostic(await response.json());
  } catch (error: unknown) {
    logger.warn("right-panel", "browser_diagnostics_failed", {
      scopeKey,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
