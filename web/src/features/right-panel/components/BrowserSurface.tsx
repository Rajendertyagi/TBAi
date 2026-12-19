import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { WorkspaceRef } from "@shared/workspaceRef";
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  Home,
  MoreHorizontal,
  RotateCw,
  Sun,
  Moon,
  X,
} from "lucide-react";
import { cn } from "../../../lib/utils";
import { rightPanelConfig } from "../config";
import { isBrowserTabLive, type BrowserTabRecord } from "../state/rightPanelStore";
import { workspaceRefKey } from "../state/scopeRef";
import { useFocusPanel } from "../state/useFocusPanel";
import { browserViewportCopy as copy, diagnosticStateCopy } from "../browser/browserCopy";
import {
  diagnosticsReadFailed,
  subscribeDiagnosticsReads,
  type BrowserInstallDiagnostic,
} from "../browser/browserDiagnostics";
import { useBrowserRelay, type BrowserRelayView } from "../browser/useBrowserRelay";
import { takeControlBrowserTab } from "../browser/browserControlApi";
import {
  useBrowserChrome,
  type BrowserAction,
  type BrowserAddressView,
  type BrowserChromeView,
} from "../browser/useBrowserChrome";
import { displayAddress } from "../browser/addressBar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu";

const ACTION_CLASS =
  "rounded-md border border-border/60 bg-background px-2 py-1 text-xs text-foreground outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40";

const ICON_BUTTON_CLASS =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40";

/** The relay's own short label for the status footer. */
function relayLabel(relay: BrowserRelayView): string {
  switch (relay.phase) {
    case "streaming":
      return copy.live;
    case "connecting":
      return copy.connecting;
    case "reconnecting":
      return copy.reconnecting;
    case "closed":
      return copy.closed;
    case "unavailable":
      return copy.streamUnavailable;
    case "idle":
      return copy.waitingForFrames;
  }
}

/**
 * Failed checks as the DTO's stable facts: check id plus its category. The
 * CLI's own `fix` text is not part of the allowlisted DTO and is never shown.
 */
function FailedCheckList({ diagnostic }: { diagnostic: BrowserInstallDiagnostic }) {
  if (diagnostic.failedChecks.length === 0) return null;
  return (
    <div data-testid="browser-diagnostics-failed-checks" className="max-w-80 text-left">
      <p className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
        {copy.failedChecksLabel}
      </p>
      <ul className="mt-0.5 flex flex-col gap-0.5">
        {diagnostic.failedChecks.map((id) => {
          const category = diagnostic.failedCheckCategories[id];
          return (
            <li
              key={id}
              data-testid="browser-diagnostics-failed-check"
              className="flex items-center gap-1.5 font-mono text-2xs text-muted-foreground"
            >
              <span className="truncate">{id}</span>
              {category ? (
                <span className="shrink-0 rounded border border-border/60 px-1 uppercase">
                  {category}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Recovery card for an unusable stream: install state guidance, the
 * allowlisted diagnostic facts, and the two recovery actions. "Check again"
 * re-reads the installation; "Retry" reconnects the relay, and the card
 * disappears by itself when the relay reports streaming again.
 */
function DiagnosticsCard({
  relay,
  checkFailed,
}: {
  relay: BrowserRelayView;
  checkFailed: boolean;
}) {
  const diagnostic = relay.diagnostics;
  const busy = relay.diagnosticsLoading;
  const stateCopy = diagnostic ? diagnosticStateCopy[diagnostic.state] : null;
  const title = stateCopy?.title ?? (busy ? copy.diagnosticsLoading : copy.diagnosticsUnknownTitle);
  return (
    <div
      data-testid="browser-diagnostics"
      data-install-state={diagnostic?.state ?? "unknown"}
      aria-busy={busy || undefined}
      className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-background/95 p-6 text-center"
    >
      <h2 className="text-sm font-medium text-foreground">{title}</h2>
      {diagnostic?.message ? (
        <p
          data-testid="browser-diagnostics-message"
          className="max-w-80 text-xs text-muted-foreground"
        >
          {diagnostic.message}
        </p>
      ) : null}
      {stateCopy ? (
        <p
          data-testid="browser-diagnostics-guidance"
          className="max-w-80 text-xs text-muted-foreground"
        >
          {stateCopy.guidance}
        </p>
      ) : null}
      {diagnostic?.version ? (
        <p data-testid="browser-diagnostics-version" className="text-2xs text-muted-foreground/80">
          {copy.versionLabel} {diagnostic.version}
        </p>
      ) : null}
      {diagnostic ? <FailedCheckList diagnostic={diagnostic} /> : null}
      {diagnostic?.installHint ? (
        <code
          data-testid="browser-diagnostics-hint"
          className="max-w-80 truncate rounded-md border border-border/60 bg-muted/30 px-2 py-1 font-mono text-xs"
          title={diagnostic.installHint}
        >
          {diagnostic.installHint}
        </code>
      ) : null}
      {busy ? (
        <p data-testid="browser-diagnostics-loading" className="text-2xs text-muted-foreground">
          {copy.diagnosticsLoading}
        </p>
      ) : null}
      {checkFailed && !busy ? (
        <p
          role="alert"
          data-testid="browser-diagnostics-error"
          className="max-w-80 text-2xs text-destructive"
        >
          {diagnostic ? copy.diagnosticsFailed : copy.diagnosticsNeverChecked}
        </p>
      ) : null}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          data-testid="browser-diagnostics-refresh"
          disabled={busy}
          onClick={relay.refreshDiagnostics}
          className={ACTION_CLASS}
        >
          {busy ? copy.checking : copy.checkAgain}
        </button>
        <button
          type="button"
          data-testid="browser-relay-retry"
          onClick={relay.retry}
          className={ACTION_CLASS}
        >
          {copy.retry}
        </button>
      </div>
      <p className="max-w-80 text-2xs text-muted-foreground/80">{copy.retryGuidance}</p>
    </div>
  );
}

/** Centered state card over the viewport for the terminal/unavailable states. */
function RelayStateCard({ relay, checkFailed }: { relay: BrowserRelayView; checkFailed: boolean }) {
  if (relay.phase === "unavailable") {
    return <DiagnosticsCard relay={relay} checkFailed={checkFailed} />;
  }
  if (relay.phase === "closed") {
    return (
      <div
        data-testid="browser-relay-state"
        data-state="closed"
        className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-background/95 p-6 text-center"
      >
        <p className="text-xs text-muted-foreground">{copy.closed}</p>
        <button
          type="button"
          data-testid="browser-relay-retry"
          onClick={relay.retry}
          className={ACTION_CLASS}
        >
          {copy.reconnect}
        </button>
      </div>
    );
  }
  if (relay.phase === "connecting" && !relay.frameMetadata) {
    return (
      <div
        data-testid="browser-relay-state"
        data-state="connecting"
        className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6 text-center"
      >
        <p className="text-xs text-muted-foreground">{copy.connecting}</p>
      </div>
    );
  }
  return null;
}

/** Reconnect banner: shown while the socket retries, never blocking the last frame. */
function ReconnectBanner({ relay }: { relay: BrowserRelayView }) {
  if (relay.phase !== "reconnecting") return null;
  return (
    <div
      data-testid="browser-relay-state"
      data-state="reconnecting"
      className="absolute inset-x-0 top-0 z-10 flex items-center gap-2 bg-background/95 px-2 py-1 text-xs"
    >
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{copy.reconnecting}</span>
      <span className="shrink-0 font-mono text-2xs text-muted-foreground/80">
        {copy.reconnectAttempt(relay.reconnectAttempt, relay.maxReconnectAttempts)}
      </span>
      <button
        type="button"
        data-testid="browser-relay-retry"
        onClick={relay.retry}
        className={ACTION_CLASS}
      >
        {copy.retry}
      </button>
    </div>
  );
}

/** One icon button in the navigation row. */
function NavButton({
  testId,
  label,
  disabled,
  onClick,
  children,
}: {
  testId: string;
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={ICON_BUTTON_CLASS}
    >
      {children}
    </button>
  );
}

/**
 * Smart address bar: the styled host/path display (when not editing), the
 * editable input, and the per-scope history autocomplete.
 *
 * The input is always the interactive element - the display layer is
 * `pointer-events-none` - so a simple click lands a caret (and selects all on
 * mouse-up) while a drag keeps the substring it selected.
 */
function AddressBar({ address }: { address: BrowserAddressView }) {
  const showDisplay = address.parts !== null && !address.focused;
  return (
    <div className="relative min-w-0 flex-1">
      <div className="relative min-w-0">
        {showDisplay ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center overflow-hidden rounded-md border border-border/60 bg-muted/30 px-2 font-mono text-xs"
          >
            <span data-testid="browser-address-host" className="shrink-0 text-foreground">
              {address.parts?.host}
            </span>
            <span data-testid="browser-address-path" className="truncate text-muted-foreground">
              {address.parts?.path}
            </span>
          </div>
        ) : null}
        <input
          ref={address.inputRef}
          data-testid="browser-address-input"
          aria-label={copy.addressLabel}
          value={address.value}
          placeholder={address.placeholder}
          spellCheck={false}
          autoComplete="off"
          onFocus={address.onFocus}
          onBlur={address.onBlur}
          onChange={(event) => address.onChange(event.target.value)}
          onKeyDown={address.onKeyDown}
          onMouseUp={address.onMouseUp}
          className={cn(
            "w-full rounded-md border border-border/60 bg-muted/30 px-2 py-1 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-1 focus-visible:ring-ring",
            showDisplay && "text-transparent caret-transparent",
          )}
        />
        {/* The full URL as text: the styled display splits host and path, but
            assistive tech and tests need the one complete address. */}
        <span data-testid="browser-target-url" className="sr-only">
          {address.value}
        </span>
      </div>
      {address.error ? (
        <p
          role="alert"
          data-testid="browser-address-error"
          className="mt-0.5 truncate px-1 text-2xs text-destructive"
        >
          {address.error}
        </p>
      ) : null}
      {address.suggestionsOpen ? (
        <div
          role="listbox"
          data-testid="browser-history-list"
          onMouseDown={(event) => event.preventDefault()}
          className="absolute inset-x-0 top-full z-20 mt-1 max-h-56 overflow-y-auto rounded-md border border-border/60 bg-popover p-1 text-popover-foreground shadow-md"
        >
          {address.suggestions.length === 0 ? (
            <div className="px-2 py-1 text-2xs text-muted-foreground">
              {address.homeMode ? (
                <>
                  <div className="font-medium">{copy.homeEmpty}</div>
                  <div>{copy.homeHint}</div>
                </>
              ) : (
                <div>{copy.noMatches}</div>
              )}
            </div>
          ) : (
            address.suggestions.map((entry, index) => {
              const label = displayAddress(entry.url);
              return (
                <div
                  key={entry.url}
                  className={cn(
                    "flex items-center gap-1 rounded px-1",
                    index === address.suggestionIndex && "bg-accent",
                  )}
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={index === address.suggestionIndex}
                    data-testid="browser-history-item"
                    onClick={() => address.submit(entry.url)}
                    className="min-w-0 flex-1 truncate py-0.5 text-left font-mono text-xs outline-none"
                  >
                    {label}
                  </button>
                  <button
                    type="button"
                    data-testid="browser-history-forget"
                    aria-label={`${copy.forgetAddress}: ${label}`}
                    title={copy.forgetAddress}
                    onClick={() => address.forget(entry.url)}
                    className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground/80 outline-none hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Navigation row: Home, history, reload/stop, address bar and the zoom pill. */
function NavigationRow({ chrome }: { chrome: BrowserChromeView }) {
  const { address, navigation } = chrome;
  return (
    <div className="flex items-center gap-0.5">
      <NavButton testId="browser-home" label={copy.home} onClick={address.openHome}>
        <Home aria-hidden="true" className="size-3.5" />
      </NavButton>
      <NavButton testId="browser-back" label={copy.back} onClick={navigation.back}>
        <ArrowLeft aria-hidden="true" className="size-3.5" />
      </NavButton>
      <NavButton testId="browser-forward" label={copy.forward} onClick={navigation.forward}>
        <ArrowRight aria-hidden="true" className="size-3.5" />
      </NavButton>
      {navigation.busy ? (
        <NavButton testId="browser-stop" label={copy.stop} onClick={navigation.stop}>
          <X aria-hidden="true" className="size-3.5" />
        </NavButton>
      ) : (
        <NavButton testId="browser-reload" label={copy.reload} onClick={() => navigation.reload()}>
          <RotateCw aria-hidden="true" className="size-3.5" />
        </NavButton>
      )}
      <AddressBar address={address} />
      {chrome.zoomPercent !== null ? (
        <span
          data-testid="browser-zoom-pill"
          title={copy.pageScale}
          className="shrink-0 rounded-md border border-border/60 bg-muted/30 px-1.5 py-0.5 text-2xs tabular-nums text-muted-foreground"
        >
          {chrome.zoomPercent}%
        </span>
      ) : null}
    </div>
  );
}

/** Device bar: Fit is the default, presets are explicit sizes, plus page scheme. */
function DeviceBar({ chrome }: { chrome: BrowserChromeView }) {
  const { device } = chrome;
  const applied = device.applied;
  return (
    <div className="flex items-center gap-1">
      <span className="shrink-0 text-2xs uppercase tracking-wide text-muted-foreground">
        {copy.viewportLabelShort}
      </span>
      <div
        className="flex min-w-0 items-center gap-0.5"
        role="group"
        aria-label={copy.viewportLabelShort}
      >
        {device.presets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            data-testid={`browser-device-${preset.id}`}
            aria-pressed={device.mode === preset.id}
            onClick={() => device.selectPreset(preset.id)}
            className={cn(
              "rounded px-1.5 py-0.5 text-2xs outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-ring",
              device.mode === preset.id
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {preset.label}
          </button>
        ))}
      </div>
      {applied ? (
        <span
          data-testid="browser-viewport-size"
          className="shrink-0 font-mono text-2xs text-muted-foreground/80"
        >
          {applied.width} x {applied.height}
        </span>
      ) : null}
      <button
        type="button"
        data-testid="browser-media-toggle"
        aria-pressed={device.media === "dark"}
        aria-label={copy.pageScheme}
        title={device.media === "dark" ? copy.pageDark : copy.pageLight}
        onClick={device.toggleMedia}
        className={cn(ICON_BUTTON_CLASS, "ml-auto size-5")}
      >
        {device.media === "dark" ? (
          <Moon aria-hidden="true" className="size-3" />
        ) : (
          <Sun aria-hidden="true" className="size-3" />
        )}
      </button>
    </div>
  );
}

/** One inline action button; the same descriptor renders in the overflow menu. */
function ActionButton({ action }: { action: BrowserAction }) {
  const Icon = action.icon;
  return (
    <button
      type="button"
      data-testid={
        action.id === "external" ? "browser-open-external" : `browser-action-${action.id}`
      }
      title={action.label}
      aria-label={action.label}
      disabled={action.disabled}
      onClick={action.run}
      className={ICON_BUTTON_CLASS}
    >
      <Icon aria-hidden="true" className="size-3.5" />
    </button>
  );
}

/** Action row: what fits renders inline, the rest folds into `⋯`. */
function ActionRow({ chrome }: { chrome: BrowserChromeView }) {
  const { folded } = chrome;
  return (
    <div
      ref={chrome.actionRowRef}
      data-testid="browser-action-row"
      className="flex items-center gap-0.5 overflow-hidden"
    >
      {folded.visible.map((action) => (
        <ActionButton key={action.id} action={action} />
      ))}
      {folded.hidden.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="browser-overflow"
              title={copy.moreActions}
              aria-label={copy.moreActions}
              className={ICON_BUTTON_CLASS}
            >
              <MoreHorizontal aria-hidden="true" className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            {folded.hidden.map((action) => {
              const Icon = action.icon;
              return (
                <DropdownMenuItem
                  key={action.id}
                  data-testid={`browser-overflow-${action.id}`}
                  disabled={action.disabled}
                  onSelect={action.run}
                >
                  <Icon aria-hidden="true" />
                  {action.label}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

/** Browser toolbar stack: navigation, device presets, actions. */
function BrowserToolbar({ chrome }: { chrome: BrowserChromeView }) {
  return (
    <div className="flex shrink-0 flex-col gap-1 border-b border-border/60 px-1.5 py-1">
      <NavigationRow chrome={chrome} />
      <DeviceBar chrome={chrome} />
      <ActionRow chrome={chrome} />
      {/* Unobtrusive but always visible: the controls drive the browser, they
          do not confine its network access. */}
      <p data-testid="browser-egress-note" className="px-1 text-2xs text-muted-foreground/80">
        {copy.egressDisclosure}
      </p>
    </div>
  );
}

/**
 * Browser tab surface: the live Agent Browser viewport when the tab names a
 * page, the address entry state otherwise.
 *
 * The relay connects only for a live tab, renders frames into a `<canvas>` and
 * acks each frame after it was painted. Unmounting (panel hidden or suppressed)
 * closes the socket cleanly - the browser daemon and its tabs stay alive, and a
 * remount reconnects and refreshes once.
 *
 * `scopeRef` is the pane's DESTINATION scope (where its tab record lives),
 * passed explicitly so it stays pinned while the page itself browses another
 * project's URL. It is never derived from the page.
 */
export function BrowserSurface({
  tab,
  scopeRef,
}: {
  tab: BrowserTabRecord;
  scopeRef: WorkspaceRef | null;
}) {
  const focusPanel = useFocusPanel();
  const scopeKey = scopeRef ? workspaceRefKey(scopeRef) : null;
  const live = isBrowserTabLive(tab);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const relay = useBrowserRelay({ tab, scopeRef, canvasRef });
  const chrome = useBrowserChrome({ tab, scopeRef, relay, live });
  // Whether the latest diagnostics read failed - the relay hook keeps the last
  // good diagnostic, so this is what lets the card say the result is stale.
  const checkFailed = useSyncExternalStore(subscribeDiagnosticsReads, () =>
    diagnosticsReadFailed(scopeKey),
  );

  // One notice per agent-owned tab: dismissing it on tab A does not hide it
  // when the agent moves to tab B.
  const [dismissedAgentNoticeFor, setDismissedAgentNoticeFor] = useState<string | null>(null);
  // Takeover is a backend ownership change, not a local hide: the banner only
  // clears once the route accepted it, and a failure stays visible.
  const [takeControlPending, setTakeControlPending] = useState(false);
  const [takeControlFailedFor, setTakeControlFailedFor] = useState<string | null>(null);
  const activeNativeTab = relay.tabs.find((native) => native.active);
  const agentNoticeKey = activeNativeTab?.targetId ?? tab.id;
  const agentTargetId = activeNativeTab?.targetId ?? tab.agentBrowserTabRef ?? null;
  const agentOwned = (activeNativeTab?.owner ?? tab.owner) === "agent";
  const showAgentNotice = agentOwned && dismissedAgentNoticeFor !== agentNoticeKey;

  const takeControl = () => {
    if (!scopeRef || !agentTargetId || takeControlPending) return;
    setTakeControlPending(true);
    setTakeControlFailedFor(null);
    void takeControlBrowserTab(scopeRef, agentTargetId).then((accepted) => {
      setTakeControlPending(false);
      if (!accepted) {
        setTakeControlFailedFor(agentNoticeKey);
        return;
      }
      setDismissedAgentNoticeFor(agentNoticeKey);
      canvasRef.current?.focus();
    });
  };

  // Becoming the active Browser tab is the agent/background-caller seam: the
  // hook focuses this tab only when its scope is the displayed one, so a
  // background scope can never hijack the panel. A blank tab is address-entry
  // only and stays lazy - focusing it would open another empty tab and, later,
  // a browser session nothing asked for.
  useEffect(() => {
    if (!scopeKey || !live) return;
    focusPanel(scopeKey, {
      kind: "browser",
      ...(tab.url ? { url: tab.url } : {}),
      ...(tab.agentBrowserTabRef ? { tabRef: tab.agentBrowserTabRef } : {}),
    });
  }, [focusPanel, scopeKey, live, tab.url, tab.agentBrowserTabRef]);

  return (
    <section
      data-testid="right-panel-browser"
      data-tab-id={tab.id}
      data-live={live ? "true" : undefined}
      data-owner={tab.owner}
      data-relay-phase={live ? relay.phase : undefined}
      data-generation={live ? (relay.generation ?? undefined) : undefined}
      className="flex min-h-0 flex-1 flex-col"
    >
      <BrowserToolbar chrome={chrome} />

      {live ? (
        <>
          <div
            ref={chrome.viewportRef}
            className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/20"
          >
            <canvas
              ref={canvasRef}
              data-testid="browser-canvas"
              aria-label={copy.viewportLabel}
              tabIndex={0}
              onMouseDown={relay.onCanvasMouseDown}
              onMouseUp={relay.onCanvasMouseUp}
              onMouseMove={relay.onCanvasMouseMove}
              onMouseLeave={relay.onCanvasMouseLeave}
              onKeyDown={relay.onCanvasKeyDown}
              onKeyUp={relay.onCanvasKeyUp}
              onCompositionEnd={relay.onCanvasCompositionEnd}
              onContextMenu={(event) => event.preventDefault()}
              className="max-h-full max-w-full object-contain outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            <RelayStateCard relay={relay} checkFailed={checkFailed} />
            <ReconnectBanner relay={relay} />
            {showAgentNotice ? (
              <div
                data-testid="browser-agent-banner"
                className="absolute inset-x-0 bottom-0 z-10 flex flex-col gap-1 bg-background/95 px-2 py-1 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {copy.agentDriving}
                  </span>
                  <button
                    type="button"
                    data-testid="browser-take-control"
                    disabled={takeControlPending || agentTargetId === null}
                    onClick={takeControl}
                    className={ACTION_CLASS}
                  >
                    {takeControlPending ? copy.takingControl : copy.takeControl}
                  </button>
                  <button
                    type="button"
                    data-testid="browser-dismiss-agent"
                    onClick={() => setDismissedAgentNoticeFor(agentNoticeKey)}
                    className={ACTION_CLASS}
                  >
                    {copy.dismiss}
                  </button>
                </div>
                {takeControlFailedFor === agentNoticeKey ? (
                  <p
                    role="alert"
                    data-testid="browser-take-control-error"
                    className="truncate text-2xs text-destructive"
                  >
                    {copy.takeControlFailed}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
          <div
            data-testid="browser-relay-status"
            data-phase={relay.phase}
            data-relay-state={relay.relayState ?? undefined}
            className="flex shrink-0 items-center gap-1.5 border-t border-border/60 px-2 py-1 text-2xs text-muted-foreground"
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                relay.phase === "streaming" ? "bg-success" : "bg-muted-foreground/50",
              )}
            />
            <span className="truncate">{relayLabel(relay)}</span>
            {relay.streamStatus?.viewportWidth && relay.streamStatus.viewportHeight ? (
              <span className="ml-auto shrink-0 font-mono">
                {relay.streamStatus.viewportWidth} x {relay.streamStatus.viewportHeight}
              </span>
            ) : null}
          </div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <Globe aria-hidden="true" className="size-6 text-muted-foreground/60" />
          <h2 className="text-sm font-medium text-foreground">Browser</h2>
          <span className="text-2xs uppercase tracking-wide text-muted-foreground">
            {rightPanelConfig.copy.browserAddress}
          </span>
          <p className="max-w-60 text-xs text-muted-foreground">
            {rightPanelConfig.copy.browserPlaceholder}
          </p>
        </div>
      )}
    </section>
  );
}
