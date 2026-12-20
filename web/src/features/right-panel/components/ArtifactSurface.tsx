import type { WorkspaceRef } from "@shared/workspaceRef";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Check, Copy, Download, ExternalLink, Maximize2, RotateCw, Terminal } from "lucide-react";
import { copyTextFromMenu } from "../../../lib/clipboard";
import { cn } from "../../../lib/utils";
import { rightPanelConfig } from "../config";
import {
  ARTIFACT_VIEWPORT_PRESETS,
  ARTIFACT_VIEWS,
  useRightPanelStore,
  type ArtifactTabRecord,
  type ArtifactView,
  type ArtifactViewportPreset,
} from "../state/rightPanelStore";
import { ArtifactCodeView } from "../artifact/ArtifactCodeView";
import { ArtifactPreview } from "../artifact/ArtifactPreview";
import { ArtifactSandboxView, ArtifactConsoleDrawer } from "../artifact/ArtifactSandboxView";
import {
  ArtifactErrorState,
  ArtifactLoadingState,
  ArtifactUnavailableState,
} from "../artifact/ArtifactStateViews";
import {
  downloadArtifactSource,
  openArtifactInExternalWindow,
  requestArtifactFullscreen,
} from "../artifact/artifactActions";
import {
  isSandboxedArtifactKind,
  isTsxArtifactKind,
  tailwindBearingHtml,
} from "../artifact/artifactHarness";
import { useArtifactFixAction } from "../artifact/fixWithAi";
import { ARTIFACT_SRCDOC_MAX_CHARS } from "../artifact/limits";
import { describeArtifactCompileError } from "../artifact/previewRuntime";
import { useArtifactSandbox } from "../artifact/useArtifactSandbox";
import { useArtifactSource, type ArtifactSourceResolver } from "../artifact/useArtifactSource";
import { useElementWidth } from "../artifact/useElementWidth";
import { ARTIFACT_VIEWPORT_LABELS, describeArtifactViewport } from "../artifact/viewport";

const copy = rightPanelConfig.copy;

const ACTION_CLASS =
  "flex items-center gap-1 rounded-md border border-border/60 bg-background px-2 py-1 text-xs text-foreground outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40";

const TOGGLE_OPTION_CLASS =
  "rounded px-2 py-0.5 text-xs outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40";

/** Selected/unselected styling of one toggle option. */
function toggleOptionClass(active: boolean): string {
  return cn(
    TOGGLE_OPTION_CLASS,
    active
      ? "bg-background text-foreground shadow-sm"
      : "text-muted-foreground hover:text-foreground",
  );
}

/** User-facing label per persisted Artifact view. */
const VIEW_LABEL: Record<ArtifactView, string> = {
  preview: copy.artifactPreview,
  code: copy.artifactCode,
  split: copy.artifactSplit,
};

/** One resolved source, narrowed to the ok branch. */
type ResolvedSource = Extract<ReturnType<typeof useArtifactSource>["state"], { status: "ok" }>;

/** One toolbar action; `title` is the disabled reason when it is disabled. */
function ToolbarButton({
  testId,
  label,
  icon,
  disabled,
  title,
  pressed,
  onClick,
}: {
  testId: string;
  label: string;
  icon: ReactNode;
  disabled: boolean;
  title: string;
  pressed?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      title={title}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(ACTION_CLASS, pressed && "bg-muted")}
    >
      {icon}
      {label}
    </button>
  );
}

/**
 * Preview with the per-tab viewport preset.
 *
 * The preset is a TARGET width; this pane measures itself and the note states
 * the actual scale whenever the pane cannot hold the preset. maxWidth is
 * runtime geometry derived from the preset, which is why it is an inline
 * style rather than a Tailwind class.
 */
function ArtifactPreviewPane({
  preset,
  fill = false,
  previewRef,
  children,
}: {
  preset: ArtifactViewportPreset;
  /** Stretch the child to the pane's height (the sandbox iframe needs it). */
  fill?: boolean;
  /**
   * The element Fullscreen targets. Exactly one preview pane is mounted per
   * surface, so one ref always names the visible preview whatever its kind.
   */
  previewRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const { ref, width } = useElementWidth();
  const fit = describeArtifactViewport(preset, width);
  return (
    <div
      ref={previewRef}
      data-testid="artifact-preview-pane"
      data-preset={preset}
      data-scale={fit.scale}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div ref={ref} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-auto p-3">
          <div
            className={cn("mx-auto w-full", fill && "h-full min-h-0")}
            style={fit.maxWidth !== null ? { maxWidth: fit.maxWidth } : undefined}
          >
            {children}
          </div>
        </div>
      </div>
      <p
        data-testid="artifact-scale-note"
        className="shrink-0 border-t border-border/40 px-3 py-1 text-2xs text-muted-foreground"
      >
        {fit.note}
      </p>
    </div>
  );
}

/** The tab's view over one resolved non-sandbox source: preview, code, or both. */
function ArtifactViews({
  resolved,
  view,
  preset,
  previewRef,
}: {
  resolved: ResolvedSource;
  view: ArtifactView;
  preset: ArtifactViewportPreset;
  previewRef: Ref<HTMLDivElement>;
}) {
  if (view === "code") {
    return (
      <div data-testid="artifact-view-code" className="flex min-h-0 flex-1 flex-col">
        <p className="shrink-0 px-3 pt-1 text-2xs text-muted-foreground">
          {copy.artifactPresetAppliesToPreview}
        </p>
        <ArtifactCodeView source={resolved.source} language={resolved.language} />
      </div>
    );
  }
  if (view === "preview") {
    return (
      <ArtifactPreviewPane preset={preset} previewRef={previewRef}>
        <ArtifactPreview resolved={resolved} />
      </ArtifactPreviewPane>
    );
  }
  return (
    <div
      data-testid="artifact-view-split"
      className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_minmax(0,1fr)]"
    >
      <ArtifactPreviewPane preset={preset} previewRef={previewRef}>
        <ArtifactPreview resolved={resolved} />
      </ArtifactPreviewPane>
      <div className="flex min-h-0 flex-col border-t border-border/60">
        <ArtifactCodeView source={resolved.source} language={resolved.language} />
      </div>
    </div>
  );
}

/**
 * Read-only Artifact surface for one workbench tab.
 *
 * Resolves the SELECTED version through the P4a-0 resolver and renders it by
 * kind: Markdown/JSON/Mermaid/plain code through existing TBAi renderers, and
 * HTML/SVG through the sandboxed iframe (P4a-3) - the ONLY place artifact
 * source is executed, and never in the parent DOM. View and viewport preset
 * are read from and written to THIS tab only (`tab.view`, `tab.viewportPreset`),
 * so switching tabs or scopes never changes another tab's state.
 */
export function ArtifactSurface({
  tab,
  scopeRef,
  resolveSource,
}: {
  tab: ArtifactTabRecord;
  scopeRef: WorkspaceRef | null;
  /** Test seam: overrides the feature resolver (default `resolveArtifactSource`). */
  resolveSource?: ArtifactSourceResolver;
}) {
  const setView = useRightPanelStore((s) => s.setArtifactView);
  const setPreset = useRightPanelStore((s) => s.setViewportPreset);
  const selectVersion = useRightPanelStore((s) => s.selectArtifactVersion);
  // Strict parsing keeps the index in range; the fallback keeps a hand-mutated
  // store from crashing the surface.
  const version = tab.versions[tab.selectedVersionIndex] ?? tab.versions[0] ?? null;
  const { state, retry } = useArtifactSource(version, resolveSource);
  const sandbox = useArtifactSandbox(state);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [copyResult, setCopyResult] = useState<"idle" | "copied" | "failed">("idle");
  const [windowBlocked, setWindowBlocked] = useState(false);
  const previewRef = useRef<HTMLDivElement | null>(null);

  const resolved = state.status === "ok" ? state : null;
  const source = resolved?.source ?? null;
  const kind = resolved?.kind ?? null;
  // A version whose part is still arriving has no final source yet: Copy and
  // Download are held until it settles.
  const streaming = resolved?.streaming === true;
  const conversationId = version?.conversationId ?? null;
  const messageId = version?.messageId ?? null;
  const partId = version?.partId ?? null;

  // The drawer offers Fix with AI for its latest error, through the displayed
  // scope's bridged chat only (the hook refuses every other scope). A
  // structured compile error is the more specific error when both exist: it
  // is what the user has to fix.
  const compileError = sandbox.compileError;
  const latestRuntimeError =
    [...sandbox.log.entries]
      .reverse()
      .find((entry) => entry.type === "error" || entry.level === "error") ?? null;
  const fixError =
    compileError !== null ? describeArtifactCompileError(compileError) : latestRuntimeError?.text;
  const fixErrorKey =
    compileError !== null
      ? sandbox.compileErrorKey
      : latestRuntimeError
        ? String(latestRuntimeError.seq)
        : null;
  const fix = useArtifactFixAction({
    artifactRef: version,
    scopeRef,
    error: fixError ?? null,
    errorKey: fixErrorKey,
  });

  // A compile failure is only visible in the drawer, so bring it up: a
  // failure the user cannot see is indistinguishable from a blank preview.
  useEffect(() => {
    if (compileError !== null) setConsoleOpen(true);
  }, [compileError]);

  // One-shot feedback belongs to one source: a version switch clears it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the three ids ARE the source identity; `setCopyResult`/`setWindowBlocked` are stable setters.
  useEffect(() => {
    setCopyResult("idle");
    setWindowBlocked(false);
  }, [conversationId, messageId, partId]);

  const canReload = sandbox.active && !sandbox.oversized;
  const canActOnSource = source !== null && kind !== null && !streaming;
  const isTsx = kind !== null && isTsxArtifactKind(kind);
  // TSX/JSX opens the ASSEMBLED harness (the srcdoc), never raw TSX. HTML that
  // relies on Tailwind utilities opens its assembled srcdoc too: the raw source
  // would drop the preview Tailwind runtime. Every other kind opens its exact
  // source.
  const opensAssembledDocument =
    isTsx || (kind === "html" && source !== null && tailwindBearingHtml(source));
  const openWindowDocument = opensAssembledDocument ? sandbox.srcdoc : source;
  const canOpenWindow =
    canActOnSource &&
    isSandboxedArtifactKind(kind) &&
    openWindowDocument !== null &&
    !(isTsx && (sandbox.compiling || compileError !== null));
  /** Why Open in window is disabled, or null when it is not. */
  const openWindowReason = canOpenWindow
    ? null
    : !canActOnSource
      ? copy.artifactSourceUnavailable
      : isTsx && sandbox.compiling
        ? copy.artifactOpenWindowCompiling
        : copy.artifactOpenWindowUnavailable;
  const canToggleConsole = canReload || compileError !== null;
  /** Why Copy/Download are disabled, or null when they are not. */
  const sourceActionReason = canActOnSource
    ? null
    : streaming
      ? copy.artifactStreaming
      : copy.artifactSourceUnavailable;

  const onCopy = () => {
    if (source === null) return;
    void copyTextFromMenu(source).then((ok) => setCopyResult(ok ? "copied" : "failed"));
  };
  const onDownload = () => {
    if (source === null || kind === null) return;
    downloadArtifactSource(source, kind);
  };
  const onOpenWindow = () => {
    if (source === null || kind === null || openWindowDocument === null) return;
    setWindowBlocked(
      !openArtifactInExternalWindow(
        source,
        kind,
        opensAssembledDocument ? openWindowDocument : null,
      ),
    );
  };

  /** Preview + sandbox, kept mounted across view switches (hidden in Code). */
  const sandboxBody = sandbox.oversized ? (
    <div
      data-testid="artifact-oversized"
      role="alert"
      className="flex min-h-0 flex-1 flex-col gap-1 p-3"
    >
      <p className="text-xs font-medium text-foreground">
        {copy.artifactOversized(ARTIFACT_SRCDOC_MAX_CHARS)}
      </p>
      <p className="text-xs text-muted-foreground">{copy.artifactOversizedDetail}</p>
    </div>
  ) : (
    <div data-testid="artifact-sandbox-host" className="flex min-h-0 flex-1 flex-col">
      <div
        data-testid="artifact-preview-region"
        className={cn("flex min-h-0 flex-1 flex-col", tab.view === "code" && "hidden")}
      >
        <ArtifactPreviewPane preset={tab.viewportPreset} fill previewRef={previewRef}>
          <ArtifactSandboxView sandbox={sandbox} />
        </ArtifactPreviewPane>
      </div>
      {tab.view !== "preview" ? (
        <div className="flex min-h-0 flex-1 flex-col border-t border-border/60">
          <ArtifactCodeView source={sandbox.source ?? ""} language={sandbox.language} />
        </div>
      ) : null}
      {/* Outside the hidden preview region: console output stays readable in Code view. */}
      {consoleOpen ? (
        <ArtifactConsoleDrawer
          log={sandbox.log}
          onClear={sandbox.clearLog}
          fix={{ onFixWithAi: fix.fix, disabled: fix.disabled, sent: fix.sent }}
          compileError={compileError}
          compiling={sandbox.compiling}
        />
      ) : null}
    </div>
  );

  let content: ReactNode;
  if (state.status === "unavailable") {
    content = version ? (
      <ArtifactUnavailableState reason={state.reason} version={version} />
    ) : (
      <p className="p-6 text-center text-xs text-muted-foreground">{copy.artifactNoVersion}</p>
    );
  } else if (state.status === "error") {
    content = <ArtifactErrorState reason={state.reason} onRetry={retry} />;
  } else if (sandbox.active) {
    // Sandboxable and either resolved or still loading the next version: the
    // iframe stays mounted so a version switch updates srcdoc in place.
    content = sandboxBody;
  } else if (state.status === "loading") {
    content = <ArtifactLoadingState />;
  } else {
    content = (
      <ArtifactViews
        resolved={state}
        view={tab.view}
        preset={tab.viewportPreset}
        previewRef={previewRef}
      />
    );
  }

  return (
    <section
      data-testid="right-panel-artifact"
      data-tab-id={tab.id}
      data-view={tab.view}
      data-viewport-preset={tab.viewportPreset}
      className="flex min-h-0 flex-1 flex-col"
    >
      <header className="flex flex-col gap-1 border-b border-border/40 px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="shrink-0 text-2xs uppercase tracking-wide text-muted-foreground">
            {copy.artifactRef}
          </span>
          {version ? (
            <span
              data-testid="artifact-source-ref"
              data-conversation-id={version.conversationId}
              data-message-id={version.messageId}
              data-part-id={version.partId}
              title={`${version.conversationId} / ${version.messageId} / ${version.partId}`}
              className="min-w-0 truncate rounded-md border border-border/60 bg-muted/30 px-2 py-1 font-mono text-2xs text-foreground"
            >
              {version.conversationId} / {version.messageId} / {version.partId}
            </span>
          ) : null}
          {tab.versions.length > 1 ? (
            <>
              <span
                data-testid="artifact-version-label"
                className="shrink-0 text-2xs text-muted-foreground"
              >
                {copy.artifactVersion(tab.selectedVersionIndex + 1, tab.versions.length)}
              </span>
              <div
                role="group"
                aria-label={copy.artifactVersionGroup}
                data-testid="artifact-version-switcher"
                className="flex shrink-0 items-center gap-0.5 rounded-md bg-muted/50 p-0.5"
              >
                {tab.versions.map((versionRef, index) => (
                  <button
                    key={`${versionRef.conversationId}/${versionRef.messageId}/${versionRef.partId}`}
                    type="button"
                    aria-pressed={tab.selectedVersionIndex === index}
                    title={copy.artifactVersion(index + 1, tab.versions.length)}
                    data-version-index={index}
                    disabled={!scopeRef}
                    onClick={() => {
                      if (scopeRef) selectVersion(scopeRef, tab.id, index);
                    }}
                    className={toggleOptionClass(tab.selectedVersionIndex === index)}
                  >
                    v{index + 1}
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <div
            role="group"
            aria-label={copy.artifactViewGroup}
            data-testid="artifact-view-toggle"
            className="flex items-center gap-0.5 rounded-md bg-muted/50 p-0.5"
          >
            {ARTIFACT_VIEWS.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={tab.view === option}
                data-view={option}
                disabled={!scopeRef}
                onClick={() => {
                  if (scopeRef) setView(scopeRef, tab.id, option);
                }}
                className={toggleOptionClass(tab.view === option)}
              >
                {VIEW_LABEL[option]}
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label={copy.artifactViewportGroup}
            data-testid="artifact-viewport-toggle"
            className="flex items-center gap-0.5 rounded-md bg-muted/50 p-0.5"
          >
            {ARTIFACT_VIEWPORT_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                aria-pressed={tab.viewportPreset === preset}
                data-preset={preset}
                disabled={!scopeRef}
                onClick={() => {
                  if (scopeRef) setPreset(scopeRef, tab.id, preset);
                }}
                className={toggleOptionClass(tab.viewportPreset === preset)}
              >
                {ARTIFACT_VIEWPORT_LABELS[preset]}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <ToolbarButton
            testId="artifact-action-reload"
            label={copy.artifactReload}
            icon={<RotateCw aria-hidden="true" className="size-3" />}
            disabled={!canReload}
            title={canReload ? copy.artifactReload : copy.artifactReloadUnavailable}
            onClick={sandbox.reload}
          />
          <ToolbarButton
            testId="artifact-action-copy"
            label={
              copyResult === "failed"
                ? copy.artifactCopyFailed
                : copyResult === "copied"
                  ? copy.copied
                  : copy.copyCode
            }
            icon={
              copyResult === "copied" ? (
                <Check aria-hidden="true" className="size-3" />
              ) : (
                <Copy aria-hidden="true" className="size-3" />
              )
            }
            disabled={!canActOnSource}
            title={sourceActionReason ?? copy.copyCode}
            onClick={onCopy}
          />
          <ToolbarButton
            testId="artifact-action-download"
            label={copy.download}
            icon={<Download aria-hidden="true" className="size-3" />}
            disabled={!canActOnSource}
            title={sourceActionReason ?? copy.download}
            onClick={onDownload}
          />
          <ToolbarButton
            testId="artifact-action-fullscreen"
            label={copy.artifactFullscreen}
            icon={<Maximize2 aria-hidden="true" className="size-3" />}
            disabled={!canActOnSource || tab.view === "code" || sandbox.oversized}
            title={
              !canActOnSource
                ? copy.artifactSourceUnavailable
                : tab.view === "code" || sandbox.oversized
                  ? copy.artifactFullscreenUnavailable
                  : copy.artifactFullscreen
            }
            onClick={() => {
              void requestArtifactFullscreen(previewRef.current);
            }}
          />
          <ToolbarButton
            testId="artifact-action-window"
            label={windowBlocked ? copy.artifactOpenWindowBlocked : copy.artifactOpenWindow}
            icon={<ExternalLink aria-hidden="true" className="size-3" />}
            disabled={!canOpenWindow}
            title={openWindowReason ?? copy.artifactOpenWindow}
            onClick={onOpenWindow}
          />
          {/*
            Permanently disabled by design: a version is an ArtifactRef
            rendered as srcDoc, and a srcDoc version has no URL - there is
            nothing to hand to an external browser. Do not enable this
            without a real URL. Kept visible with the reason instead of
            silently absent; "Open in window" is the escape hatch that works.
          */}
          <ToolbarButton
            testId="artifact-action-external"
            label={copy.openExternal}
            icon={<ExternalLink aria-hidden="true" className="size-3" />}
            disabled
            title={copy.artifactExternalUnavailable}
          />
          <ToolbarButton
            testId="artifact-action-console"
            label={
              sandbox.log.entries.length > 0
                ? `${copy.artifactConsole} (${sandbox.log.entries.length})`
                : copy.artifactConsole
            }
            icon={<Terminal aria-hidden="true" className="size-3" />}
            disabled={!canToggleConsole}
            pressed={consoleOpen}
            title={canToggleConsole ? copy.artifactConsole : copy.artifactConsoleUnavailable}
            onClick={() => setConsoleOpen((open) => !open)}
          />
        </div>
      </header>

      {content}
    </section>
  );
}
