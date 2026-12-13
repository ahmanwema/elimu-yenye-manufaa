import { describe, expect, it } from "vitest";
import { steady, tracePath, type Pt } from "@/lib/smooth-stroke";

const zigzag = (n: number, a: number): Pt[] => Array.from({ length: n }, (_, i) => [i * 0.01, 0.5 + (i % 2 ? a : -a)]);
const spread = (pts: Pt[]) => {
  const ys = pts.slice(3, -3).map((p) => p[1]);
  return Math.max(...ys) - Math.min(...ys);
};

describe("stroke smoothing (A170)", () => {
  it("keeps where a line starts and ends", () => {
    const pts = zigzag(12, 0.01);
    const s = steady(pts);
    expect(s[0]).toEqual(pts[0]);
    expect(s[s.length - 1]).toEqual(pts[pts.length - 1]);
    expect(s).toHaveLength(pts.length);
  });

  it("evens out a shaking hand", () => {
    const pts = zigzag(20, 0.01);
    expect(spread(steady(pts))).toBeLessThan(spread(pts) / 3);
  });

  it("leaves a straight line straight", () => {
    const line: Pt[] = Array.from({ length: 10 }, (_, i) => [0.1 + i * 0.02, 0.2 + i * 0.01]);
    steady(line).forEach((p, i) => {
      expect(p[0]).toBeCloseTo(line[i][0], 12);
      expect(p[1]).toBeCloseTo(line[i][1], 12);
    });
  });

  it("leaves a dot or a two-point line as it is, and does not change its input", () => {
    const two: Pt[] = [[0.1, 0.1], [0.2, 0.3]];
    expect(steady(two)).toEqual(two);
    const pts = zigzag(8, 0.01);
    const copy = pts.map((p) => [...p]);
    steady(pts);
    expect(pts).toEqual(copy);
  });

  it("draws curves from the first point to the last, scaled to the canvas", () => {
    const calls: string[] = [];
    let end: [number, number] = [0, 0];
    const sink = {
      moveTo: (x: number, y: number) => { calls.push("M"); end = [x, y]; },
      lineTo: (x: number, y: number) => { calls.push("L"); end = [x, y]; },
      quadraticCurveTo: (_cx: number, _cy: number, x: number, y: number) => { calls.push("Q"); end = [x, y]; },
    };
    tracePath(sink, [[0, 0], [0.5, 0.2], [1, 0.4], [0.5, 1]], 200, 100);
    expect(calls).toEqual(["M", "Q", "Q", "L"]);
    expect(end).toEqual([100, 100]);
    calls.length = 0;
    tracePath(sink, [[0, 0], [1, 1]], 200, 100);
    expect(calls).toEqual(["M", "L"]);
  });
});
