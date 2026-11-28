import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { AuthorizationError } from "@/server/authz/policy";
import { createScheduledSession, endSession, grantWhiteboard, joinSession, removeParticipant, revokeWhiteboard, startSession } from "@/server/services/live-sessions";
import { listWhiteboardStrokes, storeWhiteboardStroke, whiteboardWriters } from "@/server/services/whiteboard";
import { asUser } from "../db/harness";
import { actor, createTestPrisma } from "../db/prisma";
import { U } from "../support/fixture";
import { at, classWithStudents, L, NOW, seedLive } from "../support/live";

// Media plan M3 (A118, A154): the stored board is the truth — server order, pages, and only
// devices that may write. app.live_whiteboard_access is the Realtime Authorization rule.

let pg: PGlite;
let db: PrismaClient;

beforeEach(async () => {
  ({ pg, db } = await createTestPrisma());
  await seedLive(pg);
});

const as = (id: string) => actor(db, id);
const When = (m: number) => ({ now: at(m) });

async function liveBoard() {
  const classId = await classWithStudents(db, { students: [U.studentX, L.s1] });
  const local = new Date(at(60).getTime() + 3 * 3_600_000).toISOString();
  const sessionId = await createScheduledSession(db, await as(U.teacherA), { classId, date: local.slice(0, 10), startTime: local.slice(11, 16), durationMinutes: 60 }, { now: NOW });
  await startSession(db, await as(U.teacherA), { sessionId }, When(60));
  const teacher = await joinSession(db, await as(U.teacherA), { sessionId }, When(60));
  const x = await joinSession(db, await as(U.studentX), { sessionId }, When(61));
  const admin = await joinSession(db, await as(U.adminA), { sessionId }, When(61));
  return { sessionId, teacher, x, admin };
}
const pen = (connectionId: string, points: [number, number][] = [[0.1, 0.1], [0.2, 0.2]]) => ({ connectionId, strokeId: randomUUID(), tool: "PEN", color: "#1d4ed8", width: 0.004, points });

describe("storing strokes", () => {
  it("the server gives the board order; a CLEAR closes the page and the next stroke starts a new one", async () => {
    const { teacher } = await liveBoard();
    const t = await as(U.teacherA);
    expect(await storeWhiteboardStroke(db, t, pen(teacher.connectionId), When(62))).toEqual({ seq: 1, page: 1 });
    expect(await storeWhiteboardStroke(db, t, pen(teacher.connectionId), When(62))).toEqual({ seq: 2, page: 1 });
    expect(await storeWhiteboardStroke(db, t, { connectionId: teacher.connectionId, strokeId: randomUUID(), tool: "CLEAR", points: [] }, When(63))).toEqual({ seq: 3, page: 1 });
    expect(await storeWhiteboardStroke(db, t, pen(teacher.connectionId), When(64))).toEqual({ seq: 4, page: 2 });
  });

  it("storing the same stroke twice keeps one copy (retry after a lost reply)", async () => {
    const { teacher } = await liveBoard();
    const s = pen(teacher.connectionId);
    const first = await storeWhiteboardStroke(db, await as(U.teacherA), s, When(62));
    expect(await storeWhiteboardStroke(db, await as(U.teacherA), s, When(62))).toEqual(first);
    expect(await db.liveWhiteboardStroke.count()).toBe(1);
  });

  it("a student writes only while allowed; a Markaz Admin does not write by role (A115, A118)", async () => {
    const { teacher, x, admin } = await liveBoard();
    await expect(storeWhiteboardStroke(db, await as(U.studentX), pen(x.connectionId), When(62))).rejects.toBeInstanceOf(AuthorizationError);
    await grantWhiteboard(db, await as(U.teacherA), { participantId: x.participantId }, When(62));
    expect((await storeWhiteboardStroke(db, await as(U.studentX), pen(x.connectionId), When(63))).seq).toBe(1);
    await revokeWhiteboard(db, await as(U.teacherA), { participantId: x.participantId }, When(64));
    await expect(storeWhiteboardStroke(db, await as(U.studentX), pen(x.connectionId), When(65))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(storeWhiteboardStroke(db, await as(U.adminA), pen(admin.connectionId), When(65))).rejects.toBeInstanceOf(AuthorizationError);
    // Someone else's device is refused outright.
    await expect(storeWhiteboardStroke(db, await as(U.studentX), pen(teacher.connectionId), When(65))).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("a second (view-only) device never writes, even for the teacher (A121)", async () => {
    const { sessionId } = await liveBoard();
    const second = await joinSession(db, await as(U.teacherA), { sessionId }, When(62));
    expect(second.mode).toBe("VIEW_ONLY");
    await expect(storeWhiteboardStroke(db, await as(U.teacherA), pen(second.connectionId), When(62))).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("nothing is stored after the session ends", async () => {
    const { sessionId, teacher } = await liveBoard();
    await endSession(db, await as(U.teacherA), { sessionId }, When(70));
    await expect(storeWhiteboardStroke(db, await as(U.teacherA), pen(teacher.connectionId), When(71))).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("refuses malformed strokes", async () => {
    const { teacher } = await liveBoard();
    const t = await as(U.teacherA);
    for (const bad of [
      pen(teacher.connectionId, [[1.5, 0.1]]),
      pen(teacher.connectionId, []),
      { ...pen(teacher.connectionId), color: "red" },
      { connectionId: teacher.connectionId, strokeId: randomUUID(), tool: "CLEAR", points: [[0.1, 0.1]] },
      { ...pen(teacher.connectionId), points: Array.from({ length: 2001 }, () => [0.5, 0.5]) },
    ]) {
      await expect(storeWhiteboardStroke(db, t, bad, When(62))).rejects.toMatchObject({ code: "invalid_input" });
    }
  });
});

describe("reading the board", () => {
  it("participants get the current page; with afterSeq, everything after it", async () => {
    const { sessionId, teacher } = await liveBoard();
    const t = await as(U.teacherA);
    await storeWhiteboardStroke(db, t, pen(teacher.connectionId), When(62));
    await storeWhiteboardStroke(db, t, { connectionId: teacher.connectionId, strokeId: randomUUID(), tool: "CLEAR", points: [] }, When(63));
    const after = pen(teacher.connectionId, [[0.3, 0.4]]);
    await storeWhiteboardStroke(db, t, after, When(64));
    const current = await listWhiteboardStrokes(db, await as(U.studentX), { sessionId }, When(65));
    expect(current.map((s) => [s.seq, s.tool])).toEqual([[3, "PEN"]]);
    expect(current[0]).toMatchObject({ strokeId: after.strokeId, authorProfileId: U.teacherA, page: 2, points: [[0.3, 0.4]] });
    expect((await listWhiteboardStrokes(db, await as(U.adminA), { sessionId, afterSeq: 0 }, When(65))).map((s) => s.seq)).toEqual([1, 2, 3]);
  });

  it("outsiders, other Markaz and a removed student cannot read it", async () => {
    const { sessionId, x } = await liveBoard();
    await expect(listWhiteboardStrokes(db, await as(L.teacherB), { sessionId }, When(62))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(listWhiteboardStrokes(db, await as(U.parentActive), { sessionId }, When(62))).rejects.toBeInstanceOf(AuthorizationError);
    await removeParticipant(db, await as(U.adminA), { participantId: x.participantId }, When(62));
    await expect(listWhiteboardStrokes(db, await as(U.studentX), { sessionId }, When(63))).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("writers are the teaching roles and students allowed to write", async () => {
    const { sessionId, x } = await liveBoard();
    expect(await whiteboardWriters(db, sessionId)).toEqual([U.teacherA]);
    await grantWhiteboard(db, await as(U.teacherA), { participantId: x.participantId }, When(62));
    expect((await whiteboardWriters(db, sessionId)).sort()).toEqual([U.teacherA, U.studentX].sort());
  });
});

describe("Realtime Authorization rule app.live_whiteboard_access (wb:<session>)", () => {
  const access = (userId: string, topic: string, write: boolean) =>
    asUser(pg, userId, async (tx) => (await tx.query<{ ok: boolean }>("SELECT app.live_whiteboard_access($1, $2) AS ok", [topic, write])).rows[0].ok);

  it("joined participants receive; only teaching roles and allowed students send", async () => {
    const { sessionId, x } = await liveBoard();
    const topic = `wb:${sessionId}`;
    expect(await access(U.teacherA, topic, false)).toBe(true);
    expect(await access(U.teacherA, topic, true)).toBe(true);
    expect(await access(U.studentX, topic, false)).toBe(true);
    expect(await access(U.studentX, topic, true)).toBe(false);
    expect(await access(U.adminA, topic, false)).toBe(true);
    expect(await access(U.adminA, topic, true)).toBe(false); // A115: watches, does not write
    await grantWhiteboard(db, await as(U.teacherA), { participantId: x.participantId }, When(62));
    expect(await access(U.studentX, topic, true)).toBe(true);
  });

  it("refuses non-participants, enrolled students who have not joined, other Markaz and malformed topics", async () => {
    const { sessionId } = await liveBoard();
    const topic = `wb:${sessionId}`;
    expect(await access(L.s1, topic, false)).toBe(false); // enrolled, never joined: no open connection
    expect(await access(L.teacherB, topic, false)).toBe(false);
    expect(await access(U.parentActive, topic, false)).toBe(false);
    expect(await access(U.teacherA, `wb:${randomUUID()}`, false)).toBe(false);
    expect(await access(U.teacherA, "wb:not-a-uuid", false)).toBe(false);
    expect(await access(U.teacherA, `room:${sessionId}`, false)).toBe(false);
  });

  it("closes when the session ends or the participant is removed", async () => {
    const { sessionId, x } = await liveBoard();
    const topic = `wb:${sessionId}`;
    await removeParticipant(db, await as(U.adminA), { participantId: x.participantId }, When(62));
    expect(await access(U.studentX, topic, false)).toBe(false);
    await endSession(db, await as(U.teacherA), { sessionId }, When(70));
    expect(await access(U.teacherA, topic, false)).toBe(false);
  });

  it("the stroke table is server-only: no Data API access", async () => {
    await liveBoard();
    await expect(asUser(pg, U.teacherA, (tx) => tx.query("SELECT * FROM public.live_whiteboard_strokes"))).rejects.toThrow(/permission denied/);
  });
});
