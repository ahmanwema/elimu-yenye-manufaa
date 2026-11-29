import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { endSession, startAdHocSession } from "@/server/services/live-sessions";
import { getLiveHub } from "@/server/services/live-hub";
import { actor, createTestPrisma } from "../db/prisma";
import { U } from "../support/fixture";
import { classWithStudents, L, NOW, seedLive } from "../support/live";

// The "Live" page (owner request 2026-11-29): lessons going on now that the person may enter, and
// the classes a teacher may start a lesson in. Same reader rules as the class page (A120).

let pg: PGlite;
let db: PrismaClient;

beforeEach(async () => {
  ({ pg, db } = await createTestPrisma());
  await seedLive(pg);
});

const as = (id: string) => actor(db, id);

describe("getLiveHub", () => {
  it("an enrolled student finds the lesson going on now; it leaves the list when it ends", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX] });
    expect((await getLiveHub(db, await as(U.studentX), NOW)).live).toEqual([]);
    const sessionId = await startAdHocSession(db, await as(U.teacherA), { classId }, { now: NOW });
    const hub = await getLiveHub(db, await as(U.studentX), NOW);
    expect(hub.live).toEqual([expect.objectContaining({ sessionId, classId })]);
    expect(hub.startable).toEqual([]); // a student starts nothing
    await endSession(db, await as(U.teacherA), { sessionId }, { now: NOW });
    expect((await getLiveHub(db, await as(U.studentX), NOW)).live).toEqual([]);
  });

  it("the class's teacher and the Markaz Admin see it and may start lessons; others see nothing", async () => {
    const classId = await classWithStudents(db, { students: [U.studentX] });
    const sessionId = await startAdHocSession(db, await as(U.teacherA), { classId }, { now: NOW });
    for (const who of [U.teacherA, U.adminA]) {
      const hub = await getLiveHub(db, await as(who), NOW);
      expect(hub.live.map((s) => s.sessionId)).toEqual([sessionId]);
      expect(hub.startable.map((c) => c.classId)).toContain(classId);
    }
    // A student of the Markaz who is not in the class, a teacher of another Markaz, a parent.
    for (const who of [U.studentY, L.teacherB, U.parentActive]) {
      const hub = await getLiveHub(db, await as(who), NOW);
      expect(hub.live.map((s) => s.sessionId)).not.toContain(sessionId);
      expect(hub.startable.map((c) => c.classId)).not.toContain(classId);
    }
  });
});
