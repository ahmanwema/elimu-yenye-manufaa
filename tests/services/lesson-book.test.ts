import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { AuthorizationError } from "@/server/authz/policy";
import {
  archiveLessonMaterial,
  createLessonMaterial,
  finishMaterialPages,
  listClassBooks,
  reserveMaterialPages,
} from "@/server/services/lesson-materials";
import { getLiveHub } from "@/server/services/live-hub";
import { createScheduledSession, endSession, joinSession, startAdHocSession, startSession } from "@/server/services/live-sessions";
import { listWhiteboardStrokes, storeWhiteboardStroke } from "@/server/services/whiteboard";
import { LESSON_MATERIAL_BUCKET } from "@/server/storage/object-storage";
import { actor, createTestPrisma, FakeStorage } from "../db/prisma";
import { U } from "../support/fixture";
import { at, classWithStudents, L, NOW, seedLive } from "../support/live";

// A164: a lesson is about a book. Starting (or planning) a lesson with a book opens the board on
// that book where the class stopped; the Live cards tell which book and page, as text only.

let pg: PGlite;
let db: PrismaClient;
let storage: FakeStorage;

beforeEach(async () => {
  ({ pg, db } = await createTestPrisma());
  storage = new FakeStorage();
  await seedLive(pg);
});

const as = (id: string) => actor(db, id);
const keyOf = (url: string) => decodeURIComponent(new URL(url).pathname.replace(`/upload/${LESSON_MATERIAL_BUCKET}/`, ""));

async function readyBook(classId: string, title: string, pages = 5) {
  const t = await as(U.teacherA);
  const { materialId } = await createLessonMaterial(db, t, { classId, title, sourceKind: "PDF", pageCount: pages });
  const nos = Array.from({ length: pages }, (_, i) => i + 1);
  const urls = await reserveMaterialPages(db, storage, t, { materialId, pages: nos.map((pageNo) => ({ pageNo, mimeType: "image/webp", width: 1240, height: 1754 })) });
  for (const u of urls) storage.put(LESSON_MATERIAL_BUCKET, keyOf(u.uploadUrl), 1000);
  await finishMaterialPages(db, storage, t, { materialId, pageNos: nos }, NOW);
  const ids = await db.lessonMaterialPage.findMany({ where: { materialId }, orderBy: { pageNo: "asc" }, select: { id: true } });
  return { materialId, pageIds: ids.map((p) => p.id) };
}

describe("a lesson about a book", () => {
  it("starting with a book opens board page 1 on it; the next lesson opens where the class stopped", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX] });
    const { materialId, pageIds } = await readyBook(classId, "Al-Ajurrumiyya");
    const t = await as(U.teacherA);

    const first = await startAdHocSession(db, t, { classId, materialId }, { now: NOW });
    expect((await db.liveSession.findUniqueOrThrow({ where: { id: first } })).materialId).toBe(materialId);
    const conn = await joinSession(db, t, { sessionId: first }, { now: NOW });
    expect(await listWhiteboardStrokes(db, t, { sessionId: first })).toEqual([expect.objectContaining({ seq: 1, page: 1, tool: "PAGE", materialPageId: pageIds[0] })]);
    // The teacher reads on to book page 4 (a new board page), and the lesson ends.
    expect(await storeWhiteboardStroke(db, t, { connectionId: conn.connectionId, strokeId: randomUUID(), tool: "PAGE", page: 2, points: [], materialPageId: pageIds[3] }, { now: at(5) })).toMatchObject({ seq: 2, page: 2 });
    // Going back to board page 1 keeps showing what it opened with.
    expect(await storeWhiteboardStroke(db, t, { connectionId: conn.connectionId, strokeId: randomUUID(), tool: "PAGE", page: 1, points: [] }, { now: at(6) })).toEqual({ seq: 3, page: 1, materialPageId: pageIds[0] });
    expect(await storeWhiteboardStroke(db, t, { connectionId: conn.connectionId, strokeId: randomUUID(), tool: "PAGE", page: 2, points: [] }, { now: at(7) })).toEqual({ seq: 4, page: 2, materialPageId: pageIds[3] });
    await endSession(db, t, { sessionId: first }, { now: at(30) });

    expect(await listClassBooks(db, t, classId)).toEqual([expect.objectContaining({ id: materialId, lastPage: 4, pageCount: 5, coverPageId: pageIds[0] })]);
    const next = await startAdHocSession(db, t, { classId, materialId }, { now: at(60) });
    await joinSession(db, t, { sessionId: next }, { now: at(60) });
    expect(await listWhiteboardStrokes(db, t, { sessionId: next })).toEqual([expect.objectContaining({ page: 1, tool: "PAGE", materialPageId: pageIds[3] })]);

    // Without a book the board starts empty, as before.
    await endSession(db, t, { sessionId: next }, { now: at(70) });
    const blank = await startAdHocSession(db, t, { classId }, { now: at(80) });
    expect(await db.liveWhiteboardStroke.count({ where: { sessionId: blank } })).toBe(0);
  });

  it("only a ready, not removed book of the same class", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX] });
    const other = await classWithStudents(db, { students: [U.studentX] });
    const t = await as(U.teacherA);
    const elsewhere = await readyBook(other, "Kitabu cha darasa jingine");
    const { materialId: unfinished } = await createLessonMaterial(db, t, { classId, title: "Nusu", sourceKind: "PDF", pageCount: 2 });
    const removed = await readyBook(classId, "Kilichoondolewa");
    await archiveLessonMaterial(db, t, { materialId: removed.materialId });
    for (const materialId of [elsewhere.materialId, unfinished, removed.materialId, randomUUID(), "not-a-uuid"]) {
      await expect(startAdHocSession(db, t, { classId, materialId }, { now: NOW })).rejects.toMatchObject({ code: expect.stringMatching(/invalid_input/) });
    }
    expect(await db.liveSession.count({ where: { classId } })).toBe(0);
  });

  it("a planned lesson keeps its book and opens it when started", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX] });
    const { materialId, pageIds } = await readyBook(classId, "Qatr an-Nada");
    const t = await as(U.teacherA);
    const local = new Date(at(60).getTime() + 3 * 3_600_000).toISOString(); // Africa/Nairobi wall time
    const sessionId = await createScheduledSession(db, t, { classId, date: local.slice(0, 10), startTime: local.slice(11, 16), durationMinutes: 60, materialId }, { now: NOW });
    expect(await db.liveWhiteboardStroke.count({ where: { sessionId } })).toBe(0); // nothing before it starts
    await startSession(db, t, { sessionId }, { now: at(60) });
    expect(await db.liveWhiteboardStroke.findMany({ where: { sessionId }, select: { page: true, tool: true, materialPageId: true } })).toEqual([{ page: 1, tool: "PAGE", materialPageId: pageIds[0] }]);
  });

  it("the book cards are for the class's staff; the Live cards tell students the book and page as text", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX] });
    const { materialId, pageIds } = await readyBook(classId, "Al-Ajurrumiyya");
    await readyBook(classId, "Notsi za Nahw", 2);
    for (const who of [U.studentX, L.teacherA3, L.teacherB, L.financeA, U.parentActive]) {
      await expect(listClassBooks(db, await as(who), classId)).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect((await listClassBooks(db, await as(U.adminA), classId)).map((b) => b.title).sort()).toEqual(["Al-Ajurrumiyya", "Notsi za Nahw"]);

    const t = await as(U.teacherA);
    const sessionId = await startAdHocSession(db, t, { classId, materialId }, { now: NOW });
    const live = (await getLiveHub(db, await as(U.studentX), at(1))).live.find((s) => s.sessionId === sessionId);
    expect(live?.book).toEqual({ title: "Al-Ajurrumiyya", pageNo: 1, pageCount: 5 });
    // The card follows the board: the teacher moved on to book page 3.
    const conn = await joinSession(db, t, { sessionId }, { now: NOW });
    await storeWhiteboardStroke(db, t, { connectionId: conn.connectionId, strokeId: randomUUID(), tool: "PAGE", page: 2, points: [], materialPageId: pageIds[2] }, { now: at(2) });
    expect((await getLiveHub(db, await as(U.studentX), at(3))).live.find((s) => s.sessionId === sessionId)?.book).toEqual({ title: "Al-Ajurrumiyya", pageNo: 3, pageCount: 5 });
    // The book in use comes first on the teacher's cards.
    expect((await listClassBooks(db, t, classId))[0]).toMatchObject({ id: materialId, lastPage: 3 });
  });
});
