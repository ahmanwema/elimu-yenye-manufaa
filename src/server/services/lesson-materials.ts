import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { canCreateSession, canStartOrEndSession, canViewClassAsStaff, liveParticipantRole, studentHasClassAccess } from "@/server/authz/live-class";
import { AuthorizationError, type Actor } from "@/server/authz/policy";
import {
  LESSON_MATERIAL_BUCKET,
  LESSON_MATERIAL_PAGE_MIME_TYPES,
  MAX_LESSON_MATERIAL_PAGE_BYTES,
  newLessonMaterialPageObjectKey,
  type ObjectStorage,
} from "@/server/storage/object-storage";
import { enrollmentAccess, loadClassContext, loadSessionContext } from "./class-context";
import { DomainError } from "./errors";

/**
 * Lesson preparation (owner request 2026-11-29, A163).
 *
 * A class's teachers (and its Markaz Admin) prepare books (PDF) and notes (pictures) before the
 * lesson. The teacher's browser turns each page into one picture and uploads it through a
 * short-lived signed URL into the PRIVATE lesson-materials bucket; the server checks what was
 * stored before a page counts. In a lesson a teaching role shows a page on the board (a PAGE row
 * with material_page_id, see whiteboard.ts), so:
 * - students see ONLY the pages shown to them, in that lesson and its replay, never the file;
 * - "where we stopped" is the last page shown, read from the board rows (no separate bookmark).
 */

export const MAX_MATERIAL_PAGES = 300;
/** Active (not removed) materials of one class. Engineering default. */
export const MAX_MATERIALS_PER_CLASS = 100;
/** Pages reserved or finished in one call. */
export const MATERIAL_PAGE_BATCH = 10;
/** A page picture link; the image route signs a fresh one on every request. */
export const MATERIAL_PAGE_URL_TTL_SECONDS = 300;

const createSchema = z.object({
  classId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  sourceKind: z.enum(["PDF", "IMAGES"]),
  pageCount: z.number().int().min(1).max(MAX_MATERIAL_PAGES),
});

/** A class's materials may be prepared by those who plan its lessons: its teachers, the Markaz Admin. */
export async function createLessonMaterial(db: PrismaClient, actor: Actor, input: unknown) {
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const cls = await loadClassContext(db, parsed.data.classId);
  if (!canCreateSession(actor, cls)) throw new AuthorizationError();
  if (cls.status !== "ACTIVE") throw new DomainError("invalid_state");
  const count = await db.lessonMaterial.count({ where: { classId: cls.id, archivedAt: null } });
  if (count >= MAX_MATERIALS_PER_CLASS) throw new DomainError("limit_exceeded");
  const { id } = await db.lessonMaterial.create({
    data: { tenantId: cls.tenantId, classId: cls.id, title: parsed.data.title, sourceKind: parsed.data.sourceKind, pageCount: parsed.data.pageCount, createdById: actor.profileId },
    select: { id: true },
  });
  return { materialId: id };
}

async function loadManagedMaterial(db: PrismaClient, actor: Actor, materialId: unknown) {
  const id = z.uuid().safeParse(materialId);
  if (!id.success) throw new AuthorizationError();
  const m = await db.lessonMaterial.findUnique({ where: { id: id.data }, select: { id: true, tenantId: true, classId: true, pageCount: true, readyAt: true, archivedAt: true } });
  if (!m) throw new AuthorizationError();
  const cls = await loadClassContext(db, m.classId);
  if (!canCreateSession(actor, cls)) throw new AuthorizationError();
  if (m.archivedAt) throw new DomainError("invalid_state");
  return m;
}

const reserveSchema = z.object({
  materialId: z.uuid(),
  pages: z
    .array(
      z.object({
        pageNo: z.number().int().min(1).max(MAX_MATERIAL_PAGES),
        mimeType: z.enum(LESSON_MATERIAL_PAGE_MIME_TYPES),
        width: z.number().int().min(1).max(4096),
        height: z.number().int().min(1).max(8192),
      }),
    )
    .min(1)
    .max(MATERIAL_PAGE_BATCH),
});

/**
 * The browser is about to upload these pages: reserve each and hand out a signed upload URL. A
 * page already counted is skipped; a page reserved before but never finished gets a new key (the
 * old object, if any, is removed), so an interrupted upload can simply be retried.
 */
export async function reserveMaterialPages(db: PrismaClient, storage: ObjectStorage, actor: Actor, input: unknown) {
  const parsed = reserveSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const m = await loadManagedMaterial(db, actor, parsed.data.materialId);
  if (m.readyAt) throw new DomainError("invalid_state");
  const out: { pageNo: number; uploadUrl: string }[] = [];
  for (const p of parsed.data.pages) {
    if (p.pageNo > m.pageCount) throw new DomainError("invalid_input");
    const existing = await db.lessonMaterialPage.findUnique({
      where: { materialId_pageNo: { materialId: m.id, pageNo: p.pageNo } },
      select: { id: true, finalizedAt: true, storageObjectKey: true },
    });
    if (existing?.finalizedAt) continue;
    const key = newLessonMaterialPageObjectKey();
    const data = { mimeType: p.mimeType, width: p.width, height: p.height, storageObjectKey: key };
    if (existing) {
      await storage.deleteObject(LESSON_MATERIAL_BUCKET, existing.storageObjectKey);
      await db.lessonMaterialPage.update({ where: { id: existing.id }, data });
    } else {
      await db.lessonMaterialPage.create({ data: { tenantId: m.tenantId, classId: m.classId, materialId: m.id, pageNo: p.pageNo, ...data } });
    }
    const { url } = await storage.createSignedUploadUrl(LESSON_MATERIAL_BUCKET, key);
    out.push({ pageNo: p.pageNo, uploadUrl: url });
  }
  return out;
}

/**
 * These pages were uploaded: check what is really stored, then count them. When every page has
 * arrived the material becomes ready to use. Idempotent.
 */
export async function finishMaterialPages(db: PrismaClient, storage: ObjectStorage, actor: Actor, input: unknown, now: Date = new Date()) {
  const parsed = z
    .object({ materialId: z.uuid(), pageNos: z.array(z.number().int().min(1).max(MAX_MATERIAL_PAGES)).min(1).max(MATERIAL_PAGE_BATCH) })
    .safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const m = await loadManagedMaterial(db, actor, parsed.data.materialId);
  const pages = await db.lessonMaterialPage.findMany({
    where: { materialId: m.id, pageNo: { in: parsed.data.pageNos } },
    select: { id: true, finalizedAt: true, storageObjectKey: true },
  });
  if (pages.length !== new Set(parsed.data.pageNos).size) throw new DomainError("invalid_input");
  for (const p of pages) {
    if (p.finalizedAt) continue;
    const stat = await storage.statObject(LESSON_MATERIAL_BUCKET, p.storageObjectKey);
    if (!stat.exists || stat.byteSize <= 0 || stat.byteSize > MAX_LESSON_MATERIAL_PAGE_BYTES) throw new DomainError("invalid_media");
    await db.lessonMaterialPage.update({ where: { id: p.id }, data: { finalizedAt: now, byteSize: stat.byteSize } });
  }
  const done = await db.lessonMaterialPage.count({ where: { materialId: m.id, finalizedAt: { not: null } } });
  const ready = done >= m.pageCount;
  if (ready && !m.readyAt) await db.lessonMaterial.update({ where: { id: m.id }, data: { readyAt: now } });
  return { done, ready };
}

/** Takes a material out of the class's list. Its pages stay, so earlier boards and replays keep them. */
export async function archiveLessonMaterial(db: PrismaClient, actor: Actor, input: unknown, now: Date = new Date()) {
  const parsed = z.object({ materialId: z.uuid() }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const m = await loadManagedMaterial(db, actor, parsed.data.materialId);
  await db.lessonMaterial.update({ where: { id: m.id }, data: { archivedAt: now } });
}

export type MaterialStop = { sessionId: string; at: Date; firstPage: number; lastPage: number; pages: number };
export type MaterialProgress = { lastPage: number | null; lastShownAt: Date | null; sessions: MaterialStop[] };

/**
 * Where the class stopped in each material, from the board rows: the last page shown, and per
 * lesson the first and last page and how many different pages it showed (most recent first).
 */
export async function materialProgress(db: PrismaClient, materialIds: string[]): Promise<Map<string, MaterialProgress>> {
  const out = new Map<string, MaterialProgress>(materialIds.map((id) => [id, { lastPage: null, lastShownAt: null, sessions: [] }]));
  if (materialIds.length === 0) return out;
  const rows = await db.liveWhiteboardStroke.findMany({
    where: { materialPage: { materialId: { in: materialIds } } },
    orderBy: [{ createdAt: "asc" }, { seq: "asc" }],
    select: { sessionId: true, createdAt: true, materialPage: { select: { materialId: true, pageNo: true } } },
  });
  const bySession = new Map<string, Map<string, MaterialStop & { seen: Set<number> }>>();
  for (const r of rows) {
    if (!r.materialPage) continue;
    const { materialId, pageNo } = r.materialPage;
    const p = out.get(materialId)!;
    p.lastPage = pageNo;
    p.lastShownAt = r.createdAt;
    let sessions = bySession.get(materialId);
    if (!sessions) bySession.set(materialId, (sessions = new Map()));
    let s = sessions.get(r.sessionId);
    if (!s) sessions.set(r.sessionId, (s = { sessionId: r.sessionId, at: r.createdAt, firstPage: pageNo, lastPage: pageNo, pages: 0, seen: new Set() }));
    s.at = r.createdAt;
    s.lastPage = pageNo;
    s.seen.add(pageNo);
    s.pages = s.seen.size;
  }
  for (const [materialId, sessions] of bySession) {
    out.get(materialId)!.sessions = [...sessions.values()]
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .map((s) => ({ sessionId: s.sessionId, at: s.at, firstPage: s.firstPage, lastPage: s.lastPage, pages: s.pages }));
  }
  return out;
}

export type ClassMaterial = {
  id: string;
  title: string;
  sourceKind: string;
  pageCount: number;
  pagesUploaded: number;
  ready: boolean;
  createdAt: Date;
  progress: MaterialProgress;
};

/** The "Preparation" list of a class: its materials, how far each upload got, and where the class stopped. */
export async function listClassMaterials(db: PrismaClient, actor: Actor, classId: unknown): Promise<ClassMaterial[]> {
  const cls = await loadClassContext(db, classId);
  if (!canCreateSession(actor, cls)) throw new AuthorizationError();
  const rows = await db.lessonMaterial.findMany({
    where: { classId: cls.id, archivedAt: null },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      title: true,
      sourceKind: true,
      pageCount: true,
      readyAt: true,
      createdAt: true,
      _count: { select: { pages: { where: { finalizedAt: { not: null } } } } },
    },
  });
  const progress = await materialProgress(db, rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    sourceKind: r.sourceKind,
    pageCount: r.pageCount,
    pagesUploaded: r._count.pages,
    ready: r.readyAt !== null,
    createdAt: r.createdAt,
    progress: progress.get(r.id)!,
  }));
}

export type MaterialPageInfo = { id: string; pageNo: number; width: number; height: number };
export type SessionMaterial = { id: string; title: string; pageCount: number; resumePage: number; pages: MaterialPageInfo[] };

/**
 * For a teaching role in a lesson: the class's ready materials with their pages, each opened at
 * the page the class last stopped on. Same authority as starting the lesson (so a substitute too).
 */
export async function sessionMaterials(db: PrismaClient, actor: Actor, sessionId: unknown): Promise<SessionMaterial[]> {
  const { session, ctx } = await loadSessionContext(db, sessionId);
  if (!canStartOrEndSession(actor, ctx)) throw new AuthorizationError();
  const rows = await db.lessonMaterial.findMany({
    where: { classId: session.classId, archivedAt: null, readyAt: { not: null } },
    orderBy: { createdAt: "desc" },
    select: { id: true, title: true, pageCount: true, pages: { orderBy: { pageNo: "asc" }, select: { id: true, pageNo: true, width: true, height: true } } },
  });
  const progress = await materialProgress(db, rows.map((r) => r.id));
  return rows.map((r) => ({ id: r.id, title: r.title, pageCount: r.pageCount, resumePage: progress.get(r.id)?.lastPage ?? 1, pages: r.pages }));
}

export type BoardMaterialPage = MaterialPageInfo & { materialId: string; title: string; pageCount: number };

/**
 * Pages of prepared materials shown on this lesson's board. Callers authorize first (the same
 * people who may see the board).
 */
export async function boardMaterialPages(db: PrismaClient, sessionId: string): Promise<BoardMaterialPage[]> {
  const rows = await db.lessonMaterialPage.findMany({
    where: { shownOn: { some: { sessionId } } },
    select: { id: true, pageNo: true, width: true, height: true, materialId: true, material: { select: { title: true, pageCount: true } } },
  });
  return rows.map((r) => ({ id: r.id, pageNo: r.pageNo, width: r.width, height: r.height, materialId: r.materialId, title: r.material.title, pageCount: r.material.pageCount }));
}

/**
 * May this person see this page picture? The class's staff always (they prepare it). Anyone else
 * only through a lesson in which the page was SHOWN, and only if they may see that lesson's board:
 * while it is live, a participant who was not removed; once it ended, a reader of its replay (a
 * student with access to the class). Returns where the picture is stored.
 */
export async function authorizeMaterialPage(db: PrismaClient, actor: Actor, pageId: unknown, sessionId: unknown, now: Date = new Date()) {
  const id = z.uuid().safeParse(pageId);
  if (!id.success) throw new AuthorizationError();
  const page = await db.lessonMaterialPage.findUnique({ where: { id: id.data }, select: { id: true, classId: true, storageObjectKey: true, finalizedAt: true } });
  if (!page || !page.finalizedAt) throw new AuthorizationError();
  const cls = await loadClassContext(db, page.classId);
  const found = { bucket: LESSON_MATERIAL_BUCKET, key: page.storageObjectKey };
  if (canViewClassAsStaff(actor, cls)) return found;

  const sid = z.uuid().safeParse(sessionId);
  if (!sid.success) throw new AuthorizationError();
  const { session, ctx } = await loadSessionContext(db, sid.data);
  if (session.classId !== page.classId) throw new AuthorizationError();
  const access = await enrollmentAccess(db, session.classId, actor.profileId, now);
  const role = liveParticipantRole(actor, ctx, access);
  if (!role) throw new AuthorizationError();
  const shown = await db.liveWhiteboardStroke.findFirst({ where: { sessionId: session.id, materialPageId: page.id }, select: { id: true } });
  if (!shown) throw new AuthorizationError();
  if (session.status === "LIVE") {
    const me = await db.liveSessionParticipant.findUnique({ where: { sessionId_profileId: { sessionId: session.id, profileId: actor.profileId } }, select: { removedAt: true } });
    if (me?.removedAt) throw new AuthorizationError();
    return found;
  }
  // After the lesson: the replay's readers (A160) — a substitute of that lesson too.
  if (session.status === "ENDED" && (role !== "STUDENT" || studentHasClassAccess(actor, cls, access))) return found;
  throw new AuthorizationError();
}

/** A short-lived link to a page picture, after authorizeMaterialPage. */
export async function signMaterialPage(storage: ObjectStorage, where: { bucket: string; key: string }) {
  return (await storage.createSignedDownloadUrl(where.bucket, where.key, MATERIAL_PAGE_URL_TTL_SECONDS)).url;
}
