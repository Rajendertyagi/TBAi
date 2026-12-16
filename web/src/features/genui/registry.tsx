/**
 * The GenUI component registry.
 *
 * Owner: `web/src/features/genui/`. Maps the shared catalog's component names
 * to implementations: every standard shadcn component, with the URL-bearing
 * ones (Image, Avatar, Link) wrapped in TBAi's origin policy, plus a readable
 * fallback for unknown component types.
 *
 * Module-scope constants only: a fresh registry per render remounts the
 * renderer and resets interaction state.
 */

import {
  Component,
  Fragment,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { boundChartData } from "./charts/chartData";
import type { ChartViewProps } from "./charts/ChartKit";
import { type ComponentRenderProps, defineRegistry, useBoundProp } from "@json-render/react";
import { shadcnComponents } from "@json-render/shadcn";
import { genUiCatalog } from "@shared/genui/catalog";
import { toast } from "sonner";
import { logger } from "@/lib/logger";
import { openExternalUrl } from "@/lib/platform";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { GENUI_MAX_SNIPPET_CHARS } from "@/config/markdown";
import { SubmittedContext } from "./submittedContext";
import { isAllowedGenUiUrl, genUiLinkOpenTarget } from "./urlPolicy";

/**
 * One value that is two-way bound when the spec binds it, and ordinary local
 * state when it does not - so a card without `$bindState` still clicks.
 */
function useChoiceValue(
  propValue: unknown,
  bindingPath: string | undefined,
): [unknown, (next: unknown) => void] {
  const [bound, setBound] = useBoundProp<unknown>(propValue, bindingPath);
  const [local, setLocal] = useState<unknown>(propValue);
  if (bindingPath === undefined) return [local, setLocal];
  return [bound, setBound];
}

interface ChoiceOption {
  readonly label: string;
  readonly value: string;
  readonly description: string | null;
}

/** Accepts plain strings or { label, value, description } objects. */
function normalizeChoiceOptions(raw: unknown): ChoiceOption[] {
  if (!Array.isArray(raw)) return [];
  const options: ChoiceOption[] = [];
  // Values are React keys AND toggle identities: a duplicated value would
  // warn on keys and toggle both rows at once. First occurrence wins.
  const seen = new Set<string>();
  const push = (option: ChoiceOption): void => {
    if (seen.has(option.value)) return;
    seen.add(option.value);
    options.push(option);
  };
  for (const entry of raw) {
    if (typeof entry === "string") {
      push({ label: entry, value: entry, description: null });
      continue;
    }
    if (entry === null || typeof entry !== "object") continue;
    const option = entry as Record<string, unknown>;
    if (typeof option.label !== "string") continue;
    push({
      label: option.label,
      value: typeof option.value === "string" ? option.value : option.label,
      description: typeof option.description === "string" ? option.description : null,
    });
  }
  return options;
}

/** Prop names the fallback will show as a label, in preference order. */
const FALLBACK_TEXT_PROP_NAMES = ["title", "label", "heading", "text", "value"] as const;

/** Says a URL was refused, with the URL kept for the Raw view/debugging. */
function BlockedUrl({ url, kind }: { readonly url: string; readonly kind: string }) {
  return (
    <span
      data-genui-blocked-url={kind}
      title={url}
      className="text-muted-foreground inline-block max-w-full text-xs break-all"
    >
      Blocked {kind}: {url}
    </span>
  );
}

/**
 * What a URL-bearing prop holds.
 *
 * `absent` (undefined, null or an empty/whitespace string) is passed upstream
 * on purpose: the library then renders its own placeholder (an image
 * placeholder, an initials avatar, a `#` anchor). `invalid` is a present
 * NON-string value - the DOM would coerce it (`src={["https://evil/x.png"]}`
 * fetches that URL), so it is blocked, never treated as empty.
 */
/**
 * The chart implementations load through a SECOND lazy boundary: a plain
 * GenUI block never fetches Recharts, only a block that actually contains a
 * chart does. Deliberately NOT React.lazy: a rejected lazy promise is cached
 * forever, so Retry could never re-import a failed chunk. This loader clears
 * its cached promise on failure (the `streamdownGenUI.tsx` pattern), so a
 * retry really does fetch again.
 */
type ChartViewComponent = ComponentType<ChartViewProps>;
let chartKitPromise: Promise<ChartViewComponent> | null = null;
function loadChartKit(): Promise<ChartViewComponent> {
  chartKitPromise ??= import("./charts/ChartKit")
    .then((module) => module.default)
    .catch((cause: unknown) => {
      chartKitPromise = null;
      throw cause;
    });
  return chartKitPromise;
}

type ChartKind = "BarChart" | "LineChart" | "AreaChart" | "PieChart";

/** Keeps one broken chart from taking the block down; retry remounts it. */
class ChartBoundary extends Component<
  { readonly children: ReactNode },
  { failed: boolean; attempt: number }
> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    logger.error("genui", "genui.chart_render_failed", {
      errorType: error instanceof Error ? error.name : typeof error,
    });
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground text-xs underline"
          onClick={() => this.setState((prev) => ({ failed: false, attempt: prev.attempt + 1 }))}
        >
          The chart could not be drawn - retry
        </button>
      );
    }
    return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
  }
}

interface ChartPropsShape {
  readonly data: unknown;
  readonly series?: unknown;
  readonly height?: number | null;
  readonly xKey?: unknown;
  readonly yKey?: unknown;
}

/** Bounds the data, then mounts the lazily imported chart module. */
function ChartBlock({
  kind,
  props,
}: {
  readonly kind: ChartKind;
  readonly props: ChartPropsShape;
}) {
  const bounded = useMemo(
    () =>
      boundChartData(props.data, kind !== "PieChart", {
        xKey: props.xKey,
        yKey: props.yKey,
        series: props.series,
      }),
    [props.data, kind, props.xKey, props.yKey, props.series],
  );
  const [ChartView, setChartView] = useState<ChartViewComponent | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const lastAttempt = useRef(attempt);
  useEffect(() => {
    if (bounded === null) return;
    // Retry bumps `attempt` to re-run this effect (and re-import); the ref
    // read makes the dependency honest rather than decorative.
    if (lastAttempt.current !== attempt) lastAttempt.current = attempt;
    let alive = true;
    loadChartKit()
      .then((component) => {
        if (alive) setChartView(() => component);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        logger.error("genui", "genui.chart_load_failed", {
          errorType: error instanceof Error ? error.name : typeof error,
        });
        setLoadFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [attempt, bounded]);
  if (bounded === null) {
    return <p className="text-muted-foreground my-1 text-xs">Chart data is empty or invalid.</p>;
  }
  if (loadFailed) {
    return (
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground text-xs underline"
        onClick={() => {
          setLoadFailed(false);
          setAttempt((value) => value + 1);
        }}
      >
        The chart could not be drawn - retry
      </button>
    );
  }
  if (ChartView === null) {
    return (
      <div
        data-genui-chart-loading
        className="bg-muted my-1 h-40 animate-pulse rounded-md"
        aria-hidden="true"
      />
    );
  }
  // The series caption: the string form, or the first entry's display label
  // (falling back to its key) when the Recharts array form was used.
  const seriesLabel = ((): string | null => {
    if (typeof props.series === "string") return props.series;
    if (!Array.isArray(props.series) || props.series.length === 0) return null;
    const first: unknown = props.series[0];
    if (first === null || typeof first !== "object") return null;
    const entry = first as Record<string, unknown>;
    if (typeof entry.label === "string" && entry.label !== "") return entry.label;
    return typeof entry.key === "string" && entry.key !== "" ? entry.key : null;
  })();
  return (
    <ChartBoundary>
      <ChartView
        kind={kind}
        data={bounded.data}
        series={seriesLabel}
        height={props.height ?? null}
        truncated={bounded.truncated}
      />
    </ChartBoundary>
  );
}

type UrlProp =
  | { readonly kind: "absent" }
  | { readonly kind: "invalid"; readonly value: unknown }
  | { readonly kind: "string"; readonly value: string };

function readUrlProp(props: Record<string, unknown> | undefined, name: string): UrlProp {
  const value = props?.[name];
  if (value === undefined || value === null) return { kind: "absent" };
  if (typeof value === "string") {
    // One rule for all three wrappers: an empty value is "no URL", not a
    // blocked one - upstream already renders the right placeholder for it.
    return value.trim() === "" ? { kind: "absent" } : { kind: "string", value };
  }
  return { kind: "invalid", value };
}

/** A non-string value as readable text (the Raw view and the notice). */
function describeValue(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Props as upstream should see them.
 *
 * Upstream branches on TRUTHINESS (`props.src`), so a whitespace-only value
 * would render an `img` with `src="   "` instead of the placeholder. An
 * absent-because-whitespace value is rewritten to `""` (falsy) so the
 * placeholder / initials / anchor behavior is the one the tests assert.
 */
function upstreamUrlProps<P extends { readonly props?: unknown }>(props: P, name: string): P {
  const value = (props.props as Record<string, unknown> | undefined)?.[name];
  if (typeof value !== "string" || value.trim() !== "") return props;
  return { ...props, props: { ...(props.props as Record<string, unknown>), [name]: "" } };
}

/** Opens an allowed GenUI link outside the webview, surfacing failures. */
function openGenUiLink(target: string): void {
  openExternalUrl(target).catch((cause: unknown) => {
    logger.error("chat", "genui_link_open_failed", {
      url: target,
      error: cause instanceof Error ? cause.message : String(cause),
    });
    // Mirrors D6's MarkdownLink: a blocked popup is reported, never silent.
    toast.error("Could not open link.");
  });
}

const ShadcnImage = shadcnComponents.Image;
const GuardedImage: typeof ShadcnImage = (props) => {
  const src = readUrlProp(props.props as Record<string, unknown> | undefined, "src");
  if (src.kind === "invalid") return <BlockedUrl url={describeValue(src.value)} kind="image" />;
  if (src.kind === "string" && !isAllowedGenUiUrl(src.value, "image"))
    return <BlockedUrl url={src.value} kind="image" />;
  // Open https images are allowed (maintainer decision 2026-12-14). The
  // upstream component forwards no arbitrary img attributes, so no
  // referrerPolicy can be applied here - the beacon risk is accepted.
  return <ShadcnImage {...upstreamUrlProps(props, "src")} />;
};

const ShadcnAvatar = shadcnComponents.Avatar;
const GuardedAvatar: typeof ShadcnAvatar = (props) => {
  const src = readUrlProp(props.props as Record<string, unknown> | undefined, "src");
  if (src.kind === "invalid") return <BlockedUrl url={describeValue(src.value)} kind="image" />;
  if (src.kind === "string" && !isAllowedGenUiUrl(src.value, "image"))
    return <BlockedUrl url={src.value} kind="image" />;
  return <ShadcnAvatar {...upstreamUrlProps(props, "src")} />;
};

const ShadcnLink = shadcnComponents.Link;
const GuardedLink: typeof ShadcnLink = (props) => {
  const href = readUrlProp(props.props as Record<string, unknown> | undefined, "href");
  if (href.kind === "invalid") return <BlockedUrl url={describeValue(href.value)} kind="link" />;
  const raw = href.kind === "string" ? href.value : "";
  // ONE source of truth: the same normalized target the guard accepted is
  // what the click handler opens.
  const target = genUiLinkOpenTarget(raw);
  if (href.kind === "string" && raw.trim() !== "" && target === null)
    return <BlockedUrl url={raw} kind="link" />;

  const open = (): void => {
    if (target !== null) openGenUiLink(target);
  };

  return (
    <span
      className="contents"
      onClickCapture={(event) => {
        // Middle-click is handled by auxclick; ignoring it here keeps exactly
        // one open (the D6 MarkdownLink contract).
        if (event.button === 1) return;
        event.preventDefault();
        open();
      }}
      onAuxClickCapture={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        open();
      }}
    >
      <ShadcnLink {...upstreamUrlProps(props, "href")} />
    </span>
  );
};

const ShadcnStack = shadcnComponents.Stack;
/**
 * Upstream Stack defaults `align` to "start" (`items-start`), so children of
 * a vertical stack are shrink-to-fit: a charts Grid inside one collapsed and
 * each chart drew into a sliver. A vertical stack with no explicit align
 * therefore stretches (the plain flex-col default); an explicit align always
 * wins and horizontal stacks are unchanged. Layout stays upstream's - this
 * only supplies the missing align value.
 */
const StretchStack: typeof ShadcnStack = (props) => {
  const stackProps = props.props as Record<string, unknown> | undefined;
  const direction = stackProps?.direction;
  const align = stackProps?.align;
  if (direction === "horizontal" || (align !== undefined && align !== null)) {
    return <ShadcnStack {...props} />;
  }
  return <ShadcnStack {...props} props={{ ...props.props, align: "stretch" }} />;
};

/** Readable stand-in for a component type the registry does not know. */
export function GenUIFallback({ element, children }: ComponentRenderProps) {
  const props = (element.props ?? {}) as Record<string, unknown>;
  const text = FALLBACK_TEXT_PROP_NAMES.map((name) => props[name]).find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  return (
    <div
      data-genui-fallback={element.type}
      className="border-border/60 text-muted-foreground my-2 rounded-md border border-dashed px-3 py-2 text-xs"
    >
      <span className="font-mono">{element.type}</span>
      {text ? <span> - {text}</span> : null}
      {children}
    </div>
  );
}

export const { registry } = defineRegistry(genUiCatalog, {
  components: {
    ...shadcnComponents,
    Stack: StretchStack,
    Image: GuardedImage,
    Avatar: GuardedAvatar,
    Link: GuardedLink,
    Metric: ({ props }) => (
      <dl
        data-genui-metric
        className="bg-card-soft ring-card-outline m-1 flex min-w-0 flex-col gap-0.5 rounded-lg p-3 ring-1"
      >
        <dt className="text-muted-foreground text-2xs font-medium tracking-wide uppercase">
          {props.label}
        </dt>
        <dd className="m-0 flex flex-wrap items-baseline gap-2">
          <span className="text-foreground text-xl font-semibold tabular-nums">{props.value}</span>
          {props.delta ? (
            <span
              className={`text-xs font-medium ${
                props.trend === "up"
                  ? "text-success"
                  : props.trend === "down"
                    ? "text-destructive"
                    : "text-muted-foreground"
              }`}
            >
              {props.delta}
            </span>
          ) : null}
        </dd>
        {props.caption ? (
          <dd className="text-muted-foreground m-0 text-2xs">{props.caption}</dd>
        ) : null}
      </dl>
    ),
    CodeSnippet: ({ props }) => {
      const { isCopied, copyToClipboard } = useCopyToClipboard();
      // A partial/malformed spec can omit `code` entirely: never throw here.
      const code = typeof props.code === "string" ? props.code : String(props.code ?? "");
      const truncated = code.length > GENUI_MAX_SNIPPET_CHARS;
      const shown = truncated ? code.slice(0, GENUI_MAX_SNIPPET_CHARS) : code;
      return (
        <div
          data-genui-code-snippet
          className="border-border/50 bg-muted/30 my-1 min-w-0 overflow-hidden rounded-lg border"
        >
          <div className="text-muted-foreground border-border/50 flex items-center justify-between gap-2 border-b px-3 py-1 text-2xs">
            <span className="truncate">{props.title ?? props.language ?? "code"}</span>
            <button
              type="button"
              className="hover:text-foreground shrink-0"
              aria-label="Copy snippet"
              // The FULL source is copied - the display may be truncated.
              onClick={() => copyToClipboard(code)}
            >
              {isCopied ? "Copied" : "Copy"}
            </button>
          </div>
          {code === "" ? (
            <p className="text-muted-foreground px-3 py-3 text-xs">Empty snippet</p>
          ) : (
            <pre className="aui-md-pre overflow-x-auto p-3 text-xs">
              <code>{shown}</code>
            </pre>
          )}
          {truncated ? (
            <p className="text-muted-foreground border-border/50 border-t px-3 py-1 text-2xs">
              Snippet truncated for display ({code.length} characters generated).
            </p>
          ) : null}
        </div>
      );
    },
    ChoiceCard: ({ props, bindings }) => {
      const receipt = useContext(SubmittedContext);
      const multiple = props.multiple === true;
      const [rawValue, setValue] = useChoiceValue(props.value, bindings?.value);
      const [note, setNote] = useChoiceValue(props.note, bindings?.note);
      const options = normalizeChoiceOptions(props.options);
      const selected = new Set<string>(
        Array.isArray(rawValue)
          ? rawValue.filter((entry): entry is string => typeof entry === "string")
          : typeof rawValue === "string"
            ? [rawValue]
            : [],
      );
      // Once the answer is in the conversation, the card is a receipt.
      const locked = receipt.submitted;
      const toggle = (option: string): void => {
        if (locked) return;
        if (multiple) {
          const next = new Set(selected);
          if (next.has(option)) next.delete(option);
          else next.add(option);
          setValue([...next]);
        } else {
          setValue(option);
        }
      };
      return (
        <div
          data-genui-choice-card
          className="border-border/50 bg-card-soft ring-card-outline m-1 flex min-w-0 flex-col gap-1 rounded-lg p-3 ring-1"
        >
          <p className="text-foreground m-0 text-sm font-medium">{props.title}</p>
          {props.description ? (
            <p className="text-muted-foreground m-0 text-xs">{props.description}</p>
          ) : null}
          <div role="group" aria-label={props.title} className="mt-2 flex flex-col gap-1.5">
            {options.length === 0 ? (
              <p className="text-muted-foreground m-0 text-xs">No options</p>
            ) : null}
            {options.map((option) => {
              const active = selected.has(option.value);
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  disabled={locked}
                  onClick={() => toggle(option.value)}
                  className={`min-w-0 rounded-md border px-3 py-2 text-left text-sm transition-colors ${
                    active
                      ? "border-primary/40 bg-primary/10 text-foreground"
                      : "border-border/60 text-foreground hover:bg-muted/50"
                  } disabled:cursor-default disabled:opacity-70`}
                >
                  <span className="font-medium">{option.label}</span>
                  {option.description ? (
                    <span className="text-muted-foreground block text-xs">
                      {option.description}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          {props.allowNote ? (
            <input
              aria-label="Note"
              placeholder="Add a note (optional)"
              className="border-border/60 mt-1 rounded-md border bg-transparent px-2 py-1 text-sm"
              value={typeof note === "string" ? note : ""}
              disabled={locked}
              onChange={(event) => setNote(event.target.value)}
            />
          ) : null}
          {/* No receipt here: the combined summary renders ONCE in the
              fence footer, not under every card of a multi-question form. */}
        </div>
      );
    },
    BarChart: ({ props }) => <ChartBlock kind="BarChart" props={props} />,
    LineChart: ({ props }) => <ChartBlock kind="LineChart" props={props} />,
    AreaChart: ({ props }) => <ChartBlock kind="AreaChart" props={props} />,
    PieChart: ({ props }) => <ChartBlock kind="PieChart" props={props} />,
    // Pre-rename chart names (Bar/Line/Area/Pie) are aliased to the new
    // names in parseSpec, so stored specs still render; they are not in
    // the catalog, so models never see or emit them.
  },
  actions: {
    // The real handler is bound to its chat host by the fence; this default
    // exists only because the catalog declares the action, and fails closed.
    submitResponse: async () => {
      throw new Error("submitResponse must be bound to a chat host");
    },
    copyToClipboard: async () => {
      throw new Error("copyToClipboard must be bound to a chat host");
    },
    openUrl: async () => {
      throw new Error("openUrl must be bound to a chat host");
    },
    showToast: async () => {
      throw new Error("showToast must be bound to a chat host");
    },
    downloadFile: async () => {
      throw new Error("downloadFile must be bound to a chat host");
    },
  },
});
