import { describe, expect, it } from "vitest";
import { PEN_ERASE_PRESSURE, PEN_KEEP_PRESSURE, PEN_START_PRESSURE, eraserKey, penEraseButton, penInks, penTouching } from "@/lib/pen-contact";

const pen = (pressure: number, buttons = 1) => ({ pointerType: "pen", pressure, buttons });

describe("pen contact (A170, JSK-DP21)", () => {
  it("a pen barely touching does not start a line (the DP21 reported 0.003–0.015)", () => {
    for (const p of [0, 0.003, 0.009, 0.015]) expect(penInks(false, pen(p))).toBe(false);
  });

  it("a pen pressed down starts a line", () => {
    expect(penInks(false, pen(PEN_START_PRESSURE))).toBe(true);
    expect(penInks(false, pen(0.1))).toBe(true);
  });

  it("a line in progress survives a small dip, and ends when the pen lifts", () => {
    expect(penInks(true, pen(PEN_START_PRESSURE - 0.005))).toBe(true);
    expect(penInks(true, pen(PEN_KEEP_PRESSURE))).toBe(true);
    expect(penInks(true, pen(PEN_KEEP_PRESSURE - 0.001))).toBe(false);
  });

  it("a hovering pen never inks, whatever pressure it reports", () => {
    expect(penInks(false, pen(0.5, 0))).toBe(false);
    expect(penInks(true, pen(0.5, 0))).toBe(false);
  });

  it("a pen without pressure hardware (0.5 while touching) always draws", () => {
    expect(penInks(false, pen(0.5))).toBe(true);
  });

  it("mouse and touch are unchanged", () => {
    expect(penInks(false, { pointerType: "mouse", pressure: 0, buttons: 1 })).toBe(true);
    expect(penInks(false, { pointerType: "touch", pressure: 0, buttons: 1 })).toBe(true);
  });

  it("a pen pressed with its side button (DP21 sends buttons 2, not 1) or eraser (32) still inks by pressure", () => {
    expect(penInks(false, pen(0.1, 2))).toBe(true);
    expect(penInks(false, pen(0.1, 32))).toBe(true);
    expect(penInks(false, pen(0.01, 2))).toBe(false);
  });

  it("erasing needs only a touch (a tilted pen presses lightly), never a hover", () => {
    expect(penInks(false, pen(0.01), true)).toBe(true);
    expect(penInks(true, pen(PEN_ERASE_PRESSURE), true)).toBe(true);
    expect(penInks(false, pen(0.004), true)).toBe(false);
    expect(penInks(false, pen(0.5, 0), true)).toBe(false);
    expect(PEN_ERASE_PRESSURE).toBeLessThan(PEN_KEEP_PRESSURE);
  });

  it("touching is the tip, side button or eraser on the surface; mouse and touch always touch", () => {
    expect(penTouching(pen(0, 1))).toBe(true);
    expect(penTouching(pen(0, 2))).toBe(true);
    expect(penTouching(pen(0, 32))).toBe(true);
    expect(penTouching(pen(0.3, 0))).toBe(false);
    expect(penTouching({ pointerType: "mouse", pressure: 0, buttons: 0 })).toBe(true);
  });

  it("the pen's side button or eraser erases; a mouse right-click does not", () => {
    expect(penEraseButton({ pointerType: "pen", button: 2 })).toBe(true);
    expect(penEraseButton({ pointerType: "pen", button: 5 })).toBe(true);
    expect(penEraseButton({ pointerType: "pen", button: 0 })).toBe(false);
    expect(penEraseButton({ pointerType: "mouse", button: 2 })).toBe(false);
    expect(penEraseButton({ pointerType: "touch", button: 2 })).toBe(false);
  });

  it("the eraser key is a plain E, not while typing in a field", () => {
    const k = (key: string, target: object | null = null, mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) =>
      eraserKey({ key, ctrlKey: false, altKey: false, metaKey: false, ...mods, target: target as EventTarget | null });
    expect(k("e")).toBe(true);
    expect(k("E")).toBe(true);
    expect(k("e", { tagName: "CANVAS" })).toBe(true);
    expect(k("r")).toBe(false);
    expect(k("e", null, { ctrlKey: true })).toBe(false);
    expect(k("e", null, { altKey: true })).toBe(false);
    expect(k("e", { tagName: "INPUT" })).toBe(false);
    expect(k("e", { tagName: "TEXTAREA" })).toBe(false);
    expect(k("e", { tagName: "DIV", isContentEditable: true })).toBe(false);
  });

  it("the keep threshold is below the start threshold", () => {
    expect(PEN_KEEP_PRESSURE).toBeLessThan(PEN_START_PRESSURE);
  });
});
