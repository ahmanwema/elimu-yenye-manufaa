import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { MUSHAF_PAGES } from "@/lib/quran-layout";
import { REPEAT_PAGE_AFTER, repeatRecommended, type HalaqaMark, type HalaqaStudent, type HalaqaView } from "@/lib/quran-halaqa";
import { canAuthorWhiteboard, canOperateParticipants, canViewClassAsStaff, classRelation } from "@/server/authz/live-class";
import { AuthorizationError, hasActiveRole, isValidId, parentMaySee, type Actor } from "@/server/authz/policy";
import { recordAudit } from "./audit";
import { hasActiveMembership, loadSessionContext } from "./class-context";
import { DomainError } from "./errors";
import { canOpenQuranPage } from "./quran";

/**
 * The live Qur'an halaqa (A171). A lesson of a QURAN class: every student opens their own Mus-haf
 * page, the teacher sees one card per student and attends to one at a time (the existing one-student
 * mic grant: everyone hears the reader), and marks mistakes on that student's page.
 *
 * Privacy (A165): a student's page and marks are never given to another student. The marks are
 * read by that student, the class's teachers (and the lesson's substitute), the Markaz Admin and the
 * student's guardian (ACTIVE link). Every table here is server-only; this module is the only door.
 */

export { REPEAT_PAGE_AFTER, repeatRecommended };
export type { HalaqaMark, HalaqaStudent, HalaqaView };

type Options = { now?: Date };

const pageSchema = z.coerce.number().int().min(1).max(MUSHAF_PAGES);
const coord = z.number().finite().min(0).max(1);
const round = (n: number) => Math.round(n * 10_000) / 10_000;

/** A QURAN lesson, with its authorization context. Any other lesson is refused the same way. */
async function loadHalaqa(db: PrismaClient, sessionId: unknown) {
  const loaded = await loadSessionContext(db, sessionId);
  if (loaded.session.class.kind !== "QURAN") throw new DomainError("invalid_state");
  return loaded;
}

const teaching = (actor: Actor, ctx: Parameters<typeof canAuthorWhiteboard>[1]) => canAuthorWhiteboard(actor, ctx);

/** A student in the lesson (not removed). */
async function studentOf(db: PrismaClient, sessionId: string, where: { id?: string; profileId?: string }) {
  const p = await db.liveSessionParticipant.findFirst({
    where: { sessionId, role: "STUDENT", removedAt: null, ...where },
    select: { id: true, profileId: true, admission: true },
  });
  if (!p) throw new AuthorizationError();
  return p;
}

/** The student opens a page (only one they may read: the juz sign-off gate, A169). */
export async function setMyQuranPage(db: PrismaClient, actor: Actor, input: unknown, options: Options = {}) {
  const parsed = z.object({ sessionId: z.uuid(), page: pageSchema }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const { session } = await loadHalaqa(db, parsed.data.sessionId);
  const me = await studentOf(db, session.id, { profileId: actor.profileId });
  if (me.admission !== "ADMITTED") throw new AuthorizationError();
  if (session.status !== "LIVE") throw new DomainError("invalid_state");
  if (!(await canOpenQuranPage(db, actor, parsed.data.page))) throw new DomainError("invalid_state");
  await db.liveSessionParticipant.update({ where: { id: me.id }, data: { quranPage: parsed.data.page, quranPageAt: options.now ?? new Date() } });
  return { page: parsed.data.page };
}

/** A teaching role turns the page of the student they attend to (a page open to students only). */
export async function turnStudentPage(db: PrismaClient, actor: Actor, input: unknown, options: Options = {}) {
  const parsed = z.object({ participantId: z.uuid(), page: pageSchema }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const row = await db.liveSessionParticipant.findUnique({ where: { id: parsed.data.participantId }, select: { sessionId: true } });
  if (!row) throw new AuthorizationError();
  const { session, ctx } = await loadHalaqa(db, row.sessionId);
  if (!teaching(actor, ctx)) throw new AuthorizationError();
  if (session.status !== "LIVE") throw new DomainError("invalid_state");
  const p = await studentOf(db, session.id, { id: parsed.data.participantId });
  if (!(await canOpenQuranPage(db, null, parsed.data.page))) throw new DomainError("invalid_state");
  await db.liveSessionParticipant.update({ where: { id: p.id }, data: { quranPage: parsed.data.page, quranPageAt: options.now ?? new Date() } });
  return { profileId: p.profileId, page: parsed.data.page };
}

const markSchema = z.object({
  sessionId: z.uuid(),
  studentProfileId: z.uuid(),
  page: pageSchema,
  shape: z.enum(["LINE", "CIRCLE"]),
  points: z.tuple([z.tuple([coord, coord]), z.tuple([coord, coord])]),
});

/** A teaching role marks one mistake on a student's page, while the lesson is live. */
export async function addQuranMark(db: PrismaClient, actor: Actor, input: unknown, options: Options = {}): Promise<HalaqaMark> {
  const parsed = markSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const d = parsed.data;
  const { session, ctx } = await loadHalaqa(db, d.sessionId);
  if (!teaching(actor, ctx)) throw new AuthorizationError();
  if (session.status !== "LIVE") throw new DomainError("invalid_state");
  await studentOf(db, session.id, { profileId: d.studentProfileId });
  const [[ax, ay], [bx, by]] = d.points;
  const points: HalaqaMark["points"] = [[round(ax), round(ay)], [round(bx), round(by)]];
  const row = await db.quranMark.create({
    data: {
      tenantId: session.tenantId,
      classId: session.classId,
      sessionId: session.id,
      studentProfileId: d.studentProfileId,
      page: d.page,
      shape: d.shape,
      points,
      createdById: actor.profileId,
      createdAt: options.now ?? new Date(),
    },
    select: { id: true, page: true, shape: true },
  });
  return { id: row.id, page: row.page, shape: row.shape, points };
}

/** A teaching role removes a mark (kept as history, no longer counted), while the lesson is live. */
export async function removeQuranMark(db: PrismaClient, actor: Actor, input: unknown, options: Options = {}) {
  const parsed = z.object({ markId: z.uuid() }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const mark = await db.quranMark.findUnique({ where: { id: parsed.data.markId }, select: { id: true, sessionId: true, studentProfileId: true, page: true } });
  if (!mark) throw new AuthorizationError();
  const { session, ctx } = await loadHalaqa(db, mark.sessionId);
  if (!teaching(actor, ctx)) throw new AuthorizationError();
  if (session.status !== "LIVE") throw new DomainError("invalid_state");
  const { count } = await db.quranMark.updateMany({ where: { id: mark.id, deletedAt: null }, data: { deletedAt: options.now ?? new Date(), deletedById: actor.profileId } });
  if (count !== 1) throw new DomainError("conflict");
  return { studentProfileId: mark.studentProfileId, page: mark.page };
}

/**
 * May this person read this student's marks of this lesson? The student; the class's teachers and
 * the lesson's substitute; the Markaz Admin; the student's guardian (ACTIVE link). Never another student.
 */
function mayReadMarks(actor: Actor, ctx: Parameters<typeof classRelation>[1], studentProfileId: string): boolean {
  if (actor.profileId === studentProfileId) return true;
  if (canViewClassAsStaff(actor, ctx) || classRelation(actor, ctx).substitute) return true;
  return parentMaySee(actor, studentProfileId, "progress");
}

const markRow = { id: true, page: true, shape: true, points: true } as const;
const toMark = (r: { id: string; page: number; shape: "LINE" | "CIRCLE"; points: unknown }): HalaqaMark => ({ id: r.id, page: r.page, shape: r.shape, points: r.points as HalaqaMark["points"] });

/** One student's marks on one page of one lesson (not removed), oldest first. */
export async function listQuranMarks(db: PrismaClient, actor: Actor, input: unknown): Promise<HalaqaMark[]> {
  const parsed = z.object({ sessionId: z.uuid(), studentProfileId: z.uuid(), page: pageSchema }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const { session, ctx } = await loadHalaqa(db, parsed.data.sessionId);
  if (!mayReadMarks(actor, ctx, parsed.data.studentProfileId)) throw new AuthorizationError();
  const rows = await db.quranMark.findMany({
    where: { sessionId: session.id, studentProfileId: parsed.data.studentProfileId, page: parsed.data.page, deletedAt: null },
    select: markRow,
    orderBy: { createdAt: "asc" },
  });
  return rows.map(toMark);
}

/**
 * What one browser of the lesson needs now, by who asks:
 * - a teaching role or the Markaz Admin: every student (name, page, present, hand, mic, mistakes on that page);
 * - a student: only themself, with their marks on the page they have open.
 * Anyone else: refused. Polled by the halaqa screen (and asked again on a Realtime nudge).
 */
export async function halaqaView(db: PrismaClient, actor: Actor, sessionId: unknown): Promise<HalaqaView> {
  if (!isValidId(sessionId)) throw new AuthorizationError();
  const { session, ctx } = await loadHalaqa(db, sessionId);
  const live = session.status === "LIVE";

  if (canOperateParticipants(actor, ctx)) {
    const rows = await db.liveSessionParticipant.findMany({
      where: { sessionId: session.id, role: "STUDENT", removedAt: null },
      select: {
        id: true,
        profileId: true,
        admission: true,
        quranPage: true,
        handRaisedAt: true,
        micGrantedAt: true,
        firstJoinedAt: true,
        profile: { select: { displayName: true } },
        _count: { select: { connections: { where: { disconnectedAt: null } } } },
      },
      orderBy: [{ firstJoinedAt: "asc" }, { id: "asc" }],
    });
    const counts = await db.quranMark.groupBy({ by: ["studentProfileId", "page"], where: { sessionId: session.id, deletedAt: null }, _count: { _all: true } });
    const countOf = (profileId: string, page: number | null) => (page === null ? 0 : (counts.find((c) => c.studentProfileId === profileId && c.page === page)?._count._all ?? 0));
    const students: HalaqaStudent[] = rows.map((r) => ({
      participantId: r.id,
      profileId: r.profileId,
      name: r.profile.displayName,
      page: r.quranPage,
      present: r._count.connections > 0,
      admitted: r.admission === "ADMITTED",
      handRaised: r.handRaisedAt !== null,
      micGranted: r.micGrantedAt !== null,
      mistakes: countOf(r.profileId, r.quranPage),
    }));
    return { role: "teacher", live, canMark: teaching(actor, ctx), students };
  }

  const me = await db.liveSessionParticipant.findUnique({
    where: { sessionId_profileId: { sessionId: session.id, profileId: actor.profileId } },
    select: { id: true, role: true, removedAt: true, quranPage: true, micGrantedAt: true, handRaisedAt: true },
  });
  if (!me || me.role !== "STUDENT" || me.removedAt) throw new AuthorizationError();
  const marks = me.quranPage === null
    ? []
    : (await db.quranMark.findMany({ where: { sessionId: session.id, studentProfileId: actor.profileId, page: me.quranPage, deletedAt: null }, select: markRow, orderBy: { createdAt: "asc" } })).map(toMark);
  return { role: "student", live, participantId: me.id, page: me.quranPage, micGranted: me.micGrantedAt !== null, handRaised: me.handRaisedAt !== null, marks };
}

// --- Every teacher's own halaqa (A172) -------------------------------------------------------------

/**
 * Qur'an is taught everywhere: every ACTIVE teacher of a Markaz has one Qur'an halaqa, a QURAN
 * course they lead as Primary Teacher, made the first time it is needed (no administrator creates
 * it). The Markaz Administrator then assigns the teacher's Qur'an students to it (enrollment, as for
 * any course). Returns its id. Serialized per teacher and Markaz, so two requests never make two.
 */
export async function ensureTeacherHalaqa(db: PrismaClient, tenantId: string, teacherProfileId: string, now: Date = new Date()): Promise<string | null> {
  const find = (tx: Pick<PrismaClient, "class">) =>
    tx.class.findFirst({
      where: { tenantId, kind: "QURAN", status: "ACTIVE", teachers: { some: { teacherProfileId, role: "PRIMARY", endedAt: null } } },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
  const found = await find(db);
  if (found) return found.id;
  if (!(await hasActiveMembership(db, tenantId, teacherProfileId, "TEACHER"))) return null;
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`quran-halaqa:${tenantId}:${teacherProfileId}`}))`;
    const again = await find(tx);
    if (again) return again.id;
    // Shown as "Qur'an · <teacher>" (subject "quran" + the teacher's name as the course's name).
    const teacher = await tx.profile.findUnique({ where: { id: teacherProfileId }, select: { displayName: true } });
    const created = await tx.class.create({
      data: { tenantId, name: teacher?.displayName?.trim() || "Qur'an", subject: "quran", kind: "QURAN", createdById: teacherProfileId, createdAt: now, updatedAt: now },
      select: { id: true },
    });
    await tx.classTeacherAssignment.create({ data: { tenantId, classId: created.id, teacherProfileId, role: "PRIMARY", assignedById: teacherProfileId, assignedAt: now } });
    await recordAudit(tx, { actorId: null, tenantId, action: "CLASS_CREATED", targetType: "CLASS", targetId: created.id, metadata: { quranHalaqa: true, teacherProfileId }, now });
    return created.id;
  });
}

/** The halaqas of every active teacher of a Markaz: for its administrator (the courses page). */
export async function ensureMarkazHalaqas(db: PrismaClient, actor: Actor, tenantId: string, now: Date = new Date()) {
  if (!isValidId(tenantId) || !hasActiveRole(actor, tenantId, "MARKAZ_ADMIN")) return;
  const teachers = await db.membership.findMany({ where: { tenantId, role: "TEACHER", status: "ACTIVE" }, select: { profileId: true } });
  for (const t of teachers) await ensureTeacherHalaqa(db, tenantId, t.profileId, now);
}

/** The caller's own halaqas, one per Markaz where they teach: for the Live page. */
export async function myHalaqas(db: PrismaClient, actor: Actor, now: Date = new Date()) {
  const tenants = [...new Set(actor.memberships.filter((m) => m.role === "TEACHER" && m.status === "ACTIVE").map((m) => m.tenantId))];
  const out: { classId: string; tenantId: string; tenantName: string; timezone: string | null; students: number; liveSessionId: string | null }[] = [];
  for (const tenantId of tenants) {
    const classId = await ensureTeacherHalaqa(db, tenantId, actor.profileId, now);
    if (!classId) continue;
    const [tenant, students, live] = await Promise.all([
      db.tenant.findUnique({ where: { id: tenantId }, select: { name: true, timezone: true } }),
      db.classEnrollment.count({ where: { classId, status: { in: ["ACTIVE", "GRACE"] } } }),
      db.liveSession.findFirst({ where: { classId, status: "LIVE" }, select: { id: true } }),
    ]);
    out.push({ classId, tenantId, tenantName: tenant?.name ?? "", timezone: tenant?.timezone ?? null, students, liveSessionId: live?.id ?? null });
  }
  return out;
}
