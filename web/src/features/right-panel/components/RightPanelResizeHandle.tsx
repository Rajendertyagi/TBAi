import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import {
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  RIGHT_PANEL_RESIZE_STEP,
} from "../../../lib/window-chrome";
import { useDesktopLayout } from "../../desktop/state/desktopLayout";
import { rightPanelConfig } from "../config";

/**
 * Left-edge resize handle for the workbench, using the same pointer-capture
 * pattern as the Sidebar's handle. The panel is on the right, so dragging the
 * edge LEFT widens it. Arrow keys move the same edge for keyboard users; the
 * store clamps every value to the shared token bounds.
 */
export function RightPanelResizeHandle() {
  const width = useDesktopLayout((s) => s.rightPanelWidth);
  const setRightPanelWidth = useDesktopLayout((s) => s.setRightPanelWidth);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = useDesktopLayout.getState().rightPanelWidth;
    const onMove = (moveEvent: PointerEvent) => {
      setRightPanelWidth(startWidth + (startX - moveEvent.clientX));
    };
    const onUp = (upEvent: PointerEvent) => {
      try {
        handle.releasePointerCapture(upEvent.pointerId);
      } catch {
        // pointer may have already been released
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowLeft" ? RIGHT_PANEL_RESIZE_STEP : -RIGHT_PANEL_RESIZE_STEP;
    setRightPanelWidth(useDesktopLayout.getState().rightPanelWidth + delta);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={rightPanelConfig.copy.resize}
      aria-valuenow={width}
      aria-valuemin={RIGHT_PANEL_MIN_WIDTH}
      aria-valuemax={RIGHT_PANEL_MAX_WIDTH}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      className="absolute left-0 top-0 z-20 h-full w-1 cursor-col-resize select-none hover:bg-primary/30 focus-visible:bg-primary/40 focus-visible:outline-none"
    />
  );
}
