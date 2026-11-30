import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { AuthorizationError } from "@/server/authz/policy";
import {
  archiveLessonMaterial,
  authorizeMaterialPage,
  createLessonMaterial,
  finishMaterialPages,
  listClassMaterials,
  reserveMaterialPages,
  sessionMaterials,
} from "@/server/services/lesson-materials";
import { endSession, joinSession, removeParticipant, startAdHocSession } from "@/server/services/live-sessions";
import { getSessionReplay } from "@/server/services/session-replay";
import { listBoardMaterialPages, listWhiteboardStrokes, storeWhiteboardStroke } from "@/server/services/whiteboard";
import { LESSON_MATERIAL_BUCKET } from "@/server/storage/object-storage";
import { actor, createTestPrisma, FakeStorage } from "../db/prisma";
import { U } from "../support/fixture";
import { at, classWithStudents, L, NOW, seedLive } from "../support/live";

// Lesson preparation (A163): a class's teachers upload a book or notes page by page; in a lesson a
// teaching role shows a page on the board; students see only pages shown to them; the board rows
// tell where the class stopped.

let pg: PGlite;
let db: PrismaClient;
let storage: FakeStorage;

beforeEach(async () => {
  ({ pg, db } = await createTestPrisma());
  storage = new FakeStorage();
  await seedLive(pg);
});

const as = (id: string) => actor(db, id);
const page = (pageNo: number) => ({ pageNo, mimeType: "image/webp", width: 1240, height: 1754 });
const keyOf = (url: string) => decodeURIComponent(new URL(url).pathname.replace(`/upload/${LESSON_MATERIAL_BUCKET}/`, ""));

/** Creates a material of `pages` pages and uploads every one. */
async function readyMaterial(classId: string, pages = 3, who: string = U.teacherA) {
  const t = await as(who);
  const { materialId } = await createLessonMaterial(db, t, { classId, title: "Al-Ajurrumiyya", sourceKind: "PDF", pageCount: pages });
  const nos = Array.from({ length: pages }, (_, i) => i + 1);
  for (let i = 0; i < nos.length; i += 10) {
    const batch = nos.slice(i, i + 10);
    const urls = await reserveMaterialPages(db, storage, t, { materialId, pages: batch.map(page) });
    for (const u of urls) storage.put(LESSON_MATERIAL_BUCKET, keyOf(u.uploadUrl), 1000);
    await finishMaterialPages(db, storage, t, { materialId, pageNos: batch }, NOW);
  }
  const ids = await db.lessonMaterialPage.findMany({ where: { materialId }, orderBy: { pageNo: "asc" }, select: { id: true } });
  return { materialId, pageIds: ids.map((p) => p.id) };
}

async function lesson(classId: string) {
  const sessionId = await startAdHocSession(db, await as(U.teacherA), { classId }, { now: NOW });
  const teacher = await joinSession(db, await as(U.teacherA), { sessionId }, { now: NOW });
  const x = await joinSession(db, await as(U.studentX), { sessionId }, { now: NOW });
  return { sessionId, teacher, x };
}
const show = (connectionId: string, boardPage: number, materialPageId?: string) => ({ connectionId, strokeId: randomUUID(), tool: "PAGE", page: boardPage, points: [], materialPageId });

describe("preparing a material", () => {
  it("is ready only once every page has arrived and was checked; a retry gets a fresh key", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX] });
    const t = await as(U.teacherA);
    const { materialId } = await createLessonMaterial(db, t, { classId, title: "Notsi za Tajwid", sourceKind: "IMAGES", pageCount: 2 });
    const [first] = await reserveMaterialPages(db, storage, t, { materialId, pages: [page(1)] });
    // Not uploaded yet: refused, and nothing counts.
    await expect(finishMaterialPages(db, storage, t, { materialId, pageNos: [1] }, NOW)).rejects.toMatchObject({ code: "invalid_media" });
    // Retried: a new key, the old one is removed.
    const [again] = await reserveMaterialPages(db, storage, t, { materialId, pages: [page(1), page(2)] });
    expect(keyOf(again.uploadUrl)).not.toBe(keyOf(first.uploadUrl));
    expect(storage.deleted).toContain(`${LESSON_MATERIAL_BUCKET}/${keyOf(first.uploadUrl)}`);
    storage.put(LESSON_MATERIAL_BUCKET, keyOf(again.uploadUrl), 2000);
    expect(await finishMaterialPages(db, storage, t, { materialId, pageNos: [1] }, NOW)).toEqual({ done: 1, ready: false });
    // Too big a picture is refused.
    const p2 = await db.lessonMaterialPage.findFirstOrThrow({ where: { materialId, pageNo: 2 }, select: { storageObjectKey: true } });
    storage.put(LESSON_MATERIAL_BUCKET, p2.storageObjectKey, 3 * 1024 * 1024 + 1);
    await expect(finishMaterialPages(db, storage, t, { materialId, pageNos: [2] }, NOW)).rejects.toMatchObject({ code: "invalid_media" });
    storage.put(LESSON_MATERIAL_BUCKET, p2.storageObjectKey, 5000);
    expect(await finishMaterialPages(db, storage, t, { materialId, pageNos: [2] }, NOW)).toEqual({ done: 2, ready: true });
    // A finished page is not reserved again; a page past the end never.
    await expect(reserveMaterialPages(db, storage, t, { materialId, pages: [page(1)] })).rejects.toMatchObject({ code: "invalid_state" });
    const list = await listClassMaterials(db, t, classId);
    expect(list).toEqual([expect.objectContaining({ id: materialId, pageCount: 2, pagesUploaded: 2, ready: true })]);
  });

  it("only the class's teachers and its Markaz Admin prepare and see the list", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX] });
    await expect(createLessonMaterial(db, await as(U.adminA), { classId, title: "Kitabu", sourceKind: "PDF", pageCount: 3 })).resolves.toBeTruthy();
    for (const who of [U.studentX, L.teacherA3, L.teacherB, L.financeA, U.parentActive]) {
      await expect(createLessonMaterial(db, await as(who), { classId, title: "Kitabu", sourceKind: "PDF", pageCount: 3 })).rejects.toBeInstanceOf(AuthorizationError);
      await expect(listClassMaterials(db, await as(who), classId)).rejects.toBeInstanceOf(AuthorizationError);
    }
    const { materialId } = await createLessonMaterial(db, await as(U.teacherA), { classId, title: "Kitabu", sourceKind: "PDF", pageCount: 1 });
    await expect(reserveMaterialPages(db, storage, await as(L.teacherA3), { materialId, pages: [page(1)] })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(reserveMaterialPages(db, storage, await as(U.teacherA), { materialId, pages: [page(2)] })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(createLessonMaterial(db, await as(U.teacherA), { classId, title: "Kitabu", sourceKind: "PDF", pageCount: 301 })).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("showing a material in a lesson", () => {
  it("a page move opens a prepared page; students see only pages shown to them; where we stopped is remembered", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX, L.s1] });
    const { materialId, pageIds } = await readyMaterial(classId, 5);
    const { sessionId, teacher, x } = await lesson(classId);
    const t = await as(U.teacherA);
    const sx = await as(U.studentX);

    // Before anything is shown a student cannot open any page.
    await expect(authorizeMaterialPage(db, sx, pageIds[0], sessionId, NOW)).rejects.toBeInstanceOf(AuthorizationError);
    expect((await sessionMaterials(db, t, sessionId))[0]).toMatchObject({ id: materialId, resumePage: 1, pageCount: 5 });
    await expect(sessionMaterials(db, sx, sessionId)).rejects.toBeInstanceOf(AuthorizationError);

    // Board page 2 shows book page 3, board page 3 shows book page 4; then back to board page 2.
    expect(await storeWhiteboardStroke(db, t, show(teacher.connectionId, 2, pageIds[2]), { now: at(1) })).toEqual({ seq: 1, page: 2, materialPageId: pageIds[2] });
    expect(await storeWhiteboardStroke(db, t, show(teacher.connectionId, 3, pageIds[3]), { now: at(2) })).toEqual({ seq: 2, page: 3, materialPageId: pageIds[3] });
    // Going back repeats what the page shows; a different page for an existing board page is refused.
    expect(await storeWhiteboardStroke(db, t, show(teacher.connectionId, 2), { now: at(3) })).toEqual({ seq: 3, page: 2, materialPageId: pageIds[2] });
    await expect(storeWhiteboardStroke(db, t, show(teacher.connectionId, 2, pageIds[0]), { now: at(3) })).rejects.toMatchObject({ code: "invalid_input" });

    await expect(authorizeMaterialPage(db, sx, pageIds[2], sessionId, NOW)).resolves.toMatchObject({ bucket: LESSON_MATERIAL_BUCKET });
    // A page never shown stays closed to the student, even with the lesson named.
    await expect(authorizeMaterialPage(db, sx, pageIds[0], sessionId, NOW)).rejects.toBeInstanceOf(AuthorizationError);
    // No lesson named: refused (staff need none).
    await expect(authorizeMaterialPage(db, sx, pageIds[2], null, NOW)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(authorizeMaterialPage(db, t, pageIds[0], null, NOW)).resolves.toBeTruthy();
    // Someone outside the class: never.
    await expect(authorizeMaterialPage(db, await as(U.studentY), pageIds[2], sessionId, NOW)).rejects.toBeInstanceOf(AuthorizationError);

    const board = await listBoardMaterialPages(db, sx, sessionId, { now: NOW });
    expect(board.map((p) => p.pageNo).sort()).toEqual([3, 4]);
    expect((await listWhiteboardStrokes(db, sx, { sessionId }, { now: NOW })).map((r) => r.materialPageId)).toEqual([pageIds[2], pageIds[3], pageIds[2]]);

    // The lesson stopped on book page 3 (the last shown).
    const list = await listClassMaterials(db, t, classId);
    expect(list[0].progress).toMatchObject({ lastPage: 3, sessions: [expect.objectContaining({ sessionId, firstPage: 3, lastPage: 3, pages: 2 })] });
    expect((await sessionMaterials(db, t, sessionId))[0].resumePage).toBe(3);

    // A student removed from the lesson loses the page at once.
    await removeParticipant(db, await as(U.teacherA), { participantId: x.participantId }, { now: NOW });
    await expect(authorizeMaterialPage(db, sx, pageIds[2], sessionId, NOW)).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("only a ready material of the same class; students cannot open prepared pages on the board", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX] });
    const other = await classWithStudents(db, { students: [U.studentX] });
    const { pageIds: otherPages } = await readyMaterial(other, 1);
    const t = await as(U.teacherA);
    const { materialId } = await createLessonMaterial(db, t, { classId, title: "Bado", sourceKind: "PDF", pageCount: 2 });
    const [u] = await reserveMaterialPages(db, storage, t, { materialId, pages: [page(1)] });
    storage.put(LESSON_MATERIAL_BUCKET, keyOf(u.uploadUrl), 100);
    await finishMaterialPages(db, storage, t, { materialId, pageNos: [1] }, NOW);
    const notReady = await db.lessonMaterialPage.findFirstOrThrow({ where: { materialId }, select: { id: true } });
    const { teacher } = await lesson(classId);
    await expect(storeWhiteboardStroke(db, t, show(teacher.connectionId, 2, otherPages[0]), { now: NOW })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(storeWhiteboardStroke(db, t, show(teacher.connectionId, 2, notReady.id), { now: NOW })).rejects.toMatchObject({ code: "invalid_input" });
    expect(await sessionMaterials(db, t, (await db.liveSession.findFirstOrThrow({ where: { classId } })).id)).toEqual([]);
    // A pen stroke never carries a prepared page.
    await expect(
      storeWhiteboardStroke(db, t, { connectionId: teacher.connectionId, strokeId: randomUUID(), tool: "PEN", points: [[0.1, 0.1]], materialPageId: otherPages[0] }, { now: NOW }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    // The see-through highlighter colour is accepted.
    await expect(
      storeWhiteboardStroke(db, t, { connectionId: teacher.connectionId, strokeId: randomUUID(), tool: "PEN", color: "#facc1566", width: 0.025, points: [[0.1, 0.1]] }, { now: NOW }),
    ).resolves.toMatchObject({ seq: 1 });
  });

  it("after the lesson, the replay shows the pages to its readers; an archived material keeps them", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX] });
    const { materialId, pageIds } = await readyMaterial(classId, 2);
    const { sessionId, teacher } = await lesson(classId);
    const t = await as(U.teacherA);
    await storeWhiteboardStroke(db, t, show(teacher.connectionId, 2, pageIds[1]), { now: at(1) });
    await endSession(db, t, { sessionId }, { now: at(5) });
    await archiveLessonMaterial(db, t, { materialId });
    expect(await listClassMaterials(db, t, classId)).toEqual([]);
    const sx = await as(U.studentX);
    await expect(authorizeMaterialPage(db, sx, pageIds[1], sessionId, at(10))).resolves.toBeTruthy();
    const replay = await getSessionReplay(db, storage, sx, sessionId, at(10));
    expect(replay.materialPages).toEqual([expect.objectContaining({ id: pageIds[1], pageNo: 2 })]);
    expect(replay.strokes[0]).toMatchObject({ tool: "PAGE", page: 2, materialPageId: pageIds[1] });
  });
});
