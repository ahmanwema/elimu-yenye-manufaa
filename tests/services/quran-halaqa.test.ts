import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { markFromDrag, markTopic, repeatRecommended } from "@/lib/quran-halaqa";
import { AuthorizationError } from "@/server/authz/policy";
import { assignClassTeacher, courseEnrollees, createClass, updateClass } from "@/server/services/classes";
import { enrollStudent } from "@/server/services/enrollments";
import { endSession, grantMic, joinSession, removeParticipant, startAdHocSession } from "@/server/services/live-sessions";
import { signOffJuz } from "@/server/services/quran";
import { addQuranMark, ensureMarkazHalaqas, ensureTeacherHalaqa, halaqaView, listQuranMarks, myHalaqas, removeQuranMark, setMyQuranPage, turnStudentPage } from "@/server/services/quran-halaqa";
import { courseTitle, subjectLabel } from "@/lib/subjects";
import { runQuranSync } from "@/server/services/quran-sync";
import { prepareAutoRecording } from "@/server/services/session-audio";
import { asUser } from "../db/harness";
import { actor, createTestPrisma, FakeStorage } from "../db/prisma";
import { T, U } from "../support/fixture";
import { at, classWithStudents, endMembership, L, seedLive } from "../support/live";
import { FakeQf, fontBytes, miniCore, miniMushaf } from "../support/quran";

// A171: the live Qur'an halaqa. Each student's page and marks stay theirs (never another
// student's), only teaching roles mark, and a Qur'an lesson is never recorded.
// The mini Mus-haf has pages 1–3; page 2 belongs to juz 1 and 2. Only juz 2 is signed here, so
// page 3 is open and pages 1–2 are closed.

let pg: PGlite;
let db: PrismaClient;

beforeEach(async () => {
  ({ pg, db } = await createTestPrisma());
  await seedLive(pg);
  const qf = new FakeQf().resource("quran_core:1", miniCore()).resource("mushafs:19", miniMushaf());
  for (const p of [1, 2, 3]) qf.fonts.set(p, fontBytes(p));
  await runQuranSync({ db, storage: new FakeStorage(), client: qf, deadline: Date.now() + 600_000 }, null);
  await signOffJuz(db, await as(U.superAdmin), { juz: 2 });
});

const as = (id: string) => actor(db, id);
const When = (m: number) => ({ now: at(m) });

async function quranClass() {
  const admin = await as(U.adminA);
  const classId = await createClass(db, admin, { tenantId: T.A, name: "Halaqa", primaryTeacherProfileId: U.teacherA, kind: "QURAN" }, When(0));
  await assignClassTeacher(db, admin, { classId, teacherProfileId: U.teacherAB, role: "CO_TEACHER" }, When(0));
  for (const s of [U.studentX, L.s1]) await enrollStudent(db, admin, { classId, studentProfileId: s }, When(0));
  return classId;
}

async function halaqa() {
  const classId = await quranClass();
  const sessionId = await startAdHocSession(db, await as(U.teacherA), { classId, recordingEnabled: true }, When(1));
  const teacher = await joinSession(db, await as(U.teacherA), { sessionId }, When(1));
  const x = await joinSession(db, await as(U.studentX), { sessionId }, When(2));
  const s1 = await joinSession(db, await as(L.s1), { sessionId }, When(3));
  const admin = await joinSession(db, await as(U.adminA), { sessionId }, When(2));
  return { classId, sessionId, teacher, x, s1, admin };
}

const line = { shape: "LINE" as const, points: [[0.2, 0.3], [0.5, 0.3]] };

describe("a Qur'an class", () => {
  it("is chosen when the class is created; other classes stay GENERAL", async () => {
    const q = await quranClass();
    const g = await classWithStudents(db);
    expect((await db.class.findUniqueOrThrow({ where: { id: q } })).kind).toBe("QURAN");
    expect((await db.class.findUniqueOrThrow({ where: { id: g } })).kind).toBe("GENERAL");
  });

  it("its lessons are never recorded, even when asked or in an Option C Markaz", async () => {
    const { sessionId } = await halaqa();
    expect((await db.liveSession.findUniqueOrThrow({ where: { id: sessionId } })).recordingEnabled).toBe(false);
    expect(await prepareAutoRecording(db, await as(U.teacherA), sessionId)).toBe(false);
    // The database refuses it too.
    await expect(pg.query("UPDATE live_sessions SET recording_enabled = true WHERE id = $1", [sessionId])).rejects.toThrow(/never recorded/);
  });

  it("its kind does not change during a live lesson", async () => {
    const { classId, sessionId } = await halaqa();
    await expect(updateClass(db, await as(U.adminA), { classId, kind: "GENERAL" }, When(3))).rejects.toMatchObject({ code: "invalid_state" });
    await endSession(db, await as(U.teacherA), { sessionId }, When(10));
    await updateClass(db, await as(U.adminA), { classId, kind: "GENERAL" }, When(11));
    expect((await db.class.findUniqueOrThrow({ where: { id: classId } })).kind).toBe("GENERAL");
  });
});

describe("pages", () => {
  it("a student opens a page that is open to students; a closed page is refused", async () => {
    const { sessionId } = await halaqa();
    expect(await setMyQuranPage(db, await as(U.studentX), { sessionId, page: 3 }, When(3))).toEqual({ page: 3 });
    await expect(setMyQuranPage(db, await as(U.studentX), { sessionId, page: 2 }, When(3))).rejects.toMatchObject({ code: "invalid_state" });
    await expect(setMyQuranPage(db, await as(U.studentX), { sessionId, page: 605 }, When(3))).rejects.toMatchObject({ code: "invalid_input" });
    // Only students have a page.
    await expect(setMyQuranPage(db, await as(U.teacherA), { sessionId, page: 3 }, When(3))).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("a teaching role turns a student's page; a student or the Markaz Admin cannot", async () => {
    const { sessionId, x } = await halaqa();
    expect(await turnStudentPage(db, await as(U.teacherA), { participantId: x.participantId, page: 3 }, When(3))).toEqual({ profileId: U.studentX, page: 3 });
    await expect(turnStudentPage(db, await as(L.s1), { participantId: x.participantId, page: 3 }, When(3))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(turnStudentPage(db, await as(U.adminA), { participantId: x.participantId, page: 3 }, When(3))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(turnStudentPage(db, await as(U.teacherA), { participantId: x.participantId, page: 1 }, When(3))).rejects.toMatchObject({ code: "invalid_state" });
    expect((await halaqaView(db, await as(U.studentX), sessionId)).role).toBe("student");
  });

  it("is refused in a lesson of a GENERAL class", async () => {
    const classId = await classWithStudents(db);
    const sessionId = await startAdHocSession(db, await as(U.teacherA), { classId }, When(1));
    await joinSession(db, await as(U.studentX), { sessionId }, When(2));
    await expect(setMyQuranPage(db, await as(U.studentX), { sessionId, page: 3 }, When(3))).rejects.toMatchObject({ code: "invalid_state" });
    await expect(halaqaView(db, await as(U.teacherA), sessionId)).rejects.toMatchObject({ code: "invalid_state" });
  });
});

describe("mistake marks", () => {
  it("a teacher marks; the student, the teachers, the Markaz Admin and the guardian read; another student never", async () => {
    const { sessionId } = await halaqa();
    const m = await addQuranMark(db, await as(U.teacherA), { sessionId, studentProfileId: U.studentX, page: 3, ...line }, When(3));
    expect(m).toMatchObject({ page: 3, shape: "LINE", points: [[0.2, 0.3], [0.5, 0.3]] });
    const q = { sessionId, studentProfileId: U.studentX, page: 3 };
    for (const who of [U.studentX, U.teacherA, U.teacherAB, U.adminA, U.parentActive]) expect(await listQuranMarks(db, await as(who), q)).toHaveLength(1);
    for (const who of [L.s1, U.parentVerified, U.parentRevoked, L.teacherA3, L.teacherB, U.studentY]) {
      await expect(listQuranMarks(db, await as(who), q)).rejects.toBeInstanceOf(AuthorizationError);
    }
  });

  it("only teaching roles mark and remove, only while live; a removed mark no longer counts", async () => {
    const { sessionId } = await halaqa();
    const input = { sessionId, studentProfileId: U.studentX, page: 3, ...line };
    await expect(addQuranMark(db, await as(L.s1), input, When(3))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(addQuranMark(db, await as(U.studentX), input, When(3))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(addQuranMark(db, await as(U.adminA), input, When(3))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(addQuranMark(db, await as(U.teacherA), { ...input, points: [[0.2, 0.3], [1.5, 0.3]] }, When(3))).rejects.toMatchObject({ code: "invalid_input" });
    const t = await as(U.teacherA);
    const marks = [];
    for (let i = 0; i < 4; i++) marks.push(await addQuranMark(db, t, { ...input, shape: i % 2 ? "CIRCLE" : "LINE" }, When(3)));
    await setMyQuranPage(db, await as(U.studentX), { sessionId, page: 3 }, When(3));
    let view = await halaqaView(db, t, sessionId);
    expect(view.role === "teacher" && view.students.find((s) => s.profileId === U.studentX)?.mistakes).toBe(4);
    await expect(removeQuranMark(db, await as(U.studentX), { markId: marks[0].id }, When(4))).rejects.toBeInstanceOf(AuthorizationError);
    await removeQuranMark(db, t, { markId: marks[0].id }, When(4));
    await expect(removeQuranMark(db, t, { markId: marks[0].id }, When(4))).rejects.toMatchObject({ code: "conflict" });
    view = await halaqaView(db, t, sessionId);
    expect(view.role === "teacher" && view.students.find((s) => s.profileId === U.studentX)?.mistakes).toBe(3);
    expect(await db.quranMark.count({ where: { sessionId } })).toBe(4); // kept as history
    await endSession(db, t, { sessionId }, When(10));
    await expect(addQuranMark(db, t, input, When(11))).rejects.toMatchObject({ code: "invalid_state" });
    await expect(removeQuranMark(db, t, { markId: marks[1].id }, When(11))).rejects.toMatchObject({ code: "invalid_state" });
    // Read afterwards still works for the student.
    expect(await listQuranMarks(db, await as(U.studentX), { sessionId, studentProfileId: U.studentX, page: 3 })).toHaveLength(3);
  });

  it("a mark is only for a student taking part in that lesson (also in the database)", async () => {
    const { sessionId } = await halaqa();
    await expect(addQuranMark(db, await as(U.teacherA), { sessionId, studentProfileId: L.s2, page: 3, ...line }, When(3))).rejects.toBeInstanceOf(AuthorizationError);
    const s = await db.liveSession.findUniqueOrThrow({ where: { id: sessionId } });
    await expect(
      pg.query(`INSERT INTO quran_marks (tenant_id, class_id, session_id, student_profile_id, page, shape, points, created_by_id) VALUES ($1, $2, $3, $4, 3, 'LINE', '[[0,0],[1,1]]', $5)`, [s.tenantId, s.classId, sessionId, L.s2, U.teacherA]),
    ).rejects.toThrow(/not in this lesson/);
  });

  it("a removed student is no longer marked", async () => {
    const { sessionId, s1 } = await halaqa();
    await removeParticipant(db, await as(U.adminA), { participantId: s1.participantId }, When(3));
    await expect(addQuranMark(db, await as(U.teacherA), { sessionId, studentProfileId: L.s1, page: 3, ...line }, When(4))).rejects.toBeInstanceOf(AuthorizationError);
  });
});

describe("the halaqa view", () => {
  it("the teacher sees every student's card; a student sees only themself and their own marks", async () => {
    const { sessionId, x } = await halaqa();
    await setMyQuranPage(db, await as(U.studentX), { sessionId, page: 3 }, When(3));
    await addQuranMark(db, await as(U.teacherA), { sessionId, studentProfileId: U.studentX, page: 3, ...line }, When(3));
    await grantMic(db, await as(U.teacherA), { participantId: x.participantId }, When(4));

    const teacher = await halaqaView(db, await as(U.teacherA), sessionId);
    expect(teacher.role).toBe("teacher");
    if (teacher.role === "teacher") {
      expect(teacher.canMark).toBe(true);
      expect(teacher.students.map((s) => [s.profileId, s.page, s.present, s.micGranted, s.mistakes])).toEqual([
        [U.studentX, 3, true, true, 1],
        [L.s1, null, true, false, 0],
      ]);
    }
    const admin = await halaqaView(db, await as(U.adminA), sessionId);
    expect(admin.role === "teacher" && admin.canMark).toBe(false);

    const mine = await halaqaView(db, await as(U.studentX), sessionId);
    expect(mine).toMatchObject({ role: "student", page: 3, micGranted: true, marks: [{ page: 3, shape: "LINE" }] });
    const other = await halaqaView(db, await as(L.s1), sessionId);
    expect(other).toMatchObject({ role: "student", page: null, micGranted: false, marks: [] });
    expect(JSON.stringify(other)).not.toContain(U.studentX);
    await expect(halaqaView(db, await as(U.parentActive), sessionId)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(halaqaView(db, await as(L.s2), sessionId)).rejects.toBeInstanceOf(AuthorizationError);
  });
});

describe("Realtime Authorization rule app.live_quran_access (qm:<session>:<student>)", () => {
  const access = (userId: string, topic: string, write: boolean) =>
    asUser(pg, userId, async (tx) => (await tx.query<{ ok: boolean }>("SELECT app.live_quran_access($1, $2) AS ok", [topic, write])).rows[0].ok);

  it("that student receives; teaching roles receive and send; nobody else", async () => {
    const { sessionId } = await halaqa();
    const topic = markTopic(sessionId, U.studentX);
    expect(await access(U.studentX, topic, false)).toBe(true);
    expect(await access(U.studentX, topic, true)).toBe(false);
    expect(await access(U.teacherA, topic, false)).toBe(true);
    expect(await access(U.teacherA, topic, true)).toBe(true);
    expect(await access(L.s1, topic, false)).toBe(false); // a classmate
    expect(await access(U.adminA, topic, false)).toBe(false);
    expect(await access(U.parentActive, topic, false)).toBe(false);
    expect(await access(U.studentX, `qm:${sessionId}`, false)).toBe(false);
    expect(await access(U.studentX, `wb:${sessionId}`, false)).toBe(false);
    await endSession(db, await as(U.teacherA), { sessionId }, When(10));
    expect(await access(U.teacherA, topic, false)).toBe(false);
  });

  it("is closed for a lesson of a GENERAL class, and the marks table is server-only", async () => {
    const classId = await classWithStudents(db);
    const sessionId = await startAdHocSession(db, await as(U.teacherA), { classId }, When(1));
    await joinSession(db, await as(U.teacherA), { sessionId }, When(1));
    expect(await access(U.teacherA, markTopic(sessionId, U.studentX), false)).toBe(false);
    await expect(asUser(pg, U.teacherA, (tx) => tx.query("SELECT * FROM public.quran_marks"))).rejects.toThrow(/permission denied/);
  });
});

describe("pure rules", () => {
  it("more than three mistakes on a page recommends repeating it", () => {
    expect([0, 3, 4].map(repeatRecommended)).toEqual([false, false, true]);
  });

  it("a drag becomes a mark only when it has some size; points stay inside the page", () => {
    expect(markFromDrag("LINE", [0.2, 0.2], [0.201, 0.2])).toBeNull();
    expect(markFromDrag("LINE", [0.2, 0.2], [1.4, 0.2])).toEqual([[0.2, 0.2], [1, 0.2]]);
    expect(markFromDrag("CIRCLE", [0.2, 0.2], [0.3, 0.2])).toBeNull();
    expect(markFromDrag("CIRCLE", [0.2, 0.2], [0.3, 0.25])).toEqual([[0.2, 0.2], [0.3, 0.25]]);
  });
});

describe("every teacher's own halaqa (A172)", () => {
  it("is made once, led by the teacher, and only for an active teacher of that Markaz", async () => {
    const a = await ensureTeacherHalaqa(db, T.A, U.teacherA, at(0));
    expect(a).not.toBeNull();
    expect(await ensureTeacherHalaqa(db, T.A, U.teacherA, at(1))).toBe(a);
    const [x, y] = await Promise.all([ensureTeacherHalaqa(db, T.A, L.teacherA3, at(0)), ensureTeacherHalaqa(db, T.A, L.teacherA3, at(0))]);
    expect(x).toBe(y);
    const cls = await db.class.findUniqueOrThrow({ where: { id: a! }, select: { kind: true, subject: true, teachers: { select: { teacherProfileId: true, role: true } } } });
    expect(cls).toMatchObject({ kind: "QURAN", subject: "quran", teachers: [{ teacherProfileId: U.teacherA, role: "PRIMARY" }] });
    await endMembership(pg, T.A, L.departedTeacher, "TEACHER");
    expect(await ensureTeacherHalaqa(db, T.A, L.departedTeacher, at(0))).toBeNull(); // membership ended
    expect(await ensureTeacherHalaqa(db, T.A, L.teacherB, at(0))).toBeNull(); // teacher of another Markaz
    expect(await ensureTeacherHalaqa(db, T.A, U.studentX, at(0))).toBeNull();
  });

  it("the administrator's courses page makes one for every active teacher; nobody else can", async () => {
    await ensureMarkazHalaqas(db, await as(U.teacherA), T.A, at(0)); // a teacher: nothing
    expect(await db.class.count({ where: { tenantId: T.A, kind: "QURAN" } })).toBe(0);
    await ensureMarkazHalaqas(db, await as(U.adminA), T.A, at(0));
    const teachers = await db.membership.count({ where: { tenantId: T.A, role: "TEACHER", status: "ACTIVE" } });
    expect(await db.class.count({ where: { tenantId: T.A, kind: "QURAN" } })).toBe(teachers);
  });

  it("the teacher's Live page lists their halaqa with the students the administrator assigned", async () => {
    const [mine] = await myHalaqas(db, await as(U.teacherA), at(0));
    expect(mine).toMatchObject({ tenantId: T.A, students: 0, liveSessionId: null });
    await enrollStudent(db, await as(U.adminA), { classId: mine.classId, studentProfileId: U.studentX }, When(0));
    const sessionId = await startAdHocSession(db, await as(U.teacherA), { classId: mine.classId }, When(1));
    const [again] = await myHalaqas(db, await as(U.teacherA), at(2));
    expect(again).toMatchObject({ classId: mine.classId, students: 1, liveSessionId: sessionId });
    expect(await myHalaqas(db, await as(U.studentX), at(2))).toEqual([]);
  });

  it("the Markaz page knows who is in each course: the administrator for all, a teacher for theirs, never a student", async () => {
    const q = await quranClass();
    const all = await courseEnrollees(db, await as(U.adminA), T.A);
    expect(all[q].map((e) => e.studentProfileId).sort()).toEqual([U.studentX, L.s1].sort());
    expect(Object.keys(await courseEnrollees(db, await as(L.teacherA3), T.A))).not.toContain(q);
    await expect(courseEnrollees(db, await as(U.studentX), T.A)).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("subjects read in the reader's language; typed ones stay as typed", () => {
    const labels = { quran: "Qur'ani", tajwid: "Tajwidi", hifdh: "Hifdh", arabic: "Lugha", nahw: "Nahwu", sarf: "Sarfu", balagha: "Balagha", arudh: "ʿArudh", adab: "Adabu", fiqh: "Fiqhi", aqidah: "Tauhidi", hadith: "Hadithi", tafsir: "Tafsiri", sirah: "Sira", akhlaq: "Akhlaq" };
    expect(subjectLabel("nahw", labels)).toBe("Nahwu");
    expect(subjectLabel("Mantiq", labels)).toBe("Mantiq");
    expect(subjectLabel(null, labels)).toBeNull();
    expect(courseTitle({ name: "Durusul Lugha 1", subject: "arabic" }, labels)).toBe("Lugha · Durusul Lugha 1");
    expect(courseTitle({ name: "Mazoezi", subject: null }, labels)).toBe("Mazoezi");
  });
});
