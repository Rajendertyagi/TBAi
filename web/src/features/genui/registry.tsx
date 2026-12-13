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

import { type ComponentRenderProps, defineRegistry } from "@json-render/react";
import { shadcnComponents } from "@json-render/shadcn";
import { genUiCatalog } from "@shared/genui/catalog";
import { logger } from "@/lib/logger";
import { openExternalUrl } from "@/lib/platform";
import { isAllowedGenUiUrl } from "./urlPolicy";

/** Says a URL was refused, with the URL kept for the Raw view/debugging. */
function BlockedUrl({ url, kind }: { readonly url: string; readonly kind: string }) {
  return (
    <span
      data-genui-blocked-url={kind}
      title={url}
      className="text-muted-foreground inline-block text-xs"
    >
      Blocked {kind}: {url}
    </span>
  );
}

/** The URL a renderer element carries, whatever its prop is called. */
function urlProp(props: Record<string, unknown>, name: string): string {
  const value = props[name];
  return typeof value === "string" ? value : "";
}

const ShadcnImage = shadcnComponents.Image;
const GuardedImage: typeof ShadcnImage = (props) => {
  const src = urlProp(props.props as Record<string, unknown>, "src");
  if (src !== "" && !isAllowedGenUiUrl(src, "image")) return <BlockedUrl url={src} kind="image" />;
  return <ShadcnImage {...props} />;
};

const ShadcnAvatar = shadcnComponents.Avatar;
const GuardedAvatar: typeof ShadcnAvatar = (props) => {
  const src = urlProp(props.props as Record<string, unknown>, "src");
  if (src !== "" && !isAllowedGenUiUrl(src, "image")) return <BlockedUrl url={src} kind="image" />;
  return <ShadcnAvatar {...props} />;
};

const ShadcnLink = shadcnComponents.Link;
const GuardedLink: typeof ShadcnLink = (props) => {
  const href = urlProp(props.props as Record<string, unknown>, "href");
  if (href !== "" && !isAllowedGenUiUrl(href, "link")) return <BlockedUrl url={href} kind="link" />;
  return (
    <span
      className="contents"
      onClickCapture={(event) => {
        // The webview must never navigate itself (Tauri); route externally.
        event.preventDefault();
        if (href.startsWith("https://") || href.startsWith("mailto:")) {
          openExternalUrl(href).catch((cause: unknown) => {
            logger.error("chat", "genui_link_open_failed", {
              url: href,
              error: cause instanceof Error ? cause.message : String(cause),
            });
          });
        }
      }}
    >
      <ShadcnLink {...props} />
    </span>
  );
};

/** Readable stand-in for a component type the registry does not know. */
export function GenUIFallback({ element, children }: ComponentRenderProps) {
  const props = element.props as Record<string, unknown>;
  const text = ["title", "label", "heading", "text", "value"]
    .map((name) => props[name])
    .find((value): value is string => typeof value === "string" && value.length > 0);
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
    Image: GuardedImage,
    Avatar: GuardedAvatar,
    Link: GuardedLink,
  },
});
