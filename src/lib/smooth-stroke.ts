/**
 * Smoother handwriting on the board, without AI (owner request 2026-12-13, JSK-DP21 — A170).
 *
 * On a screenless tablet the teacher's hand shakes a little and a line is a chain of short straight
 * pieces, so letters look jagged. Only the DRAWING is smoothed: the stored points are the ones the pen
 * sent, so every screen (teacher, students, replay, page thumbnails) draws the same smoothed line from
 * the same data, old lessons included, and nothing changes on the server.
 *
 * Two steps: `steady` evens out the shake (a small weighted average over neighbouring points, the
 * first and last points kept exactly so a line still starts and ends where the pen did), and
 * `tracePath` joins the points with curves instead of straight pieces.
 */

export type Pt = [number, number];

/** How many points on each side are averaged. Larger is smoother but rounds sharp corners. */
export const STEADY_RADIUS = 2;

/** The shake evened out: each point moves toward a weighted average of its neighbours. */
export function steady(pts: readonly Pt[], radius = STEADY_RADIUS): Pt[] {
  const n = pts.length;
  if (n < 3 || radius < 1) return pts.map((p) => [p[0], p[1]]);
  const out: Pt[] = new Array(n);
  out[0] = [pts[0][0], pts[0][1]];
  out[n - 1] = [pts[n - 1][0], pts[n - 1][1]];
  for (let i = 1; i < n - 1; i++) {
    // Near the ends the window shrinks evenly, so the line is not pulled toward its middle.
    const r = Math.min(radius, i, n - 1 - i);
    let x = 0;
    let y = 0;
    let w = 0;
    for (let j = i - r; j <= i + r; j++) {
      const k = r + 1 - Math.abs(i - j);
      x += pts[j][0] * k;
      y += pts[j][1] * k;
      w += k;
    }
    out[i] = [x / w, y / w];
  }
  return out;
}

/** The kind of drawing context `tracePath` needs (a canvas 2D context has all of these). */
export type PathSink = {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
};

/**
 * Adds a smooth path through `pts` (0..1 page units, scaled by W and H) to the context: curves pass
 * through the midpoints between points, with each point as the control. Needs at least two points.
 */
export function tracePath(ctx: PathSink, pts: readonly Pt[], W: number, H: number): void {
  const p = steady(pts);
  ctx.moveTo(p[0][0] * W, p[0][1] * H);
  if (p.length === 2) {
    ctx.lineTo(p[1][0] * W, p[1][1] * H);
    return;
  }
  for (let i = 1; i < p.length - 1; i++) {
    const mx = (p[i][0] + p[i + 1][0]) / 2;
    const my = (p[i][1] + p[i + 1][1]) / 2;
    ctx.quadraticCurveTo(p[i][0] * W, p[i][1] * H, mx * W, my * H);
  }
  const last = p[p.length - 1];
  ctx.lineTo(last[0] * W, last[1] * H);
}
