import type { PrismaClient } from "@/generated/prisma/client";
import { canCreateSession, canViewClassAsStaff, studentHasClassAccess } from "@/server/authz/live-class";
import type { Actor } from "@/server/authz/policy";
import { listMyTenants } from "@/server/data/tenants";
import { enrollmentAccess, loadClassContext } from "./class-context";
import { listClasses } from "./classes";
import { lessonBooksNow, type LessonBookNow } from "./lesson-materials";

/**
 * The "Live" page (owner request 2026-11-29): every lesson going on now that this person may
 * enter, across all their Markaz, and — for teachers — the classes they may start a lesson in.
 * Read-only; joining and starting still go through the session services, which re-check.
 *
 * A class is listed for a person by the same rules as its class page: staff of the class (its
 * teachers, the Markaz Admin) or a student with current access (A120). Classes come from
 * listClasses, which already narrows by role.
 */
export type LiveNow = {
  sessionId: string;
  classId: string;
  className: string;
  /** A172: the course's subject (a list key or typed text). */
  subject: string | null;
  tenantId: string;
  tenantName: string;
  title: string | null;
  startedAt: Date | null;
  recording: boolean;
  /** The Markaz time zone, for showing the start time (display only, A131). */
  timezone: string | null;
  /** A164: the book the lesson is in and the page (titles only, never a picture). */
  book: LessonBookNow | null;
};
export type StartableClass = { classId: string; className: string; subject: string | null; kind: "GENERAL" | "QURAN"; tenantId: string; tenantName: string; timezone: string | null };

export async function getLiveHub(db: PrismaClient, actor: Actor, now: Date = new Date()): Promise<{ live: LiveNow[]; startable: StartableClass[] }> {
  const tenants = (await listMyTenants(db, actor)).filter((t) => t.roles.some((r) => r === "STUDENT" || r === "TEACHER" || r === "MARKAZ_ADMIN"));
  const live: LiveNow[] = [];
  const startable: StartableClass[] = [];

  for (const t of tenants) {
    const classes = (await listClasses(db, actor, t.id)).filter((c) => c.status === "ACTIVE");
    if (classes.length === 0) continue;
    const tz = await db.tenant.findUnique({ where: { id: t.id }, select: { timezone: true } });
    const sessions = await db.liveSession.findMany({
      where: { classId: { in: classes.map((c) => c.id) }, status: "LIVE" },
      select: { id: true, classId: true, title: true, actualStartAt: true, recordingEnabled: true, materialId: true },
      orderBy: { actualStartAt: "desc" },
    });
    const books = await lessonBooksNow(db, sessions);
    for (const c of classes) {
      const ctx = await loadClassContext(db, c.id);
      const staff = canViewClassAsStaff(actor, ctx);
      const reader = staff || studentHasClassAccess(actor, ctx, await enrollmentAccess(db, c.id, actor.profileId, now));
      if (reader) {
        for (const s of sessions.filter((x) => x.classId === c.id)) {
          live.push({ sessionId: s.id, classId: c.id, className: c.name, subject: c.subject, tenantId: t.id, tenantName: t.name, title: s.title, startedAt: s.actualStartAt, recording: s.recordingEnabled, timezone: tz?.timezone ?? null, book: books.get(s.id) ?? null });
        }
      }
      if (canCreateSession(actor, ctx)) {
        startable.push({ classId: c.id, className: c.name, subject: c.subject, kind: c.kind, tenantId: t.id, tenantName: t.name, timezone: tz?.timezone ?? null });
      }
    }
  }
  return { live, startable };
}
