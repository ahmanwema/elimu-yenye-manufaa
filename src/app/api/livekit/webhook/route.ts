import { isLiveKitConfigured } from "@/env";
import { getDb } from "@/server/db";
import { receiveLiveKitWebhook } from "@/server/rtc/livekit";
import { handleMediaEvent } from "@/server/services/live-presence";

// LiveKit webhook (media plan M2): presence for attendance. LiveKit signs every request with the
// project's API secret (a JWT in Authorization carrying the body's SHA-256); anything unsigned or
// tampered with is refused before the database is touched. Configure in LiveKit Cloud →
// Settings → Webhooks: https://<site>/api/livekit/webhook, signed with this project's API key.
export async function POST(request: Request): Promise<Response> {
  if (!isLiveKitConfigured()) return new Response("not configured", { status: 503 });
  const body = await request.text();
  let event;
  try {
    event = await receiveLiveKitWebhook(body, request.headers.get("authorization") ?? undefined);
  } catch {
    return new Response("unauthorized", { status: 401 });
  }
  try {
    await handleMediaEvent(getDb(), event);
  } catch (error) {
    console.error("[livekit-webhook] failed", error);
    return new Response("error", { status: 500 }); // LiveKit retries
  }
  return new Response("ok", { status: 200 });
}
