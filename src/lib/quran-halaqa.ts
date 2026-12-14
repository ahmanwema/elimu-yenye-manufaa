/**
 * The live Qur'an halaqa (A171): shapes shared by the server and the browser, and the pure rules.
 */

/** Every mark is one mistake; more than this many on a page recommends repeating the page (A165). */
export const REPEAT_PAGE_AFTER = 3;
export const repeatRecommended = (mistakes: number) => mistakes > REPEAT_PAGE_AFTER;

/** One mistake: two points in 0..1 of the Mus-haf sheet. LINE: from one to the other. CIRCLE: the ellipse in their box. */
export type HalaqaMark = { id: string; page: number; shape: "LINE" | "CIRCLE"; points: [[number, number], [number, number]] };

export type HalaqaStudent = {
  participantId: string;
  profileId: string;
  name: string | null;
  /** The page the student has open (null: not chosen yet). */
  page: number | null;
  /** Connected now (an open device connection). */
  present: boolean;
  admitted: boolean;
  handRaised: boolean;
  /** The teacher attends to this student: their microphone is open and everyone hears them. */
  micGranted: boolean;
  /** Mistakes marked on the open page in this lesson. */
  mistakes: number;
};

export type HalaqaView =
  | { role: "teacher"; live: boolean; canMark: boolean; students: HalaqaStudent[] }
  | { role: "student"; live: boolean; participantId: string; page: number | null; micGranted: boolean; handRaised: boolean; marks: HalaqaMark[] };

/** The private Realtime channel that tells one student "look again" (app.live_quran_access). */
export const markTopic = (sessionId: string, studentProfileId: string) => `qm:${sessionId}:${studentProfileId}`;

/**
 * A drag on the page becomes a mark: a LINE needs some length, a CIRCLE some size (a tap is not a
 * mark). Points are clamped into the sheet. Null when the drag was too small.
 */
export function markFromDrag(shape: "LINE" | "CIRCLE", a: [number, number], b: [number, number], min = 0.01): HalaqaMark["points"] | null {
  const c = (n: number) => Math.min(1, Math.max(0, n));
  const p: [number, number] = [c(a[0]), c(a[1])];
  const q: [number, number] = [c(b[0]), c(b[1])];
  const dx = Math.abs(p[0] - q[0]);
  const dy = Math.abs(p[1] - q[1]);
  if (shape === "LINE" ? Math.hypot(dx, dy) < min : dx < min || dy < min / 2) return null;
  return [p, q];
}
