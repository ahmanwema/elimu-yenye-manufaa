/**
 * The server's clock, for lining up the lesson replay (A161). Browsers measure how far their own
 * clock is from this one, so the time a stroke was finished or a recording piece really started
 * can be reported on the server's timeline even when a server action waited in the browser's
 * queue for several seconds. No data, no auth: just the time.
 */
export function GET() {
  return Response.json({ now: Date.now() }, { headers: { "cache-control": "no-store" } });
}
