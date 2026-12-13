/**
 * When does a pen put ink on the board? (owner request 2026-12-13, JSK-DP21 — A170)
 *
 * Some pen tablets report "touching" at almost no force: the JSK-DP21 started strokes at pressure
 * 0.003–0.015 (docs/testing/device-compatibility.md), so a pen passing just above the surface or
 * lifting slowly left stray hairlines. For a PEN we therefore draw only above a small pressure,
 * with two thresholds (hysteresis): a line starts at PEN_START_PRESSURE and continues until the
 * pressure falls below PEN_KEEP_PRESSURE, so a line does not break when pressure wobbles mid-stroke.
 *
 * Mouse and touch are unchanged: pointerdown / pointerup alone decide. A pen whose hardware has no
 * pressure reports 0.5 while touching (Pointer Events spec), so it always draws.
 */
//
// Measured on the DP21 (2026-12-13): a pen passing above the surface reported up to 0.021; after a
// real line the pen, lifted and travelling to the next letter, kept reporting ~0.010–0.016 for up to
// a second (that drew the connecting hairlines); deliberate dots and writing reach 0.03–0.37.
export const PEN_START_PRESSURE = 0.03;
export const PEN_KEEP_PRESSURE = 0.022;

export type PenSample = { pointerType: string; pressure: number; buttons: number };

/** Should this sample put ink down? `inking` says whether a line is being drawn right now. */
export function penInks(inking: boolean, e: PenSample): boolean {
  if (e.pointerType !== "pen") return true;
  if ((e.buttons & 1) === 0) return false; // tip not in contact: hovering
  return e.pressure >= (inking ? PEN_KEEP_PRESSURE : PEN_START_PRESSURE);
}
