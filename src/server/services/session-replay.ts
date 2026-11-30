import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { canViewClassAsStaff, studentHasClassAccess } from "@/server/authz/live-class";
import { AuthorizationError, type Actor } from "@/server/authz/policy";
import { RECORDING_BUCKET, type ObjectStorage } from "@/server/storage/object-storage";
import { enrollmentAccess, loadClassContext } from "./class-context";
import { DomainError } from "./errors";
import { boardMaterialPages } from "./lesson-materials";

/**
 * Lesson replay (media plan M6b, A160): after a lesson ends, the board redraws itself in time with
 * the recorded audio. Readers are the class's readers (A120: enrolled students with access, the
 * class's teachers, the Markaz Admin); parents do not see it. Available as soon as the lesson
 * ended (owner decision, A160 — no approval step); a Markaz Admin can still take it away by
 * revoking or rejecting the recording, or deleting it, which hides the audio (the board stays,
 * as the class's own notes).
 */

/** Audio piece links are signed per request and short-lived; a long replay asks again. */
const AUDIO_URL_TTL_SECONDS = 2 * 60 * 60;
const HIDDEN: readonly string[] = ["REVOKED", "REJECTED"];

export type ReplayStroke = {
  seq: number;
  page: number;
  tool: "PEN" | "ERASER" | "CLEAR" | "PAGE";
  color: string | null;
  width: number | null;
  points: [number, number][];
  /** Milliseconds from the start of the replay timeline: when the stroke was finished. */
  atMs: number;
  /** How long it took to draw (0 when unknown); the replay draws it from atMs - drawMs to atMs. */
  drawMs: number;
  /** PAGE rows: the prepared page this board page shows (A163). */
  materialPageId: string | null;
};
export type ReplayPiece = { seq: number; startMs: number; durationMs: number; url: string; mimeType: string };

export async function getSessionReplay(db: PrismaClient, storage: ObjectStorage, actor: Actor, sessionId: unknown, now: Date = new Date()) {
  const parsed = z.uuid().safeParse(sessionId);
  if (!parsed.success) throw new DomainError("invalid_input");
  const session = await db.liveSession.findUnique({
    where: { id: parsed.data },
    select: { id: true, classId: true, status: true, title: true, actualStartAt: true, actualEndAt: true, class: { select: { name: true } } },
  });
  if (!session) throw new AuthorizationError();
  const cls = await loadClassContext(db, session.classId);
  const access = await enrollmentAccess(db, cls.id, actor.profileId, now);
  if (!canViewClassAsStaff(actor, cls) && !studentHasClassAccess(actor, cls, access)) throw new AuthorizationError();
  if (session.status !== "ENDED") throw new DomainError("invalid_state");

  const recording = await db.recording.findFirst({
    where: { liveSessionId: session.id, startedAt: { not: null }, deletedAt: null },
    orderBy: { startedAt: "asc" },
    select: { id: true, status: true, startedAt: true, endedAt: true },
  });
  const audible = recording && !HIDDEN.includes(recording.status) ? recording : null;
  // Timeline origin: the recording's start when there is audio, else the lesson's start.
  const origin = (audible?.startedAt ?? session.actualStartAt ?? new Date(0)).getTime();

  const pieces: ReplayPiece[] = [];
  if (audible) {
    const rows = await db.recordingAudioChunk.findMany({
      where: { recordingId: audible.id, finalizedAt: { not: null } },
      orderBy: { seq: "asc" },
      select: { seq: true, startOffsetMs: true, durationMs: true, mimeType: true, storageObjectKey: true },
    });
    for (const r of rows) {
      const { url } = await storage.createSignedDownloadUrl(RECORDING_BUCKET, r.storageObjectKey, AUDIO_URL_TTL_SECONDS);
      pieces.push({ seq: r.seq, startMs: r.startOffsetMs, durationMs: r.durationMs ?? 0, url, mimeType: r.mimeType });
    }
  }

  const strokes = await db.liveWhiteboardStroke.findMany({
    where: { sessionId: session.id },
    orderBy: { seq: "asc" },
    select: { seq: true, page: true, tool: true, color: true, width: true, points: true, drawnMs: true, createdAt: true, materialPageId: true },
    take: 20_000,
  });
  const replayStrokes: ReplayStroke[] = strokes.map((s) => ({
    seq: s.seq,
    page: s.page,
    tool: s.tool,
    color: s.color,
    width: s.width,
    points: s.points as [number, number][],
    atMs: Math.max(0, s.createdAt.getTime() - origin),
    drawMs: s.drawnMs ?? 0,
    materialPageId: s.materialPageId,
  }));

  const lastPiece = pieces.at(-1);
  const durationMs = Math.max(
    lastPiece ? lastPiece.startMs + lastPiece.durationMs : 0,
    replayStrokes.at(-1)?.atMs ?? 0,
    audible?.endedAt && audible.startedAt ? audible.endedAt.getTime() - audible.startedAt.getTime() : 0,
  );

  return {
    session: { id: session.id, title: session.title, className: session.class.name, tenantId: cls.tenantId, classId: cls.id, startedAt: session.actualStartAt },
    hasAudio: pieces.length > 0,
    // Pages of prepared books or notes the lesson showed; their pictures load through /api/lesson-pages.
    materialPages: await boardMaterialPages(db, session.id),
    pieces,
    strokes: replayStrokes,
    durationMs,
  };
}
