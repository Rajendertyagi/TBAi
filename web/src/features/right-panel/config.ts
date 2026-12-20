/**
 * Single source of truth for the right workbench's copy.
 *
 * P2 ships the scope pill + pin, the unified tab strip and placeholder
 * Browser/Artifact surfaces. P3 owns the live Agent Browser viewport and P4
 * the sandboxed Artifact renderer; they plug into this chrome without changing
 * the store contract.
 */
export const rightPanelConfig = {
  copy: {
    /** Accessible name of the whole workbench landmark. */
    title: "Workbench",
    /** Accessible name of the unified tab strip. */
    tabsLabel: "Workbench tabs",
    /** Label for a simple chat's scope - never "Global". */
    conversationScope: "Chat",
    /** Neutral label when no chat is active. */
    noScope: "No chat",
    /** Accessible name of the neutral state while the active scope resolves. */
    resolvingScope: "Resolving conversation scope",
    /** Shown while a project folder's name has not been loaded yet. */
    projectFallback: "Project",
    /** Pin toggle: locks the workbench to the displayed scope. */
    pin: "Pin workbench scope",
    /** Pin toggle while pinned: returns to following the active chat. */
    unpin: "Follow active chat",
    pinned: "Pinned",
    newTab: "New tab",
    closeTab: "Close tab",
    /** Marker on a tab the agent opened (shared browser session). */
    agentTab: "Opened by the agent",
    collapse: "Collapse workbench",
    toggle: "Toggle workbench",
    resize: "Resize workbench",
    shortcut: "Ctrl+Shift+B",
    /** Empty workbench (no tabs in this scope). */
    emptyTitle: "No workbench tabs",
    emptyDescription: "Open a link from chat or start a new Browser tab.",
    openNewTab: "Open a Browser tab",
    /** Browser surface placeholder (P3 replaces the viewport). */
    browserAddress: "Address",
    browserBlank: "Blank tab - no address yet",
    openExternal: "Open in External Browser",
    /** Artifact surface placeholder (P4 replaces the renderer). */
    artifactTitle: "Artifact",
    artifactRef: "Source",
    /** Per-tab Artifact view options. */
    artifactViewGroup: "Artifact view",
    artifactPreview: "Preview",
    artifactCode: "Code",
    artifactSplit: "Split",
    /** Per-tab Artifact viewport presets. */
    artifactViewportGroup: "Artifact viewport",
    artifactViewportFit: "Fit",
    artifactViewportDesktop: "Desktop",
    artifactViewportTablet: "Tablet",
    artifactViewportPhone: "Phone",
    copyCode: "Copy Code",
    download: "Download",
    /** Generic title of the explicit unavailable state (a reason says which). */
    artifactUnavailable: "Artifact source unavailable",
    /** Shown while the selected version resolves. */
    artifactLoading: "Resolving artifact source…",
    /** Shown when a tab carries no version at all (strict parsing prevents it). */
    artifactNoVersion: "This artifact has no source version.",
    /** One line per resolver reason, so the state names what is actually stale. */
    artifactUnavailableReasons: {
      conversation_missing: "The conversation this artifact came from no longer exists.",
      message_missing: "The message this artifact came from is no longer available.",
      part_missing: "The message part this artifact came from is no longer available.",
      fence_out_of_range: "The code block this artifact pointed at is no longer in the message.",
      non_text_part: "The artifact's source is no longer a text part.",
    },
    /** One line per read failure - distinct from a stale ref. */
    artifactErrorReasons: {
      fetch_failed: "Could not load the artifact source.",
      invalid_response: "The server returned an unreadable artifact source.",
    },
    artifactRetry: "Retry",
    /** Accessible name of the fence actions row under a chat code block. */
    artifactFenceActions: "Artifact actions",
    /** Chat fence action: open (or focus) this fence's Artifact tab. */
    popOutArtifact: "Pop out",
    /** Chat fence action: append this fence to the active Artifact tab. */
    updateCurrentArtifact: "Update current artifact",
    /** Update clicked with no active Artifact tab in the displayed scope. */
    updateCurrentNoTarget: "Open an artifact tab first, then update it from a fence.",
    /** Both fence actions are disabled while the fence is still arriving. */
    artifactSourceIncomplete: "The source is still streaming.",
    /** Copy/Download are disabled while the selected version is still arriving. */
    artifactStreaming: "The source is still streaming - wait for the fence to finish.",
    /** Open in External Browser: a srcDoc artifact has no URL to open. */
    artifactExternalUnavailable:
      "This artifact has no URL - it renders in an isolated sandbox. Use Open in window instead.",
    /** Link right-click menu. */
    linkMenuBuiltIn: "Open in Built-in Browser",
    linkMenuExternal: "Open in External Browser",
    linkMenuCopy: "Copy URL",
    linkCopied: "URL copied",
    linkCopyFailed: "Could not copy the URL.",
    /** One-time notice the first time a chat link opens the built-in Browser. */
    linkRoutingTitle: "Links open in the workbench Browser",
    linkRoutingDescription:
      "Ctrl+Click or middle-click a link to open it in your default browser instead.",
    linkRoutingDismiss: "Got it",
    /** Accessible name of the sandboxed HTML/SVG preview iframe. */
    artifactSandboxTitle: "Interactive artifact preview",
    /** Toolbar: rebuild the sandboxed document (fresh token). */
    artifactReload: "Reload",
    /** Tooltip while Reload has nothing to reload. */
    artifactReloadUnavailable: "Reload applies to interactive HTML/SVG previews.",
    /** Toolbar: the preview pane, fullscreen. */
    artifactFullscreen: "Fullscreen",
    /** Tooltip while Fullscreen has nothing to show. */
    artifactFullscreenUnavailable: "Fullscreen applies to the visible preview.",
    /** Toolbar: open the exact source in a separate window (blob URL). */
    artifactOpenWindow: "Open in window",
    /** Tooltip for kinds that are not standalone documents. */
    artifactOpenWindowUnavailable:
      "Only HTML/SVG documents and compiled TSX/JSX previews can open in a window.",
    /** TSX/JSX: the assembled document exists only after a successful compile. */
    artifactOpenWindowCompiling: "The React preview is still compiling.",
    /** The popup was blocked; say so rather than doing nothing. */
    artifactOpenWindowBlocked: "The window was blocked.",
    /** Toolbar: toggle the console/error drawer. */
    artifactConsole: "Console",
    /** Tooltip for kinds whose output the bridge does not capture. */
    artifactConsoleUnavailable:
      "Console output is captured for interactive HTML/SVG and compiled React previews.",
    /** TSX/JSX: the backend is compiling this version. */
    artifactCompiling: "Compiling…",
    /** TSX/JSX: the preview-libs manifest could not be loaded. */
    artifactPreviewLibsUnavailable:
      "Preview libraries are unavailable. Build them, then reload the preview.",
    /** TSX/JSX: an import the sandbox import map does not expose. */
    artifactCompileRequestFailed: "The artifact compiler could not be reached.",
    artifactCompileInvalidResponse: "The artifact compiler returned an unreadable answer.",
    /** One label per structured compile error kind. */
    artifactCompileErrorKinds: {
      syntax: "Syntax error",
      "unsupported-import": "Unsupported import",
      size: "Source too large",
      network: "Preview unavailable",
    },
    artifactCompileErrorLocation: (line: number, column?: number) =>
      column === undefined ? `Line ${line}` : `Line ${line}, column ${column}`,
    artifactCompileErrorSpecifier: (specifier: string) => `Import: ${specifier}`,
    artifactConsoleEmpty: "No console output yet.",
    artifactConsoleClear: "Clear",
    /** Drawer action: send the latest error to the active chat. */
    artifactConsoleFix: "Fix with AI",
    artifactConsoleFixSent: "Sent",
    /** Tooltip while the chat cannot accept a message. */
    artifactConsoleFixUnavailable: "The chat is running, offline or not accepting messages.",
    /** Ring-buffer note: how many oldest entries the cap removed. */
    artifactConsoleDropped: (count: number) =>
      `${count} earlier ${count === 1 ? "entry" : "entries"} dropped.`,
    /** Refusal note for a source over the srcDoc budget. */
    artifactOversized: (maxChars: number) =>
      `This artifact is too large to preview (limit ${maxChars.toLocaleString()} characters).`,
    artifactOversizedDetail: "Code view still shows the exact source.",
    /** JSON preview: the raw source is shown when it cannot be parsed. */
    artifactInvalidJson: "Not valid JSON - showing the raw source.",
    /** JSON preview: what the display budget removed. */
    artifactJsonTruncated: ({ lines, chars }: { lines: number; chars: number }) =>
      lines > 0
        ? `…${lines} more line${lines === 1 ? "" : "s"} not shown${
            chars > 0 ? ", and the last line is cut short" : ""
          }.`
        : "…that line was cut short.",
    /** Version indicator when the artifact has more than one version. */
    artifactVersion: (position: number, total: number) => `v${position} of ${total}`,
    /** Accessible name of the v1..vN version switcher. */
    artifactVersionGroup: "Artifact version",
    /** Honest scale notes: the preset is a target width, the pane may be narrower. */
    artifactFitNote: "Fit: the preview uses the pane's full width.",
    artifactPresetWidth: (label: string, width: number) => `${label} preset: ${width} px wide.`,
    artifactPresetFull: (label: string, width: number) =>
      `${label} preset at full size (${width} px).`,
    artifactScaleNote: (percent: number, label: string, presetWidth: number, paneWidth: number) =>
      `Shown at ${percent}% - the ${label} preset is ${presetWidth} px wide and the pane is ${paneWidth} px.`,
    /** Code view is never scaled; the preset only shapes Preview. */
    artifactPresetAppliesToPreview: "The viewport preset applies to Preview.",
    copied: "Copied",
    /** Copy action failed (clipboard refused or absent). */
    artifactCopyFailed: "Copy failed",
    /** Tooltip for source actions while no version resolves. */
    artifactSourceUnavailable: "No resolved source to act on.",
    browserPlaceholder: "The live Agent Browser viewport arrives with P3.",
  },
} as const;
