import { getCurrentActor } from "@/server/auth";
import { getDb } from "@/server/db";
import { authorizeQfAudio } from "@/server/services/quran-recitation";

/**
 * A Quran Foundation reciter's surah recitation, relayed by our server (stage Q1, A169 A): the
 * listener's browser talks only to us, nothing is stored, and the address comes from the synced
 * data (allowed hosts only), never from the request. Byte ranges pass through, so the player can
 * jump to a piece. Signed-in readers only; every refusal reads the same.
 */
export async function GET(request: Request, { params }: { params: Promise<{ reciterId: string; chapter: string }> }) {
  const { reciterId, chapter } = await params;
  const current = await getCurrentActor();
  if (current.state !== "signed-in") return new Response(null, { status: 404 });
  let url: string;
  try {
    url = await authorizeQfAudio(getDb(), current.actor, reciterId, chapter);
  } catch {
    return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  }
  const range = request.headers.get("range");
  const upstream = await fetch(url, { headers: range && /^bytes=\d*-\d*$/.test(range) ? { range } : {}, redirect: "error", signal: request.signal }).catch(() => null);
  if (!upstream || (upstream.status !== 200 && upstream.status !== 206) || !upstream.body) {
    return new Response(null, { status: 502, headers: { "cache-control": "no-store" } });
  }
  const headers = new Headers({ "content-type": "audio/mpeg", "accept-ranges": "bytes", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
  for (const h of ["content-length", "content-range"]) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}
