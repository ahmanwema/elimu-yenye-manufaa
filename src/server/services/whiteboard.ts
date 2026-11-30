import { z } from "zod";
import { pageAfter, type BoardTool } from "@/lib/board-pages";
import type { PrismaClient } from "@/generated/prisma/client";
import { liveParticipantRole } from "@/server/authz/live-class";
import { AuthorizationError, type Actor } from "@/server/authz/policy";
import { enrollmentAccess, loadSessionContext, lockSession } from "./class-context";
import { DomainError, isUniqueViolation } from "./errors";
import { boardMaterialPages, type BoardMaterialPage } from "./lesson-materials";
import { getMyDeviceCapabilities, type SessionOptions } from "./live-sessions";

/**
 * Live whiteboard (media plan M3; A118, A154). Live strokes travel over the private Realtime
 * channel "wb:<session id>" (authorized by app.live_whiteboard_access); THIS module is the source
 * of truth: it stores finished strokes in board order and gives a late or reconnecting
 * participant the exact board. Server-only table, so every read and write is authorized here.
 */

/** Points per stroke and decimals kept; a stroke is cut into several when longer. */
export const MAX_STROKE_POINTS = 2000;
/** Pages one lesson's board may have. */
export const MAX_BOARD_PAGES = 200;
const coord = z.number().finite().min(0).max(1);

const strokeSchema = z
  .object({
    connectionId: z.uuid(),
    strokeId: z.uuid(),
    // CLEAR is no longer written (pages replaced it); old CLEAR rows are still read.
    tool: z.enum(["PEN", "ERASER", "PAGE"]),
    /** PAGE only: the page to show (an existing one, or the next new one). */
    page: z.number().int().min(1).max(MAX_BOARD_PAGES).optional(),
    /** PAGE only, for a NEW page: the prepared page (book, notes) it shows (A163). */
    materialPageId: z.uuid().optional(),
    /** Pen down to sending, in ms (a stopwatch, not a clock): lets the replay keep pace with the voice. */
    drawnMs: z.number().int().min(0).max(120_000).optional(),
    /** When the stroke was finished, on the server's clock as the browser measured it (A161). */
    finishedAt: z.number().int().positive().optional(),
    /** #RRGGBB, or #RRGGBBAA for the see-through highlighter. */
    color: z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/).optional(),
    width: z.number().finite().gt(0).max(0.2).optional(),
    points: z.array(z.tuple([coord, coord])).max(MAX_STROKE_POINTS),
  })
  .refine((s) => (s.tool === "PAGE" ? s.points.length === 0 : s.points.length >= 1), { message: "points" })
  .refine((s) => (s.tool === "PAGE") === (s.page !== undefined), { message: "page" })
  .refine((s) => s.tool === "PAGE" || s.materialPageId === undefined, { message: "materialPageId" });

type Tool = BoardTool;
export { pageAfter };

const TEACHING = ["PRIMARY_TEACHER", "CO_TEACHER", "SUBSTITUTE_TEACHER"] as const;

/** How far back a reported finishing time may lie (a store that waited in the browser's queue). */
export const STROKE_TIME_WINDOW_MS = 60_000;

/**
 * Pure: the time a stroke goes on the replay timeline. The browser reports when it was finished
 * on the server's clock (measured through /api/time), because the store itself can wait several
 * seconds in the browser's server-action queue. Only a time from the last minute up to now (plus
 * a little clock error) is believed; anything else falls back to the time the server received it.
 */
export function strokeTime(finishedAt: number | undefined, now: Date): Date {
  if (finishedAt === undefined) return now;
  const t = now.getTime();
  if (finishedAt < t - STROKE_TIME_WINDOW_MS || finishedAt > t + 2_000) return now;
  return new Date(Math.min(finishedAt, t));
}

export type StoredStroke = {
  seq: number;
  page: number;
  strokeId: string;
  authorProfileId: string;
  tool: Tool;
  color: string | null;
  width: number | null;
  points: [number, number][];
  /** PAGE rows: the prepared page the board page shows (null: a blank page). */
  materialPageId: string | null;
};

const strokeSelect = { seq: true, page: true, strokeId: true, authorProfileId: true, tool: true, color: true, width: true, points: true, materialPageId: true } as const;

const round = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * Stores one finished stroke from the caller's OWN device. Only a device that may write the
 * board right now (getMyDeviceCapabilities: teaching role or granted student, PRIMARY device,
 * session LIVE) can store; so a student whose permission was withdrawn can draw nothing that
 * lasts. Idempotent on strokeId. A stroke goes on the page the board shows now. Moving the board
 * (PAGE) is for teaching roles only: a student allowed to write does not
 * turn the class's pages.
 */
export async function storeWhiteboardStroke(db: PrismaClient, actor: Actor, input: unknown, options: SessionOptions = {}) {
  const parsed = strokeSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const s = parsed.data;
  const caps = await getMyDeviceCapabilities(db, actor, { connectionId: s.connectionId }, options);
  if (!caps.writeWhiteboard) throw new AuthorizationError();
  const conn = await db.liveSessionConnection.findUniqueOrThrow({ where: { id: s.connectionId }, select: { sessionId: true, participant: { select: { role: true } } } });
  if (s.tool === "PAGE" && !(TEACHING as readonly string[]).includes(conn.participant.role)) throw new AuthorizationError();
  const session = await db.liveSession.findUniqueOrThrow({ where: { id: conn.sessionId }, select: { id: true, tenantId: true, classId: true } });
  const now = options.now ?? new Date();
  const drawnAt = strokeTime(s.finishedAt, now);

  return db.$transaction(async (tx) => {
    await lockSession(tx, session.id);
    const existing = await tx.liveWhiteboardStroke.findUnique({
      where: { sessionId_strokeId: { sessionId: session.id, strokeId: s.strokeId } },
      select: { seq: true, page: true, materialPageId: true },
    });
    if (existing) return existing;
    const last = await tx.liveWhiteboardStroke.findFirst({ where: { sessionId: session.id }, orderBy: { seq: "desc" }, select: { seq: true, page: true, tool: true } });
    const seq = (last?.seq ?? 0) + 1;
    const showing = pageAfter(last);
    let page = showing;
    let materialPageId: string | null = null;
    if (s.tool === "PAGE") {
      // An existing page, or exactly one past the highest so far ("+").
      const top = await tx.liveWhiteboardStroke.aggregate({ where: { sessionId: session.id }, _max: { page: true } });
      const highest = Math.max(top._max.page ?? 1, showing);
      if (s.page! > highest + 1) throw new DomainError("invalid_input");
      page = s.page!;
      // What a page shows is fixed when it is opened; every later move to it repeats that, so the
      // rows also tell where the class was in the book.
      const bound = await tx.liveWhiteboardStroke.findFirst({
        where: { sessionId: session.id, page, tool: "PAGE" },
        orderBy: { seq: "asc" },
        select: { materialPageId: true },
      });
      const isNew = page > highest;
      if (isNew && s.materialPageId) {
        const mp = await tx.lessonMaterialPage.findUnique({
          where: { id: s.materialPageId },
          select: { classId: true, finalizedAt: true, material: { select: { readyAt: true, archivedAt: true } } },
        });
        // Only a ready material of THIS class (the foreign key also keeps it inside the class).
        if (!mp || mp.classId !== session.classId || !mp.finalizedAt || !mp.material.readyAt || mp.material.archivedAt) throw new DomainError("invalid_input");
        materialPageId = s.materialPageId;
      } else {
        materialPageId = bound?.materialPageId ?? null;
        if (s.materialPageId && s.materialPageId !== materialPageId) throw new DomainError("invalid_input");
      }
    }
    try {
      await tx.liveWhiteboardStroke.create({
        data: {
          tenantId: session.tenantId,
          classId: session.classId,
          sessionId: session.id,
          seq,
          page,
          strokeId: s.strokeId,
          authorProfileId: actor.profileId,
          tool: s.tool,
          color: s.tool === "PEN" ? (s.color ?? "#13203a") : null,
          width: s.tool === "PAGE" ? null : (s.width ?? 0.004),
          points: s.points.map(([x, y]) => [round(x), round(y)]),
          drawnMs: s.tool === "PAGE" ? null : (s.drawnMs ?? null),
          materialPageId,
          createdAt: drawnAt,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new DomainError("conflict");
      throw error;
    }
    return { seq, page, materialPageId };
  });
}

/**
 * The stored board for someone taking part in the session (the same people who may open the live
 * page). Without `afterSeq`: the whole board (every page, for the page strip). With it: every
 * row after that position, for catching up.
 */
async function assertBoardReader(db: PrismaClient, actor: Actor, sessionId: string, now: Date) {
  const { session, ctx } = await loadSessionContext(db, sessionId);
  const role = liveParticipantRole(actor, ctx, await enrollmentAccess(db, session.classId, actor.profileId, now));
  if (!role) throw new AuthorizationError();
  const me = await db.liveSessionParticipant.findUnique({ where: { sessionId_profileId: { sessionId: session.id, profileId: actor.profileId } }, select: { removedAt: true } });
  if (me?.removedAt) throw new AuthorizationError();
  return session;
}

export async function listWhiteboardStrokes(db: PrismaClient, actor: Actor, input: unknown, options: SessionOptions = {}): Promise<StoredStroke[]> {
  const parsed = z.object({ sessionId: z.uuid(), afterSeq: z.number().int().min(0).optional() }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const session = await assertBoardReader(db, actor, parsed.data.sessionId, options.now ?? new Date());

  const from = parsed.data.afterSeq ?? 0;
  const rows = await db.liveWhiteboardStroke.findMany({ where: { sessionId: session.id, seq: { gt: from } }, orderBy: { seq: "asc" }, select: strokeSelect, take: 20_000 });
  return rows.map((r) => ({ ...r, points: r.points as [number, number][] }));
}

/** The prepared pages (book, notes) this board shows, for the same people who may see the board (A163). */
export async function listBoardMaterialPages(db: PrismaClient, actor: Actor, sessionId: unknown, options: SessionOptions = {}): Promise<BoardMaterialPage[]> {
  const parsed = z.uuid().safeParse(sessionId);
  if (!parsed.success) throw new DomainError("invalid_input");
  const session = await assertBoardReader(db, actor, parsed.data, options.now ?? new Date());
  return boardMaterialPages(db, session.id);
}

/** The teaching roles of the lesson: the class follows their place on a long page (A163). */
export async function whiteboardTeachers(db: PrismaClient, sessionId: string): Promise<string[]> {
  const rows = await db.liveSessionParticipant.findMany({
    where: { sessionId, removedAt: null, role: { in: [...TEACHING] } },
    select: { profileId: true },
  });
  return rows.map((r) => r.profileId);
}

/** Who may write the board now (live strokes from anyone else are ignored by clients). */
export async function whiteboardWriters(db: PrismaClient, sessionId: string): Promise<string[]> {
  const rows = await db.liveSessionParticipant.findMany({
    where: {
      sessionId,
      removedAt: null,
      OR: [{ role: { in: ["PRIMARY_TEACHER", "CO_TEACHER", "SUBSTITUTE_TEACHER"] } }, { role: "STUDENT", whiteboardGrantedAt: { not: null } }],
    },
    select: { profileId: true },
  });
  return rows.map((r) => r.profileId);
}
