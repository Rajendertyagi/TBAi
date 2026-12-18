/**
 * Copy owned by the live Browser viewport and its chrome.
 *
 * `../config.ts` is the workbench's shared copy registry, but it is another
 * slice's file while the P3 browser slices land; keeping these strings here
 * (same feature, one owner) avoids editing it mid-flight. They can be folded
 * into `rightPanelConfig.copy` when the P3 browser slices converge.
 */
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
  dismiss: "Dismiss",
  diagnosticsTitle: "Browser setup needs attention",
  diagnosticsLoading: "Checking the browser installation…",
  diagnosticsUnknown: "The browser installation could not be checked.",
  checkAgain: "Check again",
  installHint: "Suggested fix",
  live: "Live",
  waitingForFrames: "Waiting for the first frame…",
  blankPage: "about:blank",

  // -- navigation -----------------------------------------------------------
  addressLabel: "Address",
  addressPlaceholder: "Enter a URL or localhost:5173",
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
  zoomReset: "Reset zoom to 100%",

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
  findInPage: "Find in Page",
  findPlaceholder: "Find on page",
  zoomIn: "Zoom In",
  zoomOut: "Zoom Out",
  clearCookies: "Clear Project Cookies",
  closeAllTabs: "Close All Tabs",
  moreActions: "More actions",
  copied: "Copied",
} as const;
