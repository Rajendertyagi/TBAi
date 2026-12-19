"use client";

import "streamdown/styles.css";

import {
  defaultComponents as streamdownDefaultComponents,
  defaultRemarkPlugins,
  Streamdown,
  type ExtraProps,
  type PluginConfig,
  type StreamdownProps,
} from "streamdown";
import { useAuiState, useMessagePartText } from "@assistant-ui/react";
import {
  type ComponentPropsWithoutRef,
  type FC,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  memo,
  useDeferredValue,
  useMemo,
} from "react";
import { toast } from "sonner";

import { StreamdownCode } from "@/components/assistant-ui/elements/streamdownCode";
import { mathRewritePlugin } from "@/components/assistant-ui/elements/streamdownMathRewrite";
import { STREAMDOWN_RENDERERS } from "@/components/assistant-ui/elements/streamdownRenderers";
import {
  SHIKI_THEME,
  useStreamdownPlugins,
} from "@/components/assistant-ui/elements/streamdownPlugins";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { buildRehypePlugins, MARKDOWN_IMAGE_HOSTS } from "@/config/markdown";
import { useOriginatingConversationId } from "@/features/chat/context/originatingConversation";
import {
  ArtifactIdentityProvider,
  createFenceCounter,
} from "@/features/right-panel/state/artifactIdentity";
import { isWorkbenchLinkUrl, openChatLink } from "@/features/right-panel/state/openChatLink";
import { maybeShowLinkRoutingNotice } from "@/features/right-panel/state/linkRoutingNotice";
import { normalizeBrowserUrl } from "@/features/right-panel/state/scopeRef";
import { rightPanelConfig } from "@/features/right-panel/config";
import { copyTextFromMenu } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

const copy = rightPanelConfig.copy;

/**
 * The prefix `rehype-sanitize` puts on every id it keeps.
 *
 * Streamdown's sanitize schema is the native one, so a markdown-authored
 * `id="note"` reaches the DOM as `user-content-note`.
 */
const CLOBBER_PREFIX = "user-content-";

/**
 * The element an in-page `#id` link points at, or null.
 *
 * The DOCUMENTED rule is "the prefixed id wins over an exact match": an exact
 * match is usually a different model id that sanitize prefixed (footnotes are
 * the common case). `undoubleClobberPrefix` may already have rewritten the href
 * to the prefixed form, so a prefixed href looks for its exact id first and the
 * bare one second; a bare href does the reverse.
 *
 * Exported for tests: the real pipeline prefixes every id it keeps, so the
 * tie between a prefixed and an exact target cannot be produced through it.
 */
export function resolveFragmentTarget(container: ParentNode, id: string): Element | null {
  const prefixed = id.startsWith(CLOBBER_PREFIX) ? id : `${CLOBBER_PREFIX}${id}`;
  const exact = id.startsWith(CLOBBER_PREFIX) ? id.slice(CLOBBER_PREFIX.length) : id;
  const ids = [...container.querySelectorAll("[id]")];
  return (
    ids.find((element) => element.id === prefixed) ??
    ids.find((element) => element.id === exact) ??
    null
  );
}

/**
 * Focuses and scrolls to the target of an in-page `#id` link.
 *
 * Streamdown renders each block on its own, and sanitize prefixes the ids they
 * point at, so an anchor and its target are often in different trees and cannot
 * be matched while rendering. Matching at click time is what makes footnotes
 * work. The URL is deliberately left alone, so a host's hash router is not
 * affected. Returns whether the click was handled.
 */
function followFragment(event: MouseEvent<HTMLAnchorElement>, anchor: HTMLAnchorElement): boolean {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return false;
  }
  const href = anchor.getAttribute("href") ?? "";
  if (!href.startsWith("#")) return false;
  let id = href.slice(1);
  try {
    id = decodeURIComponent(id);
  } catch {
    return false;
  }
  if (!id) return false;
  const container = anchor.closest(".aui-md");
  if (!container) return false;
  const target = resolveFragmentTarget(container, id);
  if (!target) return false;
  event.preventDefault();
  if (target instanceof HTMLElement || target instanceof SVGElement) {
    if (target.tabIndex < 0 && !target.hasAttribute("tabindex")) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
  target.scrollIntoView?.();
  return true;
}

/**
 * One chat link click, with the notice on the first built-in open.
 *
 * External opens (Ctrl/Cmd+Click, middle-click, a non-http scheme) never show
 * it: the notice explains the built-in routing, so it belongs to that path.
 */
function routeChatLink(url: string, conversationId: string | null, external: boolean): void {
  openChatLink(url, { conversationId, external });
  if (!external && conversationId !== null && isWorkbenchLinkUrl(url)) {
    maybeShowLinkRoutingNotice();
  }
}

/**
 * Right-click menu for a chat http(s) link:
 * Open in Built-in Browser / Open in External Browser / Copy URL.
 *
 * Non-http(s) links (mailto, fragments...) keep their plain anchor: the menu's
 * first two actions would be meaningless for them. The child is the anchor
 * itself, so Radix attaches `onContextMenu` to it without an extra element.
 */
const ChatLinkMenu: FC<{
  url: string;
  conversationId: string | null;
  children: ReactElement;
}> = ({ url, conversationId, children }) => {
  if (!isWorkbenchLinkUrl(url)) return children;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-48">
        <ContextMenuItem
          data-testid="chat-link-menu-builtin"
          onSelect={() => routeChatLink(url, conversationId, false)}
        >
          {copy.linkMenuBuiltIn}
        </ContextMenuItem>
        <ContextMenuItem
          data-testid="chat-link-menu-external"
          onSelect={() => routeChatLink(url, conversationId, true)}
        >
          {copy.linkMenuExternal}
        </ContextMenuItem>
        <ContextMenuItem
          data-testid="chat-link-menu-copy"
          onSelect={() => {
            void copyTextFromMenu(url).then((ok) => {
              if (ok) toast.success(copy.linkCopied);
              else toast.error(copy.linkCopyFailed);
            });
          }}
        >
          {copy.linkMenuCopy}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
};
/**
 * D6 link routing (module scope - a fresh `a` identity per render would
 * defeat block memoization). Renders no `target`/`rel`. In-page `#` links go
 * through {@link followFragment}; http(s) links are prevented and routed to the
 * ORIGINATING chat's workbench Browser tab (Ctrl/Cmd+Click or middle-click goes
 * to the OS browser instead); mailto stays external; every other scheme and
 * relative URL is prevented with no navigation. An http(s) anchor also opens
 * the right-click menu (built-in / external / copy URL).
 *
 * Exported for tests: the sanitizer blocks an uppercase-scheme href before the
 * renderer ever sees it, so the case-insensitive scheme check is proven on the
 * component directly.
 */
export const MarkdownLink: FC<ComponentPropsWithoutRef<"a"> & ExtraProps> = ({
  className,
  href,
  onClick,
  onAuxClick,
  target: _target,
  rel: _rel,
  node: _node,
  ...props
}) => {
  const conversationId = useOriginatingConversationId();

  const handle = (event: MouseEvent<HTMLAnchorElement>): boolean => {
    if (followFragment(event, event.currentTarget)) return true;
    const url = href ?? "";
    if (url.startsWith("#")) return false;
    event.preventDefault();
    // Scheme checks are case-insensitive: a markdown-authored `HTTPS://` is
    // still a web URL, and the workbench normalizes it before opening.
    const lowerUrl = url.toLowerCase();
    if (
      lowerUrl.startsWith("http://") ||
      lowerUrl.startsWith("https://") ||
      lowerUrl.startsWith("mailto:")
    ) {
      routeChatLink(url, conversationId, event.ctrlKey || event.metaKey || event.button === 1);
    }
    return true;
  };

  return (
    <ChatLinkMenu url={href ?? ""} conversationId={conversationId}>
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
    </ChatLinkMenu>
  );
};

/**
 * Image defaults only: Streamdown's own img handles alt/sizing, so the loading
 * hints are layered on it rather than re-implemented.
 */
const MarkdownImage: FC<ComponentPropsWithoutRef<"img"> & ExtraProps> = (props) => {
  const { loading, decoding, node: _node, ...rest } = props;
  const Img = streamdownDefaultComponents.img ?? "img";
  return <Img {...rest} loading={loading ?? "lazy"} decoding={decoding ?? "async"} />;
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

/**
 * The rehype chain: native defaults explicitly kept, D6 posture narrowed.
 * The policy lives in `config/markdown.ts` (pure and unit-tested there); this
 * constant is just the app's binding of it.
 *
 * The origin read is guarded: this module is imported by DOM-less unit tests,
 * and with the default empty allowlist no origin is needed at all.
 */
const REHYPE_PLUGINS = buildRehypePlugins(
  MARKDOWN_IMAGE_HOSTS,
  typeof window === "undefined" ? null : window.location.origin,
);

/** Module constant: `remend` is value-compared, but one literal is clearer. */
const REMEND_OPTIONS = { linkMode: "text-only" } as const;

/**
 * The native link-confirmation modal is off by design: `MarkdownLink` owns
 * routing (including in-page fragments), so a second confirmation surface
 * would ask the reader to approve a link the app already decided.
 */
const LINK_SAFETY = { enabled: false } as const;

/**
 * The documented inline-code slot (`streamdown.ai/docs/components`).
 *
 * Composes the native code part rather than re-styling by hand: for inline
 * props it returns Streamdown's own `<code data-streamdown="inline-code">`
 * markup, which keeps upstream classes and attributes in sync.
 */
const DefaultCodePart = streamdownDefaultComponents.code;

/** A whole inline code span that is exactly one browsable URL, or null. */
function inlineCodeUrl(children: ReactNode): string | null {
  // A span containing whitespace is a command or prose fragment, never a URL.
  if (typeof children !== "string" || /\s/.test(children)) return null;
  // The scheme policy is the Browser's own (http(s), case-insensitive), so an
  // uppercase `HTTPS://` works and a malformed `http://bad:port:extra` stays
  // plain code.
  return normalizeBrowserUrl(children);
}

/**
 * The documented inline-code slot. Ordinary inline code stays plain code; a
 * span whose ENTIRE text is one http(s) URL becomes a link routed exactly like
 * a markdown link (originating chat's workbench, Ctrl/Cmd+Click external). A
 * fragment of a command or prose is never linkified.
 */
const InlineCode: FC<ComponentPropsWithoutRef<"code"> & ExtraProps> = ({
  className,
  children,
  ...props
}) => {
  const conversationId = useOriginatingConversationId();
  const url = inlineCodeUrl(children);

  const open = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    if (!url) return;
    routeChatLink(url, conversationId, event.ctrlKey || event.metaKey || event.button === 1);
  };

  return (
    // `aui-md-inline-code` is merged on top of the native inline className; the
    // native component still adds its own styling classes.
    <DefaultCodePart {...props} className={cn("aui-md-inline-code", className)}>
      {url ? (
        <ChatLinkMenu url={url} conversationId={conversationId}>
          <a
            href={url}
            data-inline-url="true"
            className="text-link underline underline-offset-2 hover:text-link-hover"
            onClick={(event) => {
              // Middle-click arrives as auxclick; ignore it here to avoid a
              // double open if a browser also fires click for button 1.
              if (event.button !== 1) open(event);
            }}
            onAuxClick={(event) => {
              if (event.button === 1) open(event);
            }}
          >
            {children}
          </a>
        </ChatLinkMenu>
      ) : (
        children
      )}
    </DefaultCodePart>
  );
};

/**
 * The markdown component map. Module scope: entries are components, and a
 * fresh identity per render defeats Streamdown's block memoization.
 */
const COMPONENTS = {
  a: MarkdownLink,
  code: StreamdownCode,
  img: MarkdownImage,
  inlineCode: InlineCode,
};

/** Module constant: the prop type is a mutable pair, the loader owns it readonly. */
const SHIKI_THEME_PAIR: NonNullable<StreamdownProps["shikiTheme"]> = [
  SHIKI_THEME[0],
  SHIKI_THEME[1],
];

const MarkdownTextImpl: FC = () => {
  const part = useMessagePartText();
  const status = part.status?.type ?? "complete";
  const running = status === "running";
  // Artifact identity: the message id and this text part's index in it (the
  // same index `s.message.parts.indexOf(s.part)` reports; -1 cannot happen for
  // a mounted text part, but is folded to 0 rather than publishing a negative).
  const messageId = useAuiState((s) => s.message.id);
  const partIndex = useAuiState((s) => {
    const index = s.message.parts.indexOf(s.part);
    return index < 0 ? 0 : index;
  });
  // One fence ledger for THIS render pass - never module state, so a re-render
  // renumbers every fence deterministically (see artifactIdentity.tsx).
  const fenceCounter = createFenceCounter();
  // The wrapper used to supply `defer`; in the direct path it is ours.
  const deferredText = useDeferredValue(part.text);
  const plugins = useStreamdownPlugins(part.text);
  // A new object only when the loader's own identity changes: `plugins` is
  // reference-compared, so spreading it per render would re-render every block.
  const streamdownPlugins = useMemo<PluginConfig>(
    () => ({ ...plugins, renderers: STREAMDOWN_RENDERERS }),
    [plugins],
  );
  const remarkPlugins = useMemo(() => remarkPluginsForMath(Boolean(plugins.math)), [plugins.math]);

  // `mode` never leaves "streaming": flipping it on completion remounts every
  // block (code flash, Mermaid re-render). Liveness is expressed by
  // `isAnimating` + `parseIncompleteMarkdown` instead.
  //
  // Deliberate difference from the removed wrapper: it disabled repair only on
  // `complete`, so a terminal `incomplete` part (cancelled/length/error) was
  // still repaired. Repair exists to make text that is STILL ARRIVING render;
  // once the part is terminal the text is final, and repairing an incomplete
  // reply (closing an unterminated fence, say) would present content the
  // server never sent. Only `running` repairs.
  return (
    <ArtifactIdentityProvider identity={{ messageId, partIndex }} counter={fenceCounter}>
      <Streamdown
        mode="streaming"
        isAnimating={running}
        parseIncompleteMarkdown={running}
        animated
        caret="block"
        dir="auto"
        className="aui-md"
        data-status={status}
        plugins={streamdownPlugins}
        remarkPlugins={remarkPlugins}
        rehypePlugins={REHYPE_PLUGINS}
        components={COMPONENTS}
        remend={REMEND_OPTIONS}
        linkSafety={LINK_SAFETY}
        shikiTheme={SHIKI_THEME_PAIR}
      >
        {deferredText}
      </Streamdown>
    </ArtifactIdentityProvider>
  );
};

export const MarkdownText = memo(MarkdownTextImpl);
