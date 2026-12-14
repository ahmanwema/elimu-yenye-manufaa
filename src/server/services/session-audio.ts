import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { canStartOrEndSession } from "@/server/authz/live-class";
import { AuthorizationError, type Actor } from "@/server/authz/policy";
import {
  MAX_RECORDING_AUDIO_CHUNK_BYTES,
  newRecordingAudioObjectKey,
  RECORDING_AUDIO_MIME_TYPES,
  RECORDING_BUCKET,
  type ObjectStorage,
} from "@/server/storage/object-storage";
import { loadSessionContext } from "./class-context";
import { DomainError, isUniqueViolation } from "./errors";
import { getOptionCStatus } from "./option-c";
import { activeSessionRecording, startSessionRecording } from "./session-recording";

/**
 * Session audio for replay (media plan M6, A160).
 *
 * In a Markaz with Option C, every lesson is recorded from the moment the teacher starts it: the
 * session runs in recording-enabled mode and the whole-session recording starts at once (consent
 * snapshot for everyone present, A125, unchanged). The recording teacher's browser records the
 * lesson's audio — its own microphone plus the students whose audio may be included — in pieces
 * of about a minute and uploads each piece through a short-lived signed URL to the PRIVATE
 * recordings bucket. Students without consent are never mixed in (the browser is told who may be).
 */

/** After the session ends, the last piece may still be on its way. */
const LAST_PIECE_GRACE_MS = 10 * 60_000;

/**
 * Before a teaching role starts a lesson: in an Option C Markaz, put the session in
 * recording-enabled mode. Returns whether the lesson will be recorded. Same authority as starting.
 */
export async function prepareAutoRecording(db: PrismaClient, actor: Actor, sessionId: string) {
  const { session, ctx } = await loadSessionContext(db, sessionId);
  if (!canStartOrEndSession(actor, ctx)) throw new AuthorizationError();
  if ((await getOptionCStatus(db, session.tenantId)) !== "ENABLED") return false;
  // A171: a Qur'an lesson is never recorded.
  if (session.class.kind === "QURAN") return false;
  if (!session.recordingEnabled && session.status === "SCHEDULED") {
    await db.liveSession.update({ where: { id: session.id }, data: { recordingEnabled: true } });
  }
  return true;
}

/** Whether a Markaz records its lessons automatically (Option C enabled). */
export async function recordsLessons(db: PrismaClient, tenantId: string) {
  return (await getOptionCStatus(db, tenantId)) === "ENABLED";
}

/**
 * Right after a lesson started: start its recording (A123 re-checks Option C). Starting the
 * lesson in an Option C Markaz is the teacher's acknowledgement (A89); everyone in the room sees
 * the "recording" notice (A30). Already recording, or not recording-enabled: nothing happens.
 */
export async function autoStartRecording(db: PrismaClient, actor: Actor, sessionId: string) {
  const s = await db.liveSession.findUnique({ where: { id: sessionId }, select: { status: true, recordingEnabled: true } });
  if (!s || s.status !== "LIVE" || !s.recordingEnabled) return null;
  if (await activeSessionRecording(db, sessionId)) return null;
  try {
    return await startSessionRecording(db, actor, { sessionId, noticeShown: true, teacherNoticeAcknowledged: true });
  } catch (error) {
    // A recording problem must never stop the lesson itself from starting.
    if (!(error instanceof DomainError && (error.code === "conflict" || error.code === "feature_not_enabled"))) {
      console.error("[session-audio] automatic recording did not start", error);
    }
    return null;
  }
}

/** A reported real start of a piece is believed only this close to when it was reserved. */
export const PIECE_START_WINDOW_BEFORE_MS = 5_000;
export const PIECE_START_WINDOW_AFTER_MS = 60_000;

async function loadOwnRecording(db: PrismaClient, actor: Actor, recordingId: string, now: Date) {
  const r = await db.recording.findUnique({
    where: { id: recordingId },
    select: { id: true, tenantId: true, teacherProfileId: true, liveSessionId: true, startedAt: true, endedAt: true, deletedAt: true },
  });
  // Only the recording's own teacher uploads its audio.
  if (!r || !r.liveSessionId || r.teacherProfileId !== actor.profileId || r.deletedAt) throw new AuthorizationError();
  if (!r.startedAt) throw new DomainError("invalid_state");
  if (r.endedAt && now.getTime() - r.endedAt.getTime() > LAST_PIECE_GRACE_MS) throw new DomainError("invalid_state");
  return r as typeof r & { liveSessionId: string; startedAt: Date };
}

const beginSchema = z.object({
  recordingId: z.uuid(),
  connectionId: z.uuid(),
  seq: z.number().int().min(1).max(100_000),
  mimeType: z.string().max(100),
});

/**
 * A new piece starts in the teacher's browser: reserve it and hand out a signed upload URL. The
 * piece's position (start offset) is taken from the SERVER clock, so pieces from a device with a
 * wrong clock still line up with the board. The device must be the teacher's own connection to
 * this session.
 */
export async function beginRecordingChunk(db: PrismaClient, storage: ObjectStorage, actor: Actor, input: unknown, now: Date = new Date()) {
  const parsed = beginSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const { recordingId, connectionId, seq } = parsed.data;
  const mimeType = parsed.data.mimeType.split(";")[0].trim().toLowerCase();
  if (!(RECORDING_AUDIO_MIME_TYPES as readonly string[]).includes(mimeType)) throw new DomainError("invalid_media");
  const r = await loadOwnRecording(db, actor, recordingId, now);
  const conn = await db.liveSessionConnection.findUnique({ where: { id: connectionId }, select: { sessionId: true, participant: { select: { profileId: true } } } });
  if (!conn || conn.participant.profileId !== actor.profileId || conn.sessionId !== r.liveSessionId) throw new AuthorizationError();

  const key = newRecordingAudioObjectKey();
  let id: string;
  try {
    ({ id } = await db.recordingAudioChunk.create({
      data: { tenantId: r.tenantId, recordingId: r.id, seq, startOffsetMs: Math.max(0, now.getTime() - r.startedAt.getTime()), mimeType, storageObjectKey: key, createdAt: now },
      select: { id: true },
    }));
  } catch (error) {
    if (isUniqueViolation(error)) throw new DomainError("conflict"); // that position is taken: the browser moves on
    throw error;
  }
  const { url } = await storage.createSignedUploadUrl(RECORDING_BUCKET, key);
  return { chunkId: id, uploadUrl: url, mimeType };
}

/** The piece was uploaded: check what is really stored, then count it. Idempotent. */
export async function finishRecordingChunk(db: PrismaClient, storage: ObjectStorage, actor: Actor, input: unknown, now: Date = new Date()) {
  const parsed = z
    .object({
      chunkId: z.uuid(),
      durationMs: z.number().int().min(1).max(600_000),
      /** When the piece really started recording, on the server's clock as the browser measured it (A161). */
      startedAt: z.number().int().positive().optional(),
    })
    .safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const c = await db.recordingAudioChunk.findUnique({
    where: { id: parsed.data.chunkId },
    select: { id: true, recordingId: true, storageObjectKey: true, finalizedAt: true, createdAt: true },
  });
  if (!c) throw new AuthorizationError();
  const rec = await loadOwnRecording(db, actor, c.recordingId, now);
  if (c.finalizedAt) return;
  const stat = await storage.statObject(RECORDING_BUCKET, c.storageObjectKey);
  if (!stat.exists || stat.byteSize <= 0 || stat.byteSize > MAX_RECORDING_AUDIO_CHUNK_BYTES) throw new DomainError("invalid_media");
  // The piece was reserved before it started; the answer can reach the browser seconds later (the
  // server-action queue), so the reserved time can be early. Use the real start when it is plausible.
  const started = parsed.data.startedAt;
  const reserved = c.createdAt.getTime();
  const realStart = started !== undefined && started >= reserved - PIECE_START_WINDOW_BEFORE_MS && started <= Math.min(reserved + PIECE_START_WINDOW_AFTER_MS, now.getTime()) ? started : null;
  await db.recordingAudioChunk.update({
    where: { id: c.id },
    data: {
      finalizedAt: now,
      byteSize: stat.byteSize,
      durationMs: parsed.data.durationMs,
      ...(realStart !== null ? { startOffsetMs: Math.max(0, realStart - rec.startedAt.getTime()) } : {}),
    },
  });
}

/**
 * For the recording teacher's live page: the active recording, where the next piece goes, and the
 * connection ids of the students whose audio may be recorded right now (consent at capture, A125).
 */
export async function recorderPlan(db: PrismaClient, actor: Actor, sessionId: string) {
  const r = await activeSessionRecording(db, sessionId);
  if (!r) return null;
  const rec = await db.recording.findUniqueOrThrow({ where: { id: r.id }, select: { id: true, teacherProfileId: true } });
  if (rec.teacherProfileId !== actor.profileId) return null;
  const last = await db.recordingAudioChunk.findFirst({ where: { recordingId: rec.id }, orderBy: { seq: "desc" }, select: { seq: true } });
  const included = await db.recordingParticipant.findMany({
    where: { recordingId: rec.id, audioIncluded: true, excludedAt: null },
    select: { studentProfileId: true },
  });
  const ids = included.map((p) => p.studentProfileId);
  // Students whose audio may be included, and the other teaching roles of the session (adults
  // teaching the lesson; student consent rules do not apply to them).
  const connections = await db.liveSessionConnection.findMany({
    where: {
      sessionId,
      disconnectedAt: null,
      mode: "PRIMARY",
      participant: {
        removedAt: null,
        profileId: { not: actor.profileId },
        OR: [{ profileId: { in: ids } }, { role: { in: ["PRIMARY_TEACHER", "CO_TEACHER", "SUBSTITUTE_TEACHER"] } }],
      },
    },
    select: { id: true },
  });
  return { recordingId: rec.id, nextSeq: (last?.seq ?? 0) + 1, includedIdentities: connections.map((c) => c.id) };
}
