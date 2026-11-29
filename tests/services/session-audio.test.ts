import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { AuthorizationError } from "@/server/authz/policy";
import { createScheduledSession, endSession, joinSession, startAdHocSession } from "@/server/services/live-sessions";
import { autoStartRecording, beginRecordingChunk, finishRecordingChunk, prepareAutoRecording, recorderPlan, recordsLessons } from "@/server/services/session-audio";
import { activeSessionRecording } from "@/server/services/session-recording";
import { RECORDING_BUCKET } from "@/server/storage/object-storage";
import { getSessionReplay } from "@/server/services/session-replay";
import { storeWhiteboardStroke } from "@/server/services/whiteboard";
import { randomUUID } from "node:crypto";
import { actor, createTestPrisma, FakeStorage } from "../db/prisma";
import { T, U } from "../support/fixture";
import { at, classWithStudents, L, NOW, seedLive } from "../support/live";
import { enableOptionCFor, insertGuardianConsent, MINOR_DOB, seedMedia, setDob } from "../support/media";

// Media plan M6 (A160): every lesson of an Option C Markaz is recorded; the recording teacher's
// browser uploads one-minute pieces; only consenting students are mixed in (A125).

let pg: PGlite;
let db: PrismaClient;
let storage: FakeStorage;

beforeEach(async () => {
  ({ pg, db } = await createTestPrisma());
  storage = new FakeStorage();
  await seedMedia(pg);
  await seedLive(pg);
  // studentX: verified minor with guardian consent → may be recorded. s1: no consent.
  await setDob(pg, U.studentX, MINOR_DOB);
  await insertGuardianConsent(pg, U.studentX);
});

const as = (id: string) => actor(db, id);

async function recordedLesson() {
  await enableOptionCFor(pg, T.A);
  const classId = await classWithStudents(db, { students: [U.studentX, L.s1] });
  expect(await recordsLessons(db, T.A)).toBe(true);
  const sessionId = await startAdHocSession(db, await as(U.teacherA), { classId, recordingEnabled: true }, { now: NOW });
  const teacher = await joinSession(db, await as(U.teacherA), { sessionId }, { now: NOW });
  const x = await joinSession(db, await as(U.studentX), { sessionId }, { now: NOW });
  const s1 = await joinSession(db, await as(L.s1), { sessionId }, { now: NOW });
  const recordingId = await autoStartRecording(db, await as(U.teacherA), sessionId);
  expect(recordingId).toBeTruthy();
  return { classId, sessionId, teacher, x, s1, recordingId: recordingId as string };
}
const piece = (recordingId: string, connectionId: string, seq = 1, mimeType = "audio/webm;codecs=opus") => ({ recordingId, connectionId, seq, mimeType });

describe("automatic recording", () => {
  it("starts with the lesson in an Option C Markaz, and only once", async () => {
    const { sessionId, recordingId } = await recordedLesson();
    expect((await activeSessionRecording(db, sessionId))?.id).toBe(recordingId);
    expect(await autoStartRecording(db, await as(U.teacherA), sessionId)).toBeNull();
  });

  it("does nothing without Option C", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX] });
    expect(await recordsLessons(db, T.A)).toBe(false);
    const sessionId = await startAdHocSession(db, await as(U.teacherA), { classId }, { now: NOW });
    expect(await autoStartRecording(db, await as(U.teacherA), sessionId)).toBeNull();
  });

  it("a scheduled lesson becomes recording-enabled when its teacher starts it; others may not change it", async () => {
    await enableOptionCFor(pg, T.A);
    const classId = await classWithStudents(db, { students: [U.studentX] });
    const local = new Date(at(60).getTime() + 3 * 3_600_000).toISOString();
    const sessionId = await createScheduledSession(db, await as(U.teacherA), { classId, date: local.slice(0, 10), startTime: local.slice(11, 16), durationMinutes: 60 }, { now: NOW });
    await expect(prepareAutoRecording(db, await as(U.studentX), sessionId)).rejects.toBeInstanceOf(AuthorizationError);
    expect(await prepareAutoRecording(db, await as(U.teacherA), sessionId)).toBe(true);
    expect((await db.liveSession.findUniqueOrThrow({ where: { id: sessionId } })).recordingEnabled).toBe(true);
  });
});

describe("audio pieces", () => {
  it("the recording teacher reserves a piece (server-clock offset), uploads it, and it counts once checked", async () => {
    const { teacher, recordingId } = await recordedLesson();
    const rec = await db.recording.findUniqueOrThrow({ where: { id: recordingId }, select: { startedAt: true } });
    const later = new Date((rec.startedAt as Date).getTime() + 61_000);
    const begun = await beginRecordingChunk(db, storage, await as(U.teacherA), piece(recordingId, teacher.connectionId), later);
    expect(begun).toMatchObject({ mimeType: "audio/webm", uploadUrl: expect.stringContaining(`/upload/${RECORDING_BUCKET}/session-audio/`) });
    const row = await db.recordingAudioChunk.findUniqueOrThrow({ where: { id: begun.chunkId } });
    expect(row).toMatchObject({ seq: 1, startOffsetMs: 61_000, finalizedAt: null });

    await expect(finishRecordingChunk(db, storage, await as(U.teacherA), { chunkId: begun.chunkId, durationMs: 60_000 }, later)).rejects.toMatchObject({ code: "invalid_media" }); // nothing uploaded yet
    storage.put(RECORDING_BUCKET, row.storageObjectKey, 4096);
    await finishRecordingChunk(db, storage, await as(U.teacherA), { chunkId: begun.chunkId, durationMs: 60_000 }, later);
    await finishRecordingChunk(db, storage, await as(U.teacherA), { chunkId: begun.chunkId, durationMs: 60_000 }, later); // idempotent
    expect(await db.recordingAudioChunk.findUniqueOrThrow({ where: { id: begun.chunkId } })).toMatchObject({ byteSize: 4096, durationMs: 60_000, finalizedAt: later });
  });

  it("the piece's real start (browser, on the server clock) replaces the reserved time when plausible (A161)", async () => {
    const { teacher, recordingId } = await recordedLesson();
    const t0 = ((await db.recording.findUniqueOrThrow({ where: { id: recordingId } })).startedAt as Date).getTime();
    const one = await beginRecordingChunk(db, storage, await as(U.teacherA), piece(recordingId, teacher.connectionId, 1), new Date(t0 + 1_000));
    const two = await beginRecordingChunk(db, storage, await as(U.teacherA), piece(recordingId, teacher.connectionId, 2), new Date(t0 + 2_000));
    for (const c of [one, two]) storage.put(RECORDING_BUCKET, (await db.recordingAudioChunk.findUniqueOrThrow({ where: { id: c.chunkId } })).storageObjectKey, 2048);
    // The answer reached the browser 6 s late (server-action queue): the piece really began at +7 s.
    await finishRecordingChunk(db, storage, await as(U.teacherA), { chunkId: one.chunkId, durationMs: 60_000, startedAt: t0 + 7_000 }, new Date(t0 + 70_000));
    expect((await db.recordingAudioChunk.findUniqueOrThrow({ where: { id: one.chunkId } })).startOffsetMs).toBe(7_000);
    // Far from when it was reserved: not believed, the reserved time stays.
    await finishRecordingChunk(db, storage, await as(U.teacherA), { chunkId: two.chunkId, durationMs: 60_000, startedAt: t0 + 200_000 }, new Date(t0 + 300_000));
    expect((await db.recordingAudioChunk.findUniqueOrThrow({ where: { id: two.chunkId } })).startOffsetMs).toBe(2_000);
  });

  it("a taken position is a conflict; unsupported formats and oversized files are refused", async () => {
    const { teacher, recordingId } = await recordedLesson();
    const t = await as(U.teacherA);
    const begun = await beginRecordingChunk(db, storage, t, piece(recordingId, teacher.connectionId, 1));
    await expect(beginRecordingChunk(db, storage, t, piece(recordingId, teacher.connectionId, 1))).rejects.toMatchObject({ code: "conflict" });
    await expect(beginRecordingChunk(db, storage, t, piece(recordingId, teacher.connectionId, 2, "video/webm"))).rejects.toMatchObject({ code: "invalid_media" });
    const row = await db.recordingAudioChunk.findUniqueOrThrow({ where: { id: begun.chunkId } });
    storage.put(RECORDING_BUCKET, row.storageObjectKey, 10 * 1024 * 1024 + 1);
    await expect(finishRecordingChunk(db, storage, t, { chunkId: begun.chunkId, durationMs: 1000 })).rejects.toMatchObject({ code: "invalid_media" });
  });

  it("only the recording's own teacher, from their own connection to this session", async () => {
    const { teacher, x, recordingId } = await recordedLesson();
    await expect(beginRecordingChunk(db, storage, await as(U.studentX), piece(recordingId, x.connectionId))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(beginRecordingChunk(db, storage, await as(U.teacherAB), piece(recordingId, teacher.connectionId))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(beginRecordingChunk(db, storage, await as(U.teacherA), piece(recordingId, x.connectionId))).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("the last piece may arrive shortly after the lesson ends, not later", async () => {
    const { sessionId, teacher, recordingId } = await recordedLesson();
    await endSession(db, await as(U.teacherA), { sessionId }, { now: at(30) });
    expect((await beginRecordingChunk(db, storage, await as(U.teacherA), piece(recordingId, teacher.connectionId, 1), at(35))).chunkId).toBeTruthy();
    await expect(beginRecordingChunk(db, storage, await as(U.teacherA), piece(recordingId, teacher.connectionId, 2), at(45))).rejects.toMatchObject({ code: "invalid_state" });
  });
});

describe("who is mixed into the recording (A125)", () => {
  it("the recording teacher learns the consenting students' devices; a student without consent is left out", async () => {
    const { sessionId, x, s1, recordingId } = await recordedLesson();
    const plan = await recorderPlan(db, await as(U.teacherA), sessionId);
    expect(plan).toMatchObject({ recordingId, nextSeq: 1 });
    expect(plan?.includedIdentities).toContain(x.connectionId);
    expect(plan?.includedIdentities).not.toContain(s1.connectionId);
  });

  it("other teaching roles are mixed in; anyone but the recording teacher gets no plan", async () => {
    const { sessionId } = await recordedLesson();
    const co = await joinSession(db, await as(U.teacherAB), { sessionId }, { now: NOW });
    expect((await recorderPlan(db, await as(U.teacherA), sessionId))?.includedIdentities).toContain(co.connectionId);
    expect(await recorderPlan(db, await as(U.teacherAB), sessionId)).toBeNull();
    expect(await recorderPlan(db, await as(U.studentX), sessionId)).toBeNull();
  });
});

describe("lesson replay (M6b)", () => {
  async function endedWithBoardAndAudio() {
    const lesson = await recordedLesson();
    const rec = await db.recording.findUniqueOrThrow({ where: { id: lesson.recordingId }, select: { startedAt: true } });
    const start = (rec.startedAt as Date).getTime();
    const p = await beginRecordingChunk(db, storage, await as(U.teacherA), piece(lesson.recordingId, lesson.teacher.connectionId, 1), new Date(start + 1_000));
    const row = await db.recordingAudioChunk.findUniqueOrThrow({ where: { id: p.chunkId } });
    storage.put(RECORDING_BUCKET, row.storageObjectKey, 2048);
    await finishRecordingChunk(db, storage, await as(U.teacherA), { chunkId: p.chunkId, durationMs: 60_000 }, new Date(start + 61_000));
    await storeWhiteboardStroke(db, await as(U.teacherA), { connectionId: lesson.teacher.connectionId, strokeId: randomUUID(), tool: "PEN", points: [[0.1, 0.1], [0.2, 0.2]], drawnMs: 2_500 }, { now: new Date(start + 5_000) });
    await endSession(db, await as(U.teacherA), { sessionId: lesson.sessionId }, { now: new Date(start + 120_000) });
    return lesson;
  }

  it("class readers get the board in time with the audio pieces", async () => {
    const { sessionId } = await endedWithBoardAndAudio();
    for (const who of [U.studentX, L.s1, U.teacherA, U.adminA]) {
      const r = await getSessionReplay(db, storage, await as(who), sessionId);
      expect(r.hasAudio).toBe(true);
      expect(r.pieces).toEqual([expect.objectContaining({ seq: 1, startMs: 1_000, durationMs: 60_000, url: expect.stringContaining(`/download/${RECORDING_BUCKET}/`) })]);
      expect(r.strokes).toEqual([expect.objectContaining({ seq: 1, atMs: 5_000, drawMs: 2_500, tool: "PEN" })]);
      expect(r.durationMs).toBe(120_000);
    }
  });

  it("parents, other Markaz and outsiders cannot open it", async () => {
    const { sessionId } = await endedWithBoardAndAudio();
    for (const who of [U.parentActive, L.teacherB, U.studentY]) {
      await expect(getSessionReplay(db, storage, await as(who), sessionId)).rejects.toBeInstanceOf(AuthorizationError);
    }
  });

  it("it is not there before the lesson ends", async () => {
    const live = await recordedLesson();
    await expect(getSessionReplay(db, storage, await as(U.studentX), live.sessionId)).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("a Markaz Admin can take the audio away (revoked): the board stays", async () => {
    const { sessionId, recordingId } = await endedWithBoardAndAudio();
    // Owner path for an approved-then-revoked recording (A79).
    await pg.query(
      `UPDATE recordings SET status = 'REVOKED', submitted_at = now(), submitted_by_id = $2, approved_at = now(), approved_by_id = $3,
         approval_scope = 'WHOLE', approval_revoked_at = now(), approval_revoked_by_id = $3 WHERE id = $1`,
      [recordingId, U.teacherA, U.adminA],
    );
    const r = await getSessionReplay(db, storage, await as(U.studentX), sessionId);
    expect(r.hasAudio).toBe(false);
    expect(r.pieces).toEqual([]);
    expect(r.strokes).toHaveLength(1);
  });

  it("a piece that was never confirmed is not offered", async () => {
    const lesson = await recordedLesson();
    await beginRecordingChunk(db, storage, await as(U.teacherA), piece(lesson.recordingId, lesson.teacher.connectionId, 1));
    await endSession(db, await as(U.teacherA), { sessionId: lesson.sessionId }, { now: at(30) });
    expect((await getSessionReplay(db, storage, await as(U.studentX), lesson.sessionId)).pieces).toEqual([]);
  });
});
