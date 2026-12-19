/**
 * Copy owned by the live Browser viewport and its chrome.
 *
 * `../config.ts` is the workbench's shared copy registry, but it is another
 * slice's file while the P3 browser slices land; keeping these strings here
 * (same feature, one owner) avoids editing it mid-flight. They can be folded
 * into `rightPanelConfig.copy` when the P3 browser slices converge.
 */
import type { BrowserInstallState } from "./browserDiagnostics";

/**
 * Recovery copy per install state. The state is the switch - never the
 * server's message text - so a hostile or changed message cannot rename a
 * state's guidance.
 */
export const diagnosticStateCopy: Record<BrowserInstallState, { title: string; guidance: string }> =
  {
    ready: {
      title: "Browser stream unavailable",
      guidance: "The browser installation looks healthy. Retry to reconnect the stream.",
    },
    cli_missing: {
      title: "Agent Browser is not installed",
      guidance: "Install the Agent Browser CLI, then check again.",
    },
    chrome_missing: {
      title: "Chrome is missing",
      guidance:
        "Agent Browser is installed, but its Chrome browser is missing. Install it, then check again.",
    },
    doctor_failed: {
      title: "Browser setup check failed",
      guidance: "Fix the failing checks below, then check again.",
    },
  };

export const browserViewportCopy = {
  viewportLabel: "Browser viewport",
  connecting: "Connecting to the browser stream…",
  reconnecting: "Connection lost - reconnecting…",
  reconnectAttempt: (attempt: number, max: number) => `Attempt ${attempt} of ${max}`,
  retry: "Retry",
  closed: "Browser session closed.",
  reconnect: "Reconnect",
  streamUnavailable: "The browser stream is unavailable.",
  relayError: "The browser could not be reached.",
  agentDriving: "The agent is using this browser.",
  takeControl: "Take control",
  takingControl: "Taking control…",
  takeControlFailed: "Could not take control - the agent still owns this tab.",
  dismiss: "Dismiss",
  diagnosticsLoading: "Checking the browser installation…",
  diagnosticsUnknownTitle: "Browser setup could not be checked",
  diagnosticsFailed: "The last check failed - showing the previous result.",
  diagnosticsNeverChecked: "The check failed. Try again.",
  checkAgain: "Check again",
  checking: "Checking…",
  installHint: "Suggested fix",
  versionLabel: "Agent Browser",
  failedChecksLabel: "Failing checks",
  retryGuidance: "Retry reconnects the stream; Check again re-reads the installation.",
  live: "Live",
  waitingForFrames: "Waiting for the first frame…",
  blankPage: "about:blank",

  // -- navigation -----------------------------------------------------------
  addressLabel: "Address",
  addressPlaceholder: "Enter a URL or localhost:5173",
  addressError: "Could not open that address - press Enter to retry",
  home: "Home (dev servers)",
  homeEmpty: "No dev servers yet",
  homeHint: "Local addresses you open appear here.",
  noMatches: "No matching addresses",
  back: "Back",
  forward: "Forward",
  reload: "Reload",
  stop: "Stop",
  hardReload: "Hard reload",
  forgetAddress: "Forget address",
  pageScale: "Page scale",

  // -- device bar -----------------------------------------------------------
  viewportLabelShort: "Viewport",
  pageLight: "Light page",
  pageDark: "Dark page",
  pageScheme: "Page colour scheme",

  // -- actions --------------------------------------------------------------
  sendToChat: "Send to Chat",
  fixWithAi: "Fix with AI",
  copyUrl: "Copy URL",
  openExternal: "Open in External Browser",
  copyHtml: "Copy Page HTML",
  clearCookies: "Clear Project Cookies",
  closeAllTabs: "Close All Tabs",
  moreActions: "More actions",
  copied: "Copied",

  // -- egress disclosure ----------------------------------------------------
  // Plain statement of what these controls do NOT do: they operate the
  // browser, they do not confine its network access.
  egressDisclosure:
    "Local browser controls are not a network egress firewall - pages can still reach any network this machine can.",
} as const;
