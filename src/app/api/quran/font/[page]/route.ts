import { getCurrentActor } from "@/server/auth";
import { getDb } from "@/server/db";
import { authorizeQuranFont } from "@/server/services/quran";
import { createSupabaseObjectStorage } from "@/server/storage/supabase-storage";
import { QURAN_FONT_BUCKET, QURAN_FONT_MIME_TYPE } from "@/server/storage/object-storage";

/**
 * The colour font of one Mus-haf page (stage Q1, A168), served from OUR copy, so a reader's page
 * views never reach a third party. Signed-in readers only. The page's address carries the font's
 * checksum (?v=), so the browser may keep it for good: a changed font gets a new address.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ page: string }> }) {
  const { page } = await params;
  const current = await getCurrentActor();
  if (current.state !== "signed-in") return new Response(null, { status: 404 });
  try {
    const key = await authorizeQuranFont(getDb(), current.actor, page);
    const bytes = await createSupabaseObjectStorage().readObject(QURAN_FONT_BUCKET, key);
    return new Response(new Blob([bytes as BlobPart]), {
      status: 200,
      headers: { "content-type": QURAN_FONT_MIME_TYPE, "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
    });
  } catch {
    return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  }
}
