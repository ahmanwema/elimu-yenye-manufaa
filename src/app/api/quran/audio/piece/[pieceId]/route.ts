import { getCurrentActor } from "@/server/auth";
import { getDb } from "@/server/db";
import { authorizePieceAudio, PIECE_AUDIO_URL_TTL_SECONDS } from "@/server/services/quran-recitation";
import { createSupabaseObjectStorage } from "@/server/storage/supabase-storage";

/**
 * One uploaded audio piece (stage Q1). Authorized on every request; the signed storage link is
 * made only after the check and lives two minutes. Every refusal reads the same.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ pieceId: string }> }) {
  const { pieceId } = await params;
  const current = await getCurrentActor();
  if (current.state !== "signed-in") return new Response(null, { status: 404 });
  try {
    const where = await authorizePieceAudio(getDb(), current.actor, pieceId);
    const { url } = await createSupabaseObjectStorage().createSignedDownloadUrl(where.bucket, where.key, PIECE_AUDIO_URL_TTL_SECONDS);
    return new Response(null, { status: 302, headers: { location: url, "cache-control": "private, max-age=90" } });
  } catch {
    return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  }
}
