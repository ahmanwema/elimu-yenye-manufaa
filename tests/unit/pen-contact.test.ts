import { describe, expect, it } from "vitest";
import { PEN_KEEP_PRESSURE, PEN_START_PRESSURE, penInks } from "@/lib/pen-contact";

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

  it("the keep threshold is below the start threshold", () => {
    expect(PEN_KEEP_PRESSURE).toBeLessThan(PEN_START_PRESSURE);
  });
});
