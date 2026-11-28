import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { liveParticipantRole } from "@/server/authz/live-class";
import { AuthorizationError, type Actor } from "@/server/authz/policy";
import { enrollmentAccess, loadSessionContext, lockSession } from "./class-context";
import { DomainError, isUniqueViolation } from "./errors";
import { getMyDeviceCapabilities, type SessionOptions } from "./live-sessions";

/**
 * Live whiteboard (media plan M3; A118, A154). Live strokes travel over the private Realtime
 * channel "wb:<session id>" (authorized by app.live_whiteboard_access); THIS module is the source
 * of truth: it stores finished strokes in board order and gives a late or reconnecting
 * participant the exact board. Server-only table, so every read and write is authorized here.
 */

/** Points per stroke and decimals kept; a stroke is cut into several when longer. */
export const MAX_STROKE_POINTS = 2000;
const coord = z.number().finite().min(0).max(1);

const strokeSchema = z
  .object({
    connectionId: z.uuid(),
    strokeId: z.uuid(),
    tool: z.enum(["PEN", "ERASER", "CLEAR"]),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    width: z.number().finite().gt(0).max(0.2).optional(),
    points: z.array(z.tuple([coord, coord])).max(MAX_STROKE_POINTS),
  })
  .refine((s) => (s.tool === "CLEAR" ? s.points.length === 0 : s.points.length >= 1), { message: "points" });

export type StoredStroke = {
  seq: number;
  page: number;
  strokeId: string;
  authorProfileId: string;
  tool: "PEN" | "ERASER" | "CLEAR";
  color: string | null;
  width: number | null;
  points: [number, number][];
};

const strokeSelect = { seq: true, page: true, strokeId: true, authorProfileId: true, tool: true, color: true, width: true, points: true } as const;

const round = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * Stores one finished stroke from the caller's OWN device. Only a device that may write the
 * board right now (getMyDeviceCapabilities: teaching role or granted student, PRIMARY device,
 * session LIVE) can store; so a student whose permission was withdrawn can draw nothing that
 * lasts. Idempotent on strokeId. A CLEAR stroke closes the current page.
 */
export async function storeWhiteboardStroke(db: PrismaClient, actor: Actor, input: unknown, options: SessionOptions = {}) {
  const parsed = strokeSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const s = parsed.data;
  const caps = await getMyDeviceCapabilities(db, actor, { connectionId: s.connectionId }, options);
  if (!caps.writeWhiteboard) throw new AuthorizationError();
  const conn = await db.liveSessionConnection.findUniqueOrThrow({ where: { id: s.connectionId }, select: { sessionId: true } });
  const session = await db.liveSession.findUniqueOrThrow({ where: { id: conn.sessionId }, select: { id: true, tenantId: true, classId: true } });
  const now = options.now ?? new Date();

  return db.$transaction(async (tx) => {
    await lockSession(tx, session.id);
    const existing = await tx.liveWhiteboardStroke.findUnique({ where: { sessionId_strokeId: { sessionId: session.id, strokeId: s.strokeId } }, select: { seq: true, page: true } });
    if (existing) return existing;
    const last = await tx.liveWhiteboardStroke.findFirst({ where: { sessionId: session.id }, orderBy: { seq: "desc" }, select: { seq: true, page: true, tool: true } });
    const seq = (last?.seq ?? 0) + 1;
    // The page after a CLEAR is a new one; a CLEAR itself belongs to the page it closes.
    const page = last ? (last.tool === "CLEAR" ? last.page + 1 : last.page) : 1;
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
          width: s.tool === "CLEAR" ? null : (s.width ?? 0.004),
          points: s.points.map(([x, y]) => [round(x), round(y)]),
          createdAt: now,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new DomainError("conflict");
      throw error;
    }
    return { seq, page };
  });
}

/**
 * The stored board for someone taking part in the session (the same people who may open the live
 * page). Without `afterSeq`: the current page only (everything after the last CLEAR). With it:
 * every stroke after that position, for catching up.
 */
export async function listWhiteboardStrokes(db: PrismaClient, actor: Actor, input: unknown, options: SessionOptions = {}): Promise<StoredStroke[]> {
  const parsed = z.object({ sessionId: z.uuid(), afterSeq: z.number().int().min(0).optional() }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const { session, ctx } = await loadSessionContext(db, parsed.data.sessionId);
  const now = options.now ?? new Date();
  const role = liveParticipantRole(actor, ctx, await enrollmentAccess(db, session.classId, actor.profileId, now));
  if (!role) throw new AuthorizationError();
  const me = await db.liveSessionParticipant.findUnique({ where: { sessionId_profileId: { sessionId: session.id, profileId: actor.profileId } }, select: { removedAt: true } });
  if (me?.removedAt) throw new AuthorizationError();

  let from = parsed.data.afterSeq;
  if (from === undefined) {
    const lastClear = await db.liveWhiteboardStroke.findFirst({ where: { sessionId: session.id, tool: "CLEAR" }, orderBy: { seq: "desc" }, select: { seq: true } });
    from = lastClear?.seq ?? 0;
  }
  const rows = await db.liveWhiteboardStroke.findMany({ where: { sessionId: session.id, seq: { gt: from } }, orderBy: { seq: "asc" }, select: strokeSelect, take: 5000 });
  return rows.map((r) => ({ ...r, points: r.points as [number, number][] }));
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
