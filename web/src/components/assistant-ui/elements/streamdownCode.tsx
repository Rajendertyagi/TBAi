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
import {
  defaultComponents as streamdownDefaultComponents,
  useIsCodeFenceIncomplete,
  type ExtraProps,
} from "streamdown";
import { boundCodeFence } from "@/components/assistant-ui/elements/codeFenceBudget";
import { hasStreamdownRenderer } from "@/components/assistant-ui/elements/streamdownRenderers";
import { toolsConfig } from "@/config/tools";
import { ArtifactFenceActions } from "@/features/right-panel/artifact/ArtifactFenceActions";
import {
  ArtifactFenceProvider,
  artifactIdentityAttrs,
  useClaimArtifactFence,
} from "@/features/right-panel/state/artifactIdentity";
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

/**
 * The artifact identity of one fence as DOM attributes (see
 * `artifactIdentityAttrs`): together they are the observable form of the ref
 * (the conversation comes from the surrounding chat context).
 */
export const StreamdownCode: FC<ComponentPropsWithoutRef<"code"> & ExtraProps> = (props) => {
  // Claimed ONCE per fence: this is the fence owner, and renderers nested below
  // read the claim instead of claiming a second ordinal for the same fence.
  const identity = useClaimArtifactFence();
  // Streamdown's own streaming signal for this block: an unclosed fence means
  // the artifact source is incomplete, so its actions are shown disabled.
  const incomplete = useIsCodeFenceIncomplete();
  const language = languageOf(props.className);
  const actions = (
    <ArtifactFenceActions
      identity={identity}
      language={language}
      streaming={incomplete}
      className="px-3.5 pb-1.5"
    />
  );

  // A native renderer applies its OWN budget, so delegate the whole fence
  // unchanged - bounding here would cut the payload a second time.
  //
  // The renderer owns the fence's DOM, so the fence identity is applied on
  // THIS wrapper: a renderer that exposes identity itself (mermaid) repeats
  // the same values on its own root, while one that does not (diff, spec)
  // still carries them. The outermost occurrence is the dispatcher's
  // guarantee for every renderer-owned language.
  if (hasStreamdownRenderer(language)) {
    return (
      <ArtifactFenceProvider identity={identity}>
        <div {...artifactIdentityAttrs(identity)}>
          <DefaultCode {...props} />
        </div>
      </ArtifactFenceProvider>
    );
  }

  const text = fenceText(props.children);
  const bounded = boundCodeFence(text);
  if (!bounded.truncated) {
    return (
      <ArtifactFenceProvider identity={identity}>
        <DefaultCode {...props} {...artifactIdentityAttrs(identity)} />
        {actions}
      </ArtifactFenceProvider>
    );
  }

  return (
    <ArtifactFenceProvider identity={identity}>
      <div className="aui-code-block">
        <DefaultCode {...props} {...artifactIdentityAttrs(identity)}>
          {bounded.code}
        </DefaultCode>
        <div className="aui-code-truncated border-border/50 text-muted-foreground flex items-start justify-between gap-2 border-x border-b px-3.5 py-1.5 text-2xs">
          <p role="status">{toolsConfig.copy.status.codeFenceTruncated(bounded.omitted)}</p>
          <CopyFullCode code={text} />
        </div>
      </div>
      {actions}
    </ArtifactFenceProvider>
  );
};

StreamdownCode.displayName = "StreamdownCode";
