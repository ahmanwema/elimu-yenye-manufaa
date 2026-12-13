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
// Owner, same day: "press a little less" and fast writing broke into pieces (pressure dips for an
// instant mid-stroke). So the start is a little lower, and a dip below KEEP no longer ends the line
// at once: the board holds those points back for PEN_GAP_MS and joins them in if the pressure comes
// back, or drops them if it does not (then the pen was lifted, and no hairline is drawn).
export const PEN_START_PRESSURE = 0.025;
export const PEN_KEEP_PRESSURE = 0.02;
export const PEN_GAP_MS = 90;
// Erasing needs only a touch: a tilted pen presses lightly, and a stray erase mark is harmless.
export const PEN_ERASE_PRESSURE = 0.008;

export type PenSample = { pointerType: string; pressure: number; buttons: number };

// Pointer Events `buttons` bits a pen in contact may report: tip (1); barrel/side button held while
// touching (2: the DP21 sends only 2, without 1); eraser end or eraser button (32).
const PEN_CONTACT = 1 | 2 | 32;

/**
 * Is this pen pressed down with its side button (button 2) or as an eraser (button 5)? On the
 * board that line erases (owner request 2026-12-13): on the JSK-DP21 the driver's "Pen/Erase"
 * setting makes the lower side button send button 2 while it is HELD. Mouse right-click is not this.
 */
export function penEraseButton(e: { pointerType: string; button: number }): boolean {
  return e.pointerType === "pen" && (e.button === 2 || e.button === 5);
}

/**
 * Is this the "eraser while held" key? The DP21's side button cannot reach a web page as a pen
 * button (Windows turns it into a right-click, or drops it), so the tablet driver is set to send the
 * key E instead: held, the board erases; released, it writes again. Ignored while typing in a field.
 */
export function eraserKey(e: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; target: EventTarget | null }): boolean {
  if (e.ctrlKey || e.altKey || e.metaKey || (e.key !== "e" && e.key !== "E")) return false;
  const t = e.target as { tagName?: string; isContentEditable?: boolean } | null;
  return !(t && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT"));
}

/** Is the pen's tip (or eraser) on the surface at all, whatever the pressure? */
export function penTouching(e: PenSample): boolean {
  return e.pointerType !== "pen" || (e.buttons & PEN_CONTACT) !== 0;
}

/**
 * Should this sample put ink down? `inking` says whether a line is being drawn right now;
 * `erasing` that the line erases (it needs only a touch).
 */
export function penInks(inking: boolean, e: PenSample, erasing = false): boolean {
  if (e.pointerType !== "pen") return true;
  if (!penTouching(e)) return false; // tip not in contact: hovering
  return e.pressure >= (erasing ? PEN_ERASE_PRESSURE : inking ? PEN_KEEP_PRESSURE : PEN_START_PRESSURE);
}
