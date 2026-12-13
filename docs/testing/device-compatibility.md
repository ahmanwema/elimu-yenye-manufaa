# Device Compatibility — JSK-DP21 Testing Plan

Status: **PROPOSED test plan, not yet executed.** The teacher tablet is the **JSK-DP21** (A170, 2026-12-12), replacing the XPPen Deco 640 originally named in A12. The live board exists ([src/components/live-board.tsx](../../src/components/live-board.tsx)), so every phase below can be run now.

## What we know and what we don't

- **Known (owner, 2026-12-12):** the JSK-DP21 is a **screenless pen tablet**. The teacher writes on the tablet surface and watches the monitor. It connects to a Windows PC; the browser is Google Chrome (A12).
- **Not yet verified:** pressure levels, tilt, whether the pen has an eraser end, active area, report rate, and whether a vendor driver exists or is needed. Record these from the device, its box and its driver — not from marketing claims alone (brief 4.1).
- **What the board needs:** the live board reads W3C Pointer Events and draws **fixed-width** strokes. Any input Chrome delivers as `pen` or `mouse` already works. Pressure is a possible future enhancement, not a requirement for "the teacher can write and students can see it."

## Test plan

### Phase 1 — Driver and screen mapping
1. Install the JSK-DP21 driver on the teacher's Windows PC if the vendor provides one. If the tablet works without a driver (generic HID), note that and test both ways.
2. If the driver has a **Windows Ink** option, enable it. It usually decides whether Chrome receives pen data (`pointerType: "pen"`, pressure) rather than mouse data.
3. **Map the tablet to one monitor only** — the one where the class is opened. On a screenless tablet with several monitors, an unmapped tablet stretches across all screens and handwriting comes out distorted. Keep the aspect ratio ("proportional" mapping) so circles stay circles.
4. Sanity check in a native Windows app (e.g. Paint or Whiteboard) before testing the browser.

### Phase 2 — Raw browser Pointer Events
5. In Chrome, draw on the pilot whiteboard ([pilot/rtc/src/whiteboard.js](../../pilot/rtc/src/whiteboard.js)), which logs `pointerType`, `pressure`, `tiltX/Y` and coalesced-event rate per stroke.
6. Record: is `pointerType` `"pen"` (not `"mouse"`)? Does `pressure` vary between light and heavy strokes, or stay flat at `0.5`/`1.0`? Does tilt report non-zero values?
7. Test pen-down, drag, pen-up, the pen's side buttons, and the eraser end if the pen has one.

### Phase 3 — In the live board
8. Open a class (`/live/...`) on the mapped monitor. Write short, long and fast strokes; use erase, undo and clear.
9. **Arabic handwriting:** write a word with tashkīl (e.g. بِسْمِ اللَّهِ). Small marks are the hardest test for a screenless tablet, because the teacher's eye is on the monitor, not the pen tip. Note whether the teacher can place them accurately and whether any are lost.
10. Write over a PDF page (if annotation is in use) and check input behaves the same as on a blank page.
11. Use the tablet for a full lesson length and note any driver dropouts or reconnects.

### Phase 4 — Real-time sync
12. With a phone joined as a student, confirm strokes appear live and complete, including the tashkīl.
13. Have the phone drop off the network mid-stroke and rejoin; the board must catch up without missing or misordered strokes.

## Pass/fail criteria

- **Pass:** the teacher writes legibly (Arabic with tashkīl included) in the live board, strokes reach a student phone complete and in order, and there is no perceptible extra lag compared with a mouse.
- **Pen data is a bonus:** `pointerType === "pen"` with varying pressure would allow pressure-width strokes later (a separate change needing owner approval). If Chrome reports the tablet as a mouse or pressure is flat, that is **not** a failure — the board already draws fixed-width strokes.
- **Fail:** strokes are distorted (mapping), dropped, or the driver disconnects during a lesson.

## Reporting

Log results in a dated addendum below once tests are run. Until then this document is a plan, not a result.

## Results — 2026-12-12, first run (owner's dev PC, no driver)

Setup: JSK-DP21 plugged into the owner's development PC (Windows 11, one monitor 2560×1440, DPR 2), **no vendor driver installed**. Chrome 158. A throwaway Pointer Events page (outside the repo) logged every stroke; the owner drew long, short, pressure-varied and tilted strokes and wrote بِسْمِ اللَّهِ.

- **Recognised without a driver:** Windows lists the device as `HID-compliant pen` (USB VID 28E9, PID 0002) plus a mouse interface. Hover works (the pointer follows the pen above the surface).
- **`pointerType` is `"pen"`** on all 137 strokes.
- **Pressure is reported and varies** (up to 105 distinct values in one stroke) but in a **very low range**: the highest value seen was 0.279, a typical stroke peaks around 0.05–0.14. The test page mapped pressure to 1–7 px, so the width change was too small to see; the owner reported "same width however hard I press". A pressure-width feature would need its own scaling (or a driver pressure curve).
- **Tilt:** effectively not reported (0 on almost every stroke). The owner saw thinner lines when the pen was laid flat and thicker when upright; the log attributes that to lower pressure at a flat angle, not to tilt.
- **Side buttons / eraser end:** none registered (`button/buttons` was `0/1` on every stroke). Not yet confirmed whether the pen has them.
- **Report rate:** median ~114 events/s while drawing, up to ~231/s.
- **Handwriting:** tashkīl landed where intended, but the owner found the handwriting itself hard to control. This is expected on a screenless tablet (eye on the monitor, hand on the tablet) and on a large monitor (a small hand movement covers many pixels); it needs practice and possibly a smaller mapped area. Not yet tested in the live board itself, with a student phone, or on the teacher's PC.

Verdict so far: **usable with the current fixed-width live board, with no driver.** Still to run: Phase 3–4 in the live board with a student phone, and the teacher's own PC.

## Results — 2026-12-13, live board (owner's dev PC, PenTablet driver 3.0.0.7)

- **Live board works end to end** with the DP21: strokes stored on DEV and shown on a student phone (Vercel build), tashkīl legible.
- **`npm run dev` is not a valid place to test the live class.** In dev, the teacher's device was closed by the LiveKit webhook after 28 s and 80 s ("sound disconnected"); from then on every stroke was refused (no open PRIMARY connection), stayed only on the teacher's screen and vanished at the next resync, and the phone saw nothing. A local production build (`npm run build && npm start`) did not show this. Suspected cause: React development double-mounting the audio connection; not proven.
- **Stray hairlines and the pen-contact fix** (`src/lib/pen-contact.ts`). The DP21 reports "touching" at almost no force. Phase-tagged measurement: hovering above the surface reached at most 0.021; after a real line, the pen lifted slightly and travelling to the next letter kept reporting **0.010–0.016 for up to a second**, which drew the connecting hairlines; deliberate dots and writing reached 0.03–0.37. A pen line now **starts at pressure 0.03 and ends below 0.022** (mouse and touch unchanged). The first try (0.025 / 0.012) still drew the travel lines.
- **Owner's verdict with 0.03 / 0.022:** connecting hairlines mostly gone, tashkīl dots appear, lines do not break when pressing normally. Two habits matter: press firmly while writing, and lift the pen clearly between letters — a very small lift can still draw.

## Results — 2026-12-13, side button as eraser, fast writing (owner's dev PC)

Owner request: holding the pen's **lower side button** erases, and "Eraser" shows as on while it is held.

- **The side button cannot reach a web page as a pen button.** With the driver's "Pen/Erase" function and Windows' *"Use the pen button as a right-click equivalent"* on, Chrome saw `pointerdown button=2`, then at once `pointerup` + `contextmenu` and `buttons=0` while the button was still held: Windows turned it into one quick right-click. With that Windows setting off, the browser saw nothing at all (`button=0 buttons=1`).
- **What works: the driver sends a key.** In PenTablet → Pen, the lower button is set to **Keyboard → `e`** (no modifiers). The driver holds the key while the button is held (`keydown e` … `keyup e`, 5.3 s apart in the log). The board erases while **E** is held and goes back to the chosen tool when it is released (`eraserKey()`; ignored while typing in a field). The pen still also reports button 2, and Windows still lifts the pen for an instant every ~15–30 ms while it is held; eraser lines that restart within 150 ms join on to the previous one, so the erasing has no gaps.
- **The Eraser button now looks pressed** (filled) when it is on, by click or by the side button; before, nothing showed the chosen tool except the colour circles.
- **A tilted pen erased poorly:** laid flat it presses lightly (0.01–0.02). Erasing now needs only a touch (pressure ≥ 0.008).
- **Fast writing broke into pieces:** pressure dips for an instant mid-stroke. A dip below the keep threshold no longer ends the line at once: its points are held back for 90 ms and joined in if the pressure comes back, or dropped if it does not (then the pen was lifted, and no hairline is drawn). The board also reads every sample the pen sends (`getCoalescedEvents`), not one per frame.
- **"Press a little less":** thresholds lowered to start 0.025 / keep 0.02.
- **To set up on the teacher's PC:** the same driver setting (lower button → `e`). K7 and K9 currently also send `e`, so they also act as "eraser while held".
- **Smoother handwriting, without AI** (`src/lib/smooth-stroke.ts`, owner request): only the drawing is smoothed — a small weighted average over neighbouring points evens out the shake (first and last points kept exactly), and points are joined by curves instead of straight pieces. Stored points are unchanged, so every screen (teacher, students, replay, thumbnails) draws the same smoothed line, old lessons included. Owner approved the look on 2026-12-13.
