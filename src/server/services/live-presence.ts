import type { PrismaClient } from "@/generated/prisma/client";
import { sessionIdFromRoomName } from "@/server/rtc/rtc";
import { closeConnectionFromMediaServer, closeSessionConnectionsFromMediaServer } from "./live-sessions";

/**
 * Presence from the media server (media plan M2). LiveKit tells us, through a SIGNED webhook,
 * when a device leaves its audio room or the room ends; the connection is closed at that moment,
 * so a closed tab, a lost network or a phone switched off no longer counts as "present" for
 * attendance (A122/A132) and no longer holds the device's primary slot or a live seat.
 *
 * Only rooms this app created (lc_<session id>) and identities that are our connection ids are
 * acted on; everything else is ignored. Every handler is idempotent (webhooks may be retried).
 */
export type MediaEvent = {
  event?: string;
  createdAt?: bigint | number;
  room?: { name?: string };
  participant?: { identity?: string };
};

export async function handleMediaEvent(db: PrismaClient, e: MediaEvent, now: Date = new Date()): Promise<{ handled: string; closed: number }> {
  const sessionId = e.room?.name ? sessionIdFromRoomName(e.room.name) : null;
  if (!sessionId) return { handled: "ignored", closed: 0 };
  // createdAt is in seconds; fall back to receipt time.
  const seconds = e.createdAt === undefined ? 0 : Number(e.createdAt);
  const at = seconds > 0 ? new Date(seconds * 1000) : now;

  if (e.event === "participant_left" || e.event === "participant_connection_aborted") {
    const identity = e.participant?.identity ?? "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identity)) return { handled: "ignored", closed: 0 };
    // The connection must belong to THIS room's session: an identity cannot close another session's device.
    const connection = await db.liveSessionConnection.findFirst({ where: { id: identity.toLowerCase(), sessionId }, select: { id: true } });
    if (!connection) return { handled: "ignored", closed: 0 };
    return { handled: e.event, closed: (await closeConnectionFromMediaServer(db, connection.id, at)) ? 1 : 0 };
  }
  if (e.event === "room_finished") {
    return { handled: e.event, closed: await closeSessionConnectionsFromMediaServer(db, sessionId, at) };
  }
  return { handled: "ignored", closed: 0 };
}
