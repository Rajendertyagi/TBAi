"use client";

/**
 * The single `components.code` entry for chat markdown: the pre-tokenization
 * size guard for BLOCK code.
 *
 * Inline code never reaches this component: `markdown-text.tsx` passes the
 * documented `inlineCode` slot, and Streamdown routes inline spans there
 * (`streamdown.ai/docs/components`). This module therefore has no inline
 * branch - it does not probe the AST for a block marker.
 *
 * Streamdown's own code component owns the whole block pipeline: Shiki
 * highlighting with incremental tokenization, line numbers, max height,
 * auto-scroll, copy/download controls, raw languages and the custom
 * `plugins.renderers` entries. This dispatcher adds exactly one TBAi
 * requirement on top:
 *
 *  1. renderer-owned languages (`STREAMDOWN_RENDERERS`: diff, mermaid) are
 *     delegated UNCHANGED - their renderer applies its own budget;
 *  2. every other block is bounded by `boundCodeFence` BEFORE its children
 *     reach the native component, so Shiki never tokenizes an oversized
 *     fence. The full fence text is kept for the "Copy full" control.
 *
 * Keeping this as `components.code` and NOT passing `pre`/`CodeHeader`/
 * `SyntaxHighlighter`/`componentsByLanguage` keeps the assistant-ui code
 * adapter off (`shouldUseCodeAdapter`), which is what makes the native
 * pipeline run.
 */

import type { ComponentPropsWithoutRef, FC, ReactNode } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { defaultComponents as streamdownDefaultComponents, type ExtraProps } from "streamdown";
import { boundCodeFence } from "@/components/assistant-ui/elements/codeFenceBudget";
import { hasStreamdownRenderer } from "@/components/assistant-ui/elements/streamdownRenderers";
import { toolsConfig } from "@/config/tools";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";

const DefaultCode = streamdownDefaultComponents.code;

/** The fence's text, however the AST shaped its children. */
function fenceText(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (Array.isArray(children)) return children.map(fenceText).join("");
  if (children !== null && typeof children === "object" && "props" in children) {
    const props = (children as { props?: { children?: ReactNode } }).props;
    return fenceText(props?.children);
  }
  return "";
}

/** `language-ts` -> `ts` (same shape the adapter's parser accepted). */
function languageOf(className: string | undefined): string {
  return /language-([\w-]+)/.exec(className ?? "")?.[1] ?? "";
}

/** Copies the whole fence while the native header copies only the bounded one. */
const CopyFullCode: FC<{ code: string }> = ({ code }) => {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  return (
    <button
      type="button"
      className="text-muted-foreground hover:text-foreground inline-flex shrink-0 items-center gap-1"
      onClick={() => copyToClipboard(code)}
    >
      {isCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
      {toolsConfig.copy.status.codeFenceCopyFull}
    </button>
  );
};

export const StreamdownCode: FC<ComponentPropsWithoutRef<"code"> & ExtraProps> = (props) => {
  // A native renderer applies its OWN budget, so delegate the whole fence
  // unchanged - bounding here would cut the payload a second time.
  if (hasStreamdownRenderer(languageOf(props.className))) return <DefaultCode {...props} />;

  const text = fenceText(props.children);
  const bounded = boundCodeFence(text);
  if (!bounded.truncated) return <DefaultCode {...props} />;

  return (
    <div className="aui-code-block">
      <DefaultCode {...props}>{bounded.code}</DefaultCode>
      <div className="aui-code-truncated border-border/50 text-muted-foreground flex items-start justify-between gap-2 border-x border-b px-3.5 py-1.5 text-2xs">
        <p role="status">{toolsConfig.copy.status.codeFenceTruncated(bounded.omitted)}</p>
        <CopyFullCode code={text} />
      </div>
    </div>
  );
};

StreamdownCode.displayName = "StreamdownCode";
