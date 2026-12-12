"use client";

/**
 * Diff fence renderer (Phase 2; native renderer slot since the direct-substrate
 * phase).
 *
 * Registered in `plugins.renderers` for `diff` (`streamdownRenderers.ts`) and
 * invoked by Streamdown's own code component - the bounded code dispatcher
 * delegates renderer-owned languages unchanged so the full fence arrives
 * here. Reuses the existing `CodeDiff` stack. The legacy viewer's empty state
 * is preserved verbatim - a fence with no parseable diff still says so.
 *
 * The diff preview applies its own budget inside `patchToCodeDiffs`
 * (`diffPreviewMaxLines` / `diffPreviewMaxChars` + its own omitted-rows
 * marker), so this renderer deliberately does NOT go through the code-fence
 * budget - bounding twice would produce two markers and cut an already-cut
 * payload.
 */

import type { FC } from "react";
import type { CustomRendererProps } from "streamdown";
import { CodeDiff } from "@/components/assistant-ui/elements/code-diff";
import { patchToCodeDiffs } from "@/lib/patch-to-diffs";
import { toolsConfig } from "@/config/tools";

/** The `plugins.renderers` entry for `diff`. */
export const DiffRenderer: FC<CustomRendererProps> = ({ code }) => {
  const files = patchToCodeDiffs(code);
  if (files.length === 0) {
    return (
      <pre
        data-slot="code-diff-empty"
        className="border-foreground/10 bg-foreground/[0.025] dark:bg-foreground/[0.04] text-muted-foreground border px-3.5 py-3 font-mono text-xs"
      >
        {toolsConfig.copy.status.noDiffContent}
      </pre>
    );
  }
  // One official `CodeDiff` per file — a multi-file patch renders as a
  // stack, matching how the legacy viewer rendered one block per file.
  return (
    <div data-slot="code-diff-list" className="w-full space-y-2">
      {files.map((file) => (
        <CodeDiff
          key={file.filename}
          filename={file.filename}
          additions={file.additions}
          deletions={file.deletions}
          lines={file.lines}
          cycle={0}
        />
      ))}
    </div>
  );
};

DiffRenderer.displayName = "DiffRenderer";
