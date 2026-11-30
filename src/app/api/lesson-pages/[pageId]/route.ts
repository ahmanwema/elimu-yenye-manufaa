import { getCurrentActor } from "@/server/auth";
import { getDb } from "@/server/db";
import { authorizeMaterialPage, signMaterialPage } from "@/server/services/lesson-materials";
import { createSupabaseObjectStorage } from "@/server/storage/supabase-storage";

/**
 * One page picture of a prepared book or notes (A163). The board and the replay use this address
 * as the picture's src, so every load is authorized again (the signed storage link is made only
 * after the check, lives a few minutes and is never stored). `?s=<session>` names the lesson the
 * page is seen through; staff of the class need none. Every refusal reads the same.
 */
export async function GET(request: Request, { params }: { params: Promise<{ pageId: string }> }) {
  const { pageId } = await params;
  const sessionId = new URL(request.url).searchParams.get("s");
  const current = await getCurrentActor();
  if (current.state !== "signed-in") return new Response(null, { status: 404 });
  try {
    const where = await authorizeMaterialPage(getDb(), current.actor, pageId, sessionId);
    const url = await signMaterialPage(createSupabaseObjectStorage(), where);
    // Private: never kept by a shared cache; the browser may reuse the link while it is valid.
    return new Response(null, { status: 302, headers: { location: url, "cache-control": "private, max-age=240" } });
  } catch {
    return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  }
}
