import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessToken } from "livekit-server-sdk";
import type { PrismaClient } from "@/generated/prisma/client";
import { createScheduledSession, endSession, grantMic, joinSession, startSession } from "@/server/services/live-sessions";
import { handleMediaEvent } from "@/server/services/live-presence";
import { receiveLiveKitWebhook } from "@/server/rtc/livekit";
import { roomNameForSession } from "@/server/rtc/rtc";
import { actor, createTestPrisma } from "../db/prisma";
import { U } from "../support/fixture";
import { at, classWithStudents, L, NOW, seedLive } from "../support/live";

// Media plan M2: presence from LiveKit's signed webhook closes a device's connection when it
// leaves the audio room, so attendance and seats reflect reality.

let pg: PGlite;
let db: PrismaClient;

beforeEach(async () => {
  ({ pg, db } = await createTestPrisma());
  await seedLive(pg);
});

const as = (id: string) => actor(db, id);
const When = (m: number) => ({ now: at(m) });
const secs = (d: Date) => Math.floor(d.getTime() / 1000);

async function live(opts: { liveCapacity?: number | null } = {}) {
  const classId = await classWithStudents(db, { students: [U.studentX, L.s1], ...opts });
  const local = new Date(at(60).getTime() + 3 * 3_600_000).toISOString();
  const sessionId = await createScheduledSession(db, await as(U.teacherA), { classId, date: local.slice(0, 10), startTime: local.slice(11, 16), durationMinutes: 60 }, { now: NOW });
  await startSession(db, await as(U.teacherA), { sessionId }, When(60));
  return { sessionId, room: roomNameForSession(sessionId) };
}
const left = (room: string, identity: string, when: Date) => ({ event: "participant_left", room: { name: room }, participant: { identity }, createdAt: secs(when) });
const conn = (id: string) => db.liveSessionConnection.findUniqueOrThrow({ where: { id }, select: { disconnectedAt: true, mode: true } });

describe("participant_left", () => {
  it("closes the device at the time LiveKit reports, and attendance counts until then", async () => {
    const { sessionId, room } = await live();
    const x = await joinSession(db, await as(U.studentX), { sessionId }, When(60));
    expect(await handleMediaEvent(db, left(room, x.connectionId, at(100)))).toEqual({ handled: "participant_left", closed: 1 });
    expect((await conn(x.connectionId)).disconnectedAt).toEqual(at(100));
    await endSession(db, await as(U.teacherA), { sessionId }, When(120));
    const rec = await db.attendanceRecord.findFirstOrThrow({ where: { sessionId, studentProfileId: U.studentX } });
    expect(rec).toMatchObject({ status: "PRESENT", presentSeconds: 40 * 60 });
  });

  it("is idempotent, and ignores other rooms, other sessions' devices and non-connection identities", async () => {
    const { sessionId, room } = await live();
    const x = await joinSession(db, await as(U.studentX), { sessionId }, When(61));
    expect((await handleMediaEvent(db, left(room, x.connectionId, at(70)))).closed).toBe(1);
    expect((await handleMediaEvent(db, left(room, x.connectionId, at(80)))).closed).toBe(0); // retry
    expect((await conn(x.connectionId)).disconnectedAt).toEqual(at(70));
    const s1 = await joinSession(db, await as(L.s1), { sessionId }, When(71));
    expect(await handleMediaEvent(db, left("pilot-room", s1.connectionId, at(72)))).toEqual({ handled: "ignored", closed: 0 });
    expect(await handleMediaEvent(db, left(roomNameForSession("3f2b6c1e-8d4a-4b7e-9c2d-1a5e6f7b8c9d"), s1.connectionId, at(72)))).toEqual({ handled: "ignored", closed: 0 });
    expect(await handleMediaEvent(db, left(room, "someone@example.com", at(72)))).toEqual({ handled: "ignored", closed: 0 });
    expect((await conn(s1.connectionId)).disconnectedAt).toBeNull();
  });

  it("the view-only device takes over and keeps the mic; a freed live seat admits the next student", async () => {
    const { sessionId, room } = await live({ liveCapacity: 1 });
    const x = await joinSession(db, await as(U.studentX), { sessionId }, When(61));
    await grantMic(db, await as(U.teacherA), { participantId: x.participantId }, When(62));
    const second = await joinSession(db, await as(U.studentX), { sessionId }, When(63));
    const waiting = await joinSession(db, await as(L.s1), { sessionId }, When(63));
    expect([second.mode, waiting.admission]).toEqual(["VIEW_ONLY", "WAITING_FOR_SLOT"]);
    await handleMediaEvent(db, left(room, x.connectionId, at(64)));
    expect((await conn(second.connectionId)).mode).toBe("PRIMARY");
    expect((await db.liveSessionParticipant.findUniqueOrThrow({ where: { id: x.participantId } })).micGrantedAt).not.toBeNull();
    await handleMediaEvent(db, left(room, second.connectionId, at(65)));
    expect((await db.liveSessionParticipant.findUniqueOrThrow({ where: { id: x.participantId } })).micGrantedAt).toBeNull(); // last device gone
    expect((await db.liveSessionParticipant.findUniqueOrThrow({ where: { id: waiting.participantId } })).admission).toBe("ADMITTED");
  });

  it("never closes a connection before it opened (clock skew)", async () => {
    const { sessionId, room } = await live();
    const x = await joinSession(db, await as(U.studentX), { sessionId }, When(70));
    await handleMediaEvent(db, left(room, x.connectionId, at(69)));
    expect((await conn(x.connectionId)).disconnectedAt).toEqual(at(70));
  });
});

describe("room_finished", () => {
  it("closes every device still open in the session", async () => {
    const { sessionId, room } = await live();
    const t = await joinSession(db, await as(U.teacherA), { sessionId }, When(60));
    const x = await joinSession(db, await as(U.studentX), { sessionId }, When(61));
    expect(await handleMediaEvent(db, { event: "room_finished", room: { name: room }, createdAt: secs(at(90)) })).toEqual({ handled: "room_finished", closed: 2 });
    expect((await conn(t.connectionId)).disconnectedAt).toEqual(at(90));
    expect((await conn(x.connectionId)).disconnectedAt).toEqual(at(90));
  });
});

describe("webhook signature", () => {
  const env = { LIVEKIT_URL: "wss://example.livekit.cloud", LIVEKIT_API_KEY: "APItestkey", LIVEKIT_API_SECRET: "s".repeat(43) };
  async function signed(body: string, secret = env.LIVEKIT_API_SECRET) {
    const token = new AccessToken(env.LIVEKIT_API_KEY, secret);
    token.sha256 = createHash("sha256").update(body).digest("base64");
    return token.toJwt();
  }
  const body = JSON.stringify({ event: "participant_left", room: { name: "lc_x" }, participant: { identity: "p" }, id: "EV_1", createdAt: "1" });

  it("accepts a body signed with the project secret", async () => {
    const e = await receiveLiveKitWebhook(body, await signed(body), env);
    expect(e.event).toBe("participant_left");
  });

  it("refuses an unsigned, tampered or foreign-signed body", async () => {
    await expect(receiveLiveKitWebhook(body, undefined, env)).rejects.toThrow();
    await expect(receiveLiveKitWebhook(body.replace("lc_x", "lc_y"), await signed(body), env)).rejects.toThrow();
    await expect(receiveLiveKitWebhook(body, await signed(body, "t".repeat(43)), env)).rejects.toThrow();
  });
});
