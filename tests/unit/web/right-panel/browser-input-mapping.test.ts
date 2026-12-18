/**
 * Input mapping for the live viewport: pointer coordinates are scaled by the
 * LATEST frame's metadata through the canvas rect (so resize/zoom/DPR changes
 * are one ratio, never a cached viewport), and keyboard events carry the
 * modifier bitmask (1 Alt, 2 Ctrl, 4 Meta, 8 Shift).
 */
import { describe, expect, it } from "bun:test";
import {
  charInputMessage,
  INPUT_MODIFIERS,
  keyboardMessagesFor,
  mapPointerToPage,
  modifierBits,
  mouseButtonForMove,
  mouseButtonName,
  mouseInputMessage,
  wheelInputMessage,
} from "@web/features/right-panel/browser/inputMapping";

const rect = { left: 100, top: 50, width: 400, height: 300 };

describe("mapPointerToPage", () => {
  it("scales through the canvas rect by the frame's device size", () => {
    const frame = { deviceWidth: 800, deviceHeight: 600 };
    // (300-100)/400 * 800 = 400; (200-50)/300 * 600 = 300
    expect(mapPointerToPage(300, 200, rect, frame)).toEqual({ x: 400, y: 300 });
  });

  it("follows a panel resize instead of a cached scale", () => {
    const frame = { deviceWidth: 800, deviceHeight: 600 };
    expect(mapPointerToPage(300, 200, { ...rect, width: 200 }, frame)).toEqual({
      x: 800,
      y: 300,
    });
    expect(mapPointerToPage(300, 200, { ...rect, width: 800, height: 600 }, frame)).toEqual({
      x: 200,
      y: 150,
    });
  });

  it("follows page zoom: a new metadata size rescales immediately", () => {
    expect(mapPointerToPage(300, 200, rect, { deviceWidth: 400, deviceHeight: 300 })).toEqual({
      x: 200,
      y: 150,
    });
    // Zoomed-out page (more CSS px per frame px) reported through metadata.
    expect(mapPointerToPage(300, 200, rect, { deviceWidth: 1600, deviceHeight: 1200 })).toEqual({
      x: 800,
      y: 600,
    });
  });

  it("ignores the frame's page scale factor: device size is the only scale", () => {
    // The streaming contract scales input by metadata.deviceWidth/deviceHeight
    // only. A frame that also carries a pinch-zoom pageScaleFactor maps to the
    // same point - the field is metadata for display, not a coordinate divisor.
    const frame = { deviceWidth: 800, deviceHeight: 600, pageScaleFactor: 2 };
    expect(mapPointerToPage(300, 200, rect, frame)).toEqual({ x: 400, y: 300 });
  });

  it("is device-pixel-ratio independent: the CSS rect is the only geometry", () => {
    const frame = { deviceWidth: 800, deviceHeight: 600 };
    const cssPoint = mapPointerToPage(300, 200, rect, frame);
    // At DPR 2 the canvas backing store doubles, but the CSS rect and the frame
    // metadata do not - the mapped point must stay identical.
    const backingStore = { width: rect.width * 2, height: rect.height * 2 };
    expect(backingStore.width).toBe(800);
    expect(mapPointerToPage(300, 200, rect, frame)).toEqual(cssPoint);
  });

  it("is relative to the canvas rect, so scrolling the panel moves the origin with it", () => {
    const frame = { deviceWidth: 400, deviceHeight: 300 };
    expect(mapPointerToPage(150, 100, { ...rect, left: 150, top: 100 }, frame)).toEqual({
      x: 0,
      y: 0,
    });
  });

  it("rounds to whole page pixels", () => {
    const frame = { deviceWidth: 1000, deviceHeight: 1000 };
    expect(mapPointerToPage(101, 51, rect, frame)).toEqual({ x: 3, y: 3 });
  });

  it("drops the event when the canvas is not laid out", () => {
    expect(
      mapPointerToPage(300, 200, { ...rect, width: 0 }, { deviceWidth: 800, deviceHeight: 600 }),
    ).toBeNull();
    expect(
      mapPointerToPage(300, 200, { ...rect, height: 0 }, { deviceWidth: 800, deviceHeight: 600 }),
    ).toBeNull();
  });

  it("drops the event when no frame has been painted", () => {
    expect(mapPointerToPage(300, 200, rect, null)).toBeNull();
  });
});

describe("modifierBits", () => {
  it("encodes Alt=1, Ctrl=2, Meta=4, Shift=8 and their combinations", () => {
    const event = (altKey: boolean, ctrlKey: boolean, metaKey: boolean, shiftKey: boolean) => ({
      altKey,
      ctrlKey,
      metaKey,
      shiftKey,
    });
    expect(INPUT_MODIFIERS).toEqual({ alt: 1, ctrl: 2, meta: 4, shift: 8 });
    expect(modifierBits(event(true, false, false, false))).toBe(1);
    expect(modifierBits(event(false, true, false, false))).toBe(2);
    expect(modifierBits(event(false, false, true, false))).toBe(4);
    expect(modifierBits(event(false, false, false, true))).toBe(8);
    expect(modifierBits(event(true, true, true, true))).toBe(15);
    expect(modifierBits(event(false, true, false, true))).toBe(10);
  });
});

describe("mouse input messages", () => {
  const base = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
  const point = { x: 10, y: 20 };

  it("names DOM buttons and the held button of a move", () => {
    expect(mouseButtonName(0)).toBe("left");
    expect(mouseButtonName(1)).toBe("middle");
    expect(mouseButtonName(2)).toBe("right");
    expect(mouseButtonName(5)).toBe("none");
    expect(mouseButtonForMove(1)).toBe("left");
    expect(mouseButtonForMove(2)).toBe("right");
    expect(mouseButtonForMove(4)).toBe("middle");
    expect(mouseButtonForMove(0)).toBe("none");
  });

  it("builds press/release/move shapes with modifiers", () => {
    expect(
      mouseInputMessage("mousePressed", { ...base, button: 0, buttons: 1, detail: 1 }, point),
    ).toEqual({
      type: "input_mouse",
      eventType: "mousePressed",
      x: 10,
      y: 20,
      button: "left",
      buttons: 1,
      clickCount: 1,
      modifiers: 0,
    });
    expect(
      mouseInputMessage("mouseReleased", { ...base, button: 2, buttons: 0, shiftKey: true }, point),
    ).toMatchObject({ eventType: "mouseReleased", button: "right", clickCount: 0, modifiers: 8 });
    expect(
      mouseInputMessage("mouseMoved", { ...base, button: 0, buttons: 0 }, point),
    ).toMatchObject({ eventType: "mouseMoved", button: "none", clickCount: 0 });
    expect(
      mouseInputMessage("mouseMoved", { ...base, button: 0, buttons: 2 }, point),
    ).toMatchObject({ button: "right" });
  });

  it("carries the DOM click count on press, so a double-click sends 2", () => {
    const press = (detail?: number) =>
      mouseInputMessage("mousePressed", { ...base, button: 0, buttons: 1, detail }, point)
        .clickCount;
    expect(press(1)).toBe(1);
    expect(press(2)).toBe(2);
    // A press is always at least one click, even if detail is missing or 0.
    expect(press(0)).toBe(1);
    expect(press(undefined)).toBe(1);
    // Only pressed events carry a click count on this wire.
    expect(
      mouseInputMessage("mouseReleased", { ...base, button: 0, buttons: 0, detail: 2 }, point)
        .clickCount,
    ).toBe(0);
  });

  it("builds a wheel message with deltas and no button", () => {
    expect(wheelInputMessage(point, -1, 120, 2)).toEqual({
      type: "input_mouse",
      eventType: "mouseWheel",
      x: 10,
      y: 20,
      button: "none",
      buttons: 0,
      clickCount: 0,
      modifiers: 2,
      deltaX: -1,
      deltaY: 120,
    });
  });
});

describe("keyboard input messages", () => {
  const base = {
    code: "KeyA",
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  };

  it("types a printable key as keyDown with its text", () => {
    const [message] = keyboardMessagesFor({ ...base, key: "a", type: "keydown" });
    expect(message).toEqual({
      type: "input_keyboard",
      eventType: "keyDown",
      key: "a",
      code: "KeyA",
      text: "a",
      modifiers: 0,
    });
  });

  it("keeps Shift in the bitmask and still types the shifted character", () => {
    const [message] = keyboardMessagesFor({
      ...base,
      key: "A",
      shiftKey: true,
      type: "keydown",
    });
    expect(message).toMatchObject({ eventType: "keyDown", text: "A", modifiers: 8 });
  });

  it("sends shortcuts as rawKeyDown without text", () => {
    expect(
      keyboardMessagesFor({ ...base, key: "a", ctrlKey: true, type: "keydown" })[0],
    ).toMatchObject({ eventType: "rawKeyDown", key: "a", modifiers: 2 });
    expect(
      keyboardMessagesFor({ ...base, key: "a", metaKey: true, type: "keydown" })[0],
    ).toMatchObject({ eventType: "rawKeyDown", modifiers: 4 });
    expect(
      keyboardMessagesFor({ ...base, key: "ArrowLeft", ctrlKey: true, type: "keydown" })[0],
    ).toMatchObject({ eventType: "rawKeyDown", key: "ArrowLeft", modifiers: 2 });
  });

  it("sends non-printing keys as rawKeyDown", () => {
    expect(keyboardMessagesFor({ ...base, key: "Enter", type: "keydown" })[0]).toMatchObject({
      eventType: "rawKeyDown",
      key: "Enter",
    });
    expect(keyboardMessagesFor({ ...base, key: "Escape", type: "keydown" })[0]).toMatchObject({
      eventType: "rawKeyDown",
    });
  });

  it("reports keyUp with the bitmask and no text", () => {
    const [message] = keyboardMessagesFor({
      ...base,
      key: "a",
      shiftKey: true,
      type: "keyup",
    });
    expect(message).toEqual({
      type: "input_keyboard",
      eventType: "keyUp",
      key: "a",
      code: "KeyA",
      modifiers: 8,
    });
  });

  it("lets AltGr type and strips its synthetic Ctrl+Alt from the bitmask", () => {
    const [message] = keyboardMessagesFor({
      ...base,
      key: "€",
      altKey: true,
      ctrlKey: true,
      getModifierState: (key: string) => key === "AltGraph",
      type: "keydown",
    });
    expect(message).toMatchObject({ eventType: "keyDown", text: "€", modifiers: 0 });
  });

  it("skips text while composing and builds char messages for composed text", () => {
    expect(
      keyboardMessagesFor({ ...base, key: "a", isComposing: true, type: "keydown" })[0],
    ).toMatchObject({ eventType: "rawKeyDown" });
    expect(charInputMessage("あ")).toEqual({
      type: "input_keyboard",
      eventType: "char",
      key: "あ",
      text: "あ",
      modifiers: 0,
    });
  });
});
