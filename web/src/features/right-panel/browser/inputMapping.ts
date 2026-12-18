/**
 * Mapping of DOM pointer/keyboard events onto Agent Browser's input wire
 * format.
 *
 * Coordinates are scaled STRICTLY by the latest painted frame's
 * `metadata.deviceWidth`/`deviceHeight` through the canvas's
 * `getBoundingClientRect()` - never the configured viewport, and never by the
 * frame's `pageScaleFactor`: the official streaming contract scales input by
 * the CSS-pixel device size alone. The rect is in CSS pixels and already
 * accounts for DPR, scrolling and panel resize; the metadata is the page's own
 * viewport, so the ratio between them is the only conversion needed. There is
 * no fallback: with no painted frame there is nothing to map against and the
 * event is dropped.
 *
 * Modifier bitmask (Agent Browser / CDP): 1 Alt, 2 Ctrl, 4 Meta, 8 Shift.
 */

/** The canvas's CSS-pixel box (`getBoundingClientRect()`). */
export interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The geometry a pointer is mapped against - a painted frame's metadata. */
export interface FrameViewport {
  deviceWidth: number;
  deviceHeight: number;
}

/**
 * Map a client-space point onto the page's CSS coordinate space.
 *
 * @returns Page coordinates, or null when the canvas is not laid out
 *   (zero width/height) or no frame geometry is known.
 */
export function mapPointerToPage(
  clientX: number,
  clientY: number,
  rect: ViewportRect,
  frame: FrameViewport | null,
): { x: number; y: number } | null {
  if (!frame) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;
  if (frame.deviceWidth <= 0 || frame.deviceHeight <= 0) return null;
  const scaleX = frame.deviceWidth / rect.width;
  const scaleY = frame.deviceHeight / rect.height;
  return {
    x: Math.round((clientX - rect.left) * scaleX),
    y: Math.round((clientY - rect.top) * scaleY),
  };
}

/** Modifier bit values of the wire format. */
export const INPUT_MODIFIERS = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;

/** The modifier fields every DOM mouse/keyboard event carries. */
export interface ModifierEventLike {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  getModifierState?: (key: string) => boolean;
}

/** CDP-style modifier bitmask: 1 Alt, 2 Ctrl, 4 Meta, 8 Shift. */
export function modifierBits(event: ModifierEventLike): number {
  let bits = 0;
  if (event.altKey) bits |= INPUT_MODIFIERS.alt;
  if (event.ctrlKey) bits |= INPUT_MODIFIERS.ctrl;
  if (event.metaKey) bits |= INPUT_MODIFIERS.meta;
  if (event.shiftKey) bits |= INPUT_MODIFIERS.shift;
  return bits;
}

/** Mouse event kinds the stream accepts. */
export type MouseInputEventType = "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel";

/** One outbound `input_mouse` message. */
export interface MouseInputMessage {
  type: "input_mouse";
  eventType: MouseInputEventType;
  x: number;
  y: number;
  button: string;
  buttons: number;
  clickCount: number;
  modifiers: number;
  deltaX?: number;
  deltaY?: number;
}

/** DOM button index -> wire button name. */
export function mouseButtonName(button: number): string {
  switch (button) {
    case 0:
      return "left";
    case 1:
      return "middle";
    case 2:
      return "right";
    default:
      return "none";
  }
}

/** Button held during a move, derived from the buttons bitmask. */
export function mouseButtonForMove(buttons: number): string {
  if (buttons & 1) return "left";
  if (buttons & 2) return "right";
  if (buttons & 4) return "middle";
  return "none";
}

/** The mouse fields shared by every pointer event. */
export interface MouseEventLike extends ModifierEventLike {
  button: number;
  buttons: number;
  /** DOM click count (`MouseEvent.detail`): 1 for a single click, 2 for the second of a double-click. */
  detail?: number;
}

/** Build one `input_mouse` message for a press/release/move at `point`. */
export function mouseInputMessage(
  eventType: Exclude<MouseInputEventType, "mouseWheel">,
  event: MouseEventLike,
  point: { x: number; y: number },
): MouseInputMessage {
  const isMove = eventType === "mouseMoved";
  return {
    type: "input_mouse",
    eventType,
    x: point.x,
    y: point.y,
    button: isMove ? mouseButtonForMove(event.buttons) : mouseButtonName(event.button),
    buttons: event.buttons,
    // The DOM's detail carries the click count (2 on the second press of a
    // double-click); clamp to at least 1 because a press is always a click.
    clickCount: eventType === "mousePressed" ? Math.max(1, event.detail ?? 1) : 0,
    modifiers: modifierBits(event),
  };
}

/** Build one `input_mouse` wheel message at `point`. */
export function wheelInputMessage(
  point: { x: number; y: number },
  deltaX: number,
  deltaY: number,
  modifiers: number,
): MouseInputMessage {
  return {
    type: "input_mouse",
    eventType: "mouseWheel",
    x: point.x,
    y: point.y,
    button: "none",
    buttons: 0,
    clickCount: 0,
    modifiers,
    deltaX,
    deltaY,
  };
}

/** Keyboard event kinds the stream accepts (`rawKeyDown` = a key with no text). */
export type KeyboardInputEventType = "keyDown" | "keyUp" | "rawKeyDown" | "char";

/** One outbound `input_keyboard` message. */
export interface KeyboardInputMessage {
  type: "input_keyboard";
  eventType: KeyboardInputEventType;
  key: string;
  code?: string;
  text?: string;
  modifiers: number;
}

/** A DOM keyboard event's fields (native `KeyboardEvent` is structurally this). */
export interface KeyboardEventLike extends ModifierEventLike {
  key: string;
  code?: string;
  type?: string;
  isComposing?: boolean;
}

/** Build one `input_keyboard` message. */
function keyboardInputMessage(
  eventType: KeyboardInputEventType,
  key: string,
  modifiers: number,
  extras: { code?: string; text?: string } = {},
): KeyboardInputMessage {
  return {
    type: "input_keyboard",
    eventType,
    key,
    modifiers,
    ...(extras.code ? { code: extras.code } : {}),
    ...(extras.text ? { text: extras.text } : {}),
  };
}

/**
 * Whether a key event's text must be suppressed: shortcuts (Ctrl/Cmd) and Alt
 * mnemonics do not type. AltGr reports Ctrl+Alt but DOES type, so it is exempt.
 */
function shouldSuppressKeyText(event: KeyboardEventLike): boolean {
  if (event.getModifierState?.("AltGraph")) return false;
  if (event.metaKey) return true;
  if (event.ctrlKey || event.altKey) return true;
  return false;
}

/**
 * Messages for one keydown/keyup. A printable key becomes `keyDown` with its
 * text; a non-printing one becomes `rawKeyDown`; keyup is always `keyUp`.
 * Composing (IME) keys are the caller's to skip - see {@link charInputMessage}.
 */
export function keyboardMessagesFor(event: KeyboardEventLike): KeyboardInputMessage[] {
  const modifiers = modifierBits(event);
  const isDown = event.type !== "keyup";
  if (!isDown) return [keyboardInputMessage("keyUp", event.key, modifiers, { code: event.code })];

  const printable = Array.from(event.key).length === 1;
  const text = printable && !shouldSuppressKeyText(event) ? event.key : undefined;
  if (!text || event.isComposing) {
    return [keyboardInputMessage("rawKeyDown", event.key, modifiers, { code: event.code })];
  }
  // AltGr arrives as Ctrl+Alt; the page must see the text, not a shortcut.
  const resolved =
    (modifiers & (INPUT_MODIFIERS.alt | INPUT_MODIFIERS.ctrl)) === 3
      ? modifiers & ~(INPUT_MODIFIERS.alt | INPUT_MODIFIERS.ctrl)
      : modifiers;
  return [keyboardInputMessage("keyDown", event.key, resolved, { code: event.code, text })];
}

/** One `char` message for composed text (IME composition end). */
export function charInputMessage(text: string, modifiers = 0): KeyboardInputMessage {
  return keyboardInputMessage("char", text, modifiers, { text });
}
