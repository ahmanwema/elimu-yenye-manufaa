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
