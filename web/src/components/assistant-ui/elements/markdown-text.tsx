"use client";

import "streamdown/styles.css";

import {
  StreamdownTextPrimitive,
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

import { StreamdownCode } from "@/components/assistant-ui/elements/streamdownCode";
import { mathRewritePlugin } from "@/components/assistant-ui/elements/streamdownMathRewrite";
import {
  SHIKI_THEME,
  useEngineWarmup,
  useStreamdownPlugins,
} from "@/components/assistant-ui/elements/streamdownEngines";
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
 * component, `passNode: true`) before props reach a DOM element.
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
    />
  );
};

export const MarkdownText = memo(MarkdownTextImpl);

/**
 * The one code entry: native Streamdown for ordinary blocks, with diff and
 * Mermaid routing and the pre-tokenization fence budget layered in.
 */
// Upstream `StreamdownTextComponents` intersects an index signature
// (`ComponentType<Record<string, unknown> & ExtraProps>`) with several typed
// slots; under strictFunctionTypes no correctly-typed component satisfies
// both halves. The runtime adapter resolves slots by key (Phase 0 verified),
// so the single assertion below is the honest boundary - everything inside
// the object stays fully typed.
const defaultComponents = {
  a: MarkdownLink,
  code: StreamdownCode,
  img: (props) => {
    const { loading, decoding, ...rest } = stripNode(props);
    // Compose Streamdown's built-in img (alt handling, sizing) instead of
    // re-implementing it; only the loading defaults are ours. `rest`
    // carries className/alt/src through untouched.
    const Img = streamdownDefaultComponents.img ?? "img";
    return <Img {...rest} loading={loading ?? "lazy"} decoding={decoding ?? "async"} />;
  },
} as StreamdownTextComponents;
