import { getCurrentActor } from "@/server/auth";
import { getDb } from "@/server/db";
import { halaqaView } from "@/server/services/quran-halaqa";

/**
 * The live Qur'an halaqa's state for this browser (A171): the teacher's cards, or the student's own
 * page and marks. Polled every few seconds by the halaqa screen; a route (not a server action) so a
 * poll never waits behind the teacher's marks in the browser's one-at-a-time action queue. The
 * service authorizes; every refusal reads the same. Never cached.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const current = await getCurrentActor();
  if (current.state !== "signed-in") return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  try {
    return Response.json(await halaqaView(getDb(), current.actor, sessionId), { headers: { "cache-control": "no-store" } });
  } catch {
    return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  }
}
