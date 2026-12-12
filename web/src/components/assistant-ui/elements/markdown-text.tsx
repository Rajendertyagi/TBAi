"use client";

import "streamdown/styles.css";

import {
  StreamdownTextPrimitive,
  useIsStreamdownCodeBlock,
  type CodeHeaderProps,
  type ComponentsByLanguage,
  type StreamdownTextComponents,
} from "@assistant-ui/react-streamdown";
import {
  defaultComponents as streamdownDefaultComponents,
  defaultRemarkPlugins,
  type ExtraProps,
} from "streamdown";
import { useMessagePartText, type TextMessagePartProps } from "@assistant-ui/react";
import {
  type ComponentPropsWithoutRef,
  type FC,
  type MouseEvent,
  memo,
  useMemo,
  useRef,
} from "react";
import { toast } from "sonner";
import { CheckIcon, CopyIcon } from "lucide-react";

import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import { StreamdownSyntaxHighlighter } from "@/components/assistant-ui/elements/streamdownSyntaxHighlighter";
import { StreamdownMermaidRenderer } from "@/components/assistant-ui/elements/streamdownMermaid";
import { DiffSyntaxHighlighter } from "@/components/assistant-ui/elements/streamdownDiff";
import { mathRewritePlugin } from "@/components/assistant-ui/elements/streamdownMathRewrite";
import {
  SHIKI_THEME,
  useEngineWarmup,
  useStreamdownPlugins,
} from "@/components/assistant-ui/elements/streamdownEngines";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { logger } from "@/lib/logger";
import { openExternalUrl } from "@/lib/platform";
import { cn } from "@/lib/utils";

type MarkdownTextProps = Partial<TextMessagePartProps> & {
  components?: StreamdownTextComponents;
};

const useShallowStable = <T extends Record<string, unknown> | undefined>(value: T): T => {
  const ref = useRef(value);
  if (value !== ref.current) {
    const prev = ref.current;
    const stable =
      value !== undefined &&
      prev !== undefined &&
      Object.keys(prev).length === Object.keys(value).length &&
      Object.keys(value).every((key) => prev[key] === value[key]);
    if (!stable) ref.current = value;
  }
  return ref.current;
};

/**
 * Strips the adapter/core-supplied `node` prop (core passes `node` to every
 * component, `passNode: true`) before props reach a DOM element. Every
 * override below routes through this helper.
 */
function stripNode<P extends { node?: unknown }>(props: P): Omit<P, "node"> {
  const { node: _node, ...rest } = props;
  return rest;
}

/**
 * D6 link routing (module scope — a fresh `a` identity per render would
 * defeat block memoization). Renders no `target`/`rel`. `#` hrefs are left
 * alone (no `preventDefault`); https/mailto are prevented and opened
 * synchronously (Tauri `openUrl` via the platform helper, browser
 * `window.open` fallback); every other scheme and relative URLs are
 * prevented with no navigation. Middle-click (`auxclick`, button 1) gets
 * the same treatment. `openUrl` rejection / blocked popup is caught and
 * surfaced (toast + logger), never unhandled.
 */
const MarkdownLink: FC<ComponentPropsWithoutRef<"a"> & ExtraProps> = ({
  className,
  href,
  onClick,
  onAuxClick,
  target: _target,
  rel: _rel,
  node: _node,
  ...props
}) => {
  const handle = (event: MouseEvent<HTMLAnchorElement>): boolean => {
    const url = href ?? "";
    if (url.startsWith("#")) return false;
    event.preventDefault();
    if (url.startsWith("https://") || url.startsWith("mailto:")) {
      openExternalUrl(url).catch((cause: unknown) => {
        logger.error("chat", "link_open_failed", {
          url,
          error: cause instanceof Error ? cause.message : String(cause),
        });
        toast.error("Could not open link.");
      });
    }
    return true;
  };

  return (
    <a
      href={href}
      className={cn(
        // `text-link`, not `text-primary`: --primary is a fill colour meant to
        // sit behind --primary-foreground, and as link text it measured 2.61:1
        // against the page across almost every palette.
        "aui-md-a text-link hover:text-link-hover underline underline-offset-2",
        className,
      )}
      onClick={(event) => {
        // Middle-click arrives as auxclick; ignore it here to avoid a
        // double open if a browser also fires click for button 1.
        if (event.button !== 1 && !handle(event)) onClick?.(event);
      }}
      onAuxClick={(event) => {
        if (event.button === 1 && !handle(event)) onAuxClick?.(event);
      }}
      {...props}
    />
  );
};

/**
 * Language-specific renderers (module scope, stable identity). Mermaid goes
 * through the custom renderer (the adapter bypasses core mermaid); diff
 * fences go through the existing CodeDiff stack (Phase 2 ownership move).
 */
const componentsByLanguage: ComponentsByLanguage = {
  mermaid: { SyntaxHighlighter: StreamdownMermaidRenderer },
  diff: { SyntaxHighlighter: DiffSyntaxHighlighter },
};

/**
 * Remark plugin composition (exported for tests): Streamdown defaults
 * always; the math rewrite joins only once the math engine is ready, so
 * delimiters stay literal text until KaTeX can actually render them.
 */
export function remarkPluginsForMath(mathReady: boolean) {
  return mathReady
    ? [...Object.values(defaultRemarkPlugins), mathRewritePlugin]
    : [...Object.values(defaultRemarkPlugins)];
}

const MarkdownTextImpl: FC<MarkdownTextProps> = ({ components }) => {
  const stableComponents = useShallowStable(components);
  // The loader triggers off the raw revealed text (append-only premise);
  // the primitive reads the same text internally for rendering.
  const text = useMessagePartText().text;
  const plugins = useStreamdownPlugins(text);
  useEngineWarmup();

  const markdownComponents = useMemo<StreamdownTextComponents>(() => {
    if (!stableComponents) return defaultComponents;
    return { ...defaultComponents, ...stableComponents };
  }, [stableComponents]);

  const remarkPlugins = useMemo(() => remarkPluginsForMath(Boolean(plugins.math)), [plugins.math]);

  // D5: native `animated` + block caret replace the `smooth` typewriter and
  // the dot.css pulse. `defer` keeps urgent streaming work off the hot path.
  return (
    <StreamdownTextPrimitive
      containerClassName="aui-md"
      defer
      animated
      caret="block"
      remend={{ linkMode: "text-only" }}
      security={{
        allowedProtocols: ["https", "mailto"],
        allowDataImages: false,
        allowedLinkPrefixes: ["*"],
        allowedImagePrefixes: ["*"],
      }}
      dir="auto"
      remarkPlugins={remarkPlugins}
      plugins={plugins}
      shikiTheme={[...SHIKI_THEME]}
      components={markdownComponents}
      componentsByLanguage={componentsByLanguage}
    />
  );
};

export const MarkdownText = memo(MarkdownTextImpl);

const CodeHeader: FC<CodeHeaderProps> = ({ language, code }) => {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const onCopy = () => {
    if (!code || isCopied) return;
    copyToClipboard(code);
  };

  // Mermaid blocks own their whole header surface (label, zoom, download,
  // copy source, expand) in `streamdownMermaid.tsx`. Rendering the generic
  // strip above them would duplicate the controls and split one diagram's
  // chrome across two places.
  if (language === "mermaid") return null;

  return (
    <div className="aui-code-header-root border-border/50 bg-muted/50 mt-3 flex items-center justify-between rounded-t-xl border border-b-0 px-3.5 py-1.5 text-xs">
      <span className="aui-code-header-language text-muted-foreground font-medium lowercase">
        {language}
      </span>
      <TooltipIconButton tooltip="Copy" onClick={onCopy}>
        {!isCopied && <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />}
        {isCopied && <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />}
      </TooltipIconButton>
    </div>
  );
};

// Upstream `StreamdownTextComponents` intersects an index signature
// (`ComponentType<Record<string, unknown> & ExtraProps>`) with the typed
// `SyntaxHighlighter` slot; under strictFunctionTypes no correctly-typed
// highlighter satisfies both halves. The runtime adapter resolves slots by
// key (Phase 0 verified), so the single assertion below is the honest
// boundary — everything inside the object stays fully typed.
const defaultComponents = {
  /**
   * The universal code-block highlighter (bounded before tokenizing; see
   * `streamdownSyntaxHighlighter.tsx`). `componentsByLanguage` has no
   * catch-all, so this fallback slot is what makes the bound universal.
   * Mermaid still wins via `componentsByLanguage`.
   */
  SyntaxHighlighter: StreamdownSyntaxHighlighter,
  CodeHeader,
  a: MarkdownLink,
  h1: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <h1
        className={cn(
          "aui-md-h1 mt-5 mb-2 scroll-m-20 text-xl font-semibold first:mt-0 last:mb-0",
          className,
        )}
        {...rest}
      />
    );
  },
  h2: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <h2
        className={cn(
          "aui-md-h2 mt-5 mb-2 scroll-m-20 text-lg font-semibold first:mt-0 last:mb-0",
          className,
        )}
        {...rest}
      />
    );
  },
  h3: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <h3
        className={cn(
          "aui-md-h3 mt-4 mb-1.5 scroll-m-20 text-base font-semibold first:mt-0 last:mb-0",
          className,
        )}
        {...rest}
      />
    );
  },
  h4: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <h4
        className={cn(
          "aui-md-h4 mt-3.5 mb-1 scroll-m-20 text-base font-medium first:mt-0 last:mb-0",
          className,
        )}
        {...rest}
      />
    );
  },
  h5: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <h5
        className={cn("aui-md-h5 mt-3 mb-1 text-sm font-semibold first:mt-0 last:mb-0", className)}
        {...rest}
      />
    );
  },
  h6: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <h6
        className={cn("aui-md-h6 mt-3 mb-1 text-sm font-medium first:mt-0 last:mb-0", className)}
        {...rest}
      />
    );
  },
  p: (props) => {
    const { className, ...rest } = stripNode(props);
    return <p className={cn("aui-md-p my-3 first:mt-0 last:mb-0", className)} {...rest} />;
  },
  blockquote: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <blockquote
        className={cn(
          "aui-md-blockquote border-muted-foreground/30 text-muted-foreground my-3 border-s-2 ps-4",
          className,
        )}
        {...rest}
      />
    );
  },
  ul: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <ul
        className={cn(
          "aui-md-ul marker:text-muted-foreground my-3 ms-5 list-disc [&>li]:mt-1",
          className,
        )}
        {...rest}
      />
    );
  },
  ol: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <ol
        className={cn(
          "aui-md-ol marker:text-muted-foreground my-3 ms-5 list-decimal [&>li]:mt-1",
          className,
        )}
        {...rest}
      />
    );
  },
  hr: (props) => {
    const { className, ...rest } = stripNode(props);
    return <hr className={cn("aui-md-hr border-muted-foreground/20 my-3", className)} {...rest} />;
  },
  table: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <div className="aui-md-table-wrapper my-3 overflow-x-auto">
        <table
          className={cn("aui-md-table w-full border-separate border-spacing-0", className)}
          {...rest}
        />
      </div>
    );
  },
  th: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <th
        className={cn(
          "aui-md-th bg-muted px-3 py-1.5 text-start font-medium first:rounded-ss-lg last:rounded-se-lg [[align=center]]:text-center [[align=right]]:text-right",
          className,
        )}
        {...rest}
      />
    );
  },
  td: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <td
        className={cn(
          "aui-md-td border-muted-foreground/20 border-s border-b px-3 py-1.5 text-start last:border-e [[align=center]]:text-center [[align=right]]:text-right",
          className,
        )}
        {...rest}
      />
    );
  },
  tr: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <tr
        className={cn(
          "aui-md-tr m-0 border-b p-0 first:border-t [&:last-child>td:first-child]:rounded-es-lg [&:last-child>td:last-child]:rounded-ee-lg",
          className,
        )}
        {...rest}
      />
    );
  },
  li: (props) => {
    const { className, ...rest } = stripNode(props);
    return <li className={cn("aui-md-li", className)} {...rest} />;
  },
  strong: (props) => {
    const { className, ...rest } = stripNode(props);
    return <strong className={cn("aui-md-strong font-semibold", className)} {...rest} />;
  },
  sup: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <sup className={cn("aui-md-sup [&>a]:text-xs [&>a]:no-underline", className)} {...rest} />
    );
  },
  pre: (props) => {
    const { className, ...rest } = stripNode(props);
    return (
      <pre
        className={cn(
          "aui-md-pre border-border/50 bg-muted/30 overflow-x-auto rounded-t-none rounded-b-xl border border-t-0 p-3.5 leading-relaxed",
          className,
        )}
        {...rest}
      />
    );
  },
  code: function Code(props) {
    const isCodeBlock = useIsStreamdownCodeBlock();
    const { className, ...rest } = stripNode(props);
    return (
      <code
        className={cn(
          !isCodeBlock && "aui-md-inline-code bg-muted rounded-md px-1.5 py-0.5 font-mono",
          className,
        )}
        {...rest}
      />
    );
  },
  img: (props) => {
    const { loading, decoding, ...rest } = stripNode(props);
    // Compose Streamdown's built-in img (alt handling, sizing) instead of
    // re-implementing it; only the loading defaults are ours. `rest`
    // carries className/alt/src through untouched.
    const Img = streamdownDefaultComponents.img ?? "img";
    return <Img {...rest} loading={loading ?? "lazy"} decoding={decoding ?? "async"} />;
  },
} as StreamdownTextComponents;
