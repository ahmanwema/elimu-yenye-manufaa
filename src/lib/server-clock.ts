"use client";

/**
 * The browser's estimate of the server clock (A161), NTP style: a few requests to /api/time, the
 * one with the shortest round trip wins, and the server time is taken to be at its middle. Used
 * only to place strokes and recording pieces on the replay timeline; the server still checks that
 * a reported time is plausible.
 */

const SAMPLES = 4;
const REFRESH_MS = 5 * 60_000;

let offset: number | null = null;
let measuredAt = 0;
let pending: Promise<void> | null = null;

async function measure() {
  let best: { rtt: number; offset: number } | null = null;
  for (let i = 0; i < SAMPLES; i++) {
    try {
      const t0 = Date.now();
      const res = await fetch("/api/time", { cache: "no-store" });
      const t1 = Date.now();
      const { now } = (await res.json()) as { now: number };
      const rtt = t1 - t0;
      if (typeof now === "number" && (!best || rtt < best.rtt)) best = { rtt, offset: now - (t0 + t1) / 2 };
    } catch {
      // try the next sample
    }
  }
  if (best) {
    offset = best.offset;
    measuredAt = Date.now();
  }
}

/** Start (or refresh) the measurement; cheap to call often. */
export function syncServerClock(): Promise<void> {
  if (pending) return pending;
  if (offset !== null && Date.now() - measuredAt < REFRESH_MS) return Promise.resolve();
  pending = measure().finally(() => {
    pending = null;
  });
  return pending;
}

/** The server's time now, in ms since the epoch, or undefined before the first measurement. */
export function serverNow(): number | undefined {
  void syncServerClock();
  return offset === null ? undefined : Math.round(Date.now() + offset);
}
