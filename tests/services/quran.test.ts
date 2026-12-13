import { beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { AuthorizationError } from "@/server/authz/policy";
import { DomainError } from "@/server/services/errors";
import { authorizeQuranFont, getQuranPage, juzStates, listJuzReviews, quranIndex, revokeJuzSignoff, signOffJuz } from "@/server/services/quran";
import { runQuranSync } from "@/server/services/quran-sync";
import { actor, createTestPrisma, FakeStorage } from "../db/prisma";
import { U } from "../support/fixture";
import { FakeQf, fontBytes, miniCore, miniMushaf } from "../support/quran";

// Stage Q1 (A169 B): a juz is read by others only after the Super Admin compared it with the
// printed Mus-haf. Page 2 belongs to juz 1 AND juz 2, so it needs both.

let db: PrismaClient;

beforeEach(async () => {
  ({ db } = await createTestPrisma());
  const qf = new FakeQf().resource("quran_core:1", miniCore()).resource("mushafs:19", miniMushaf());
  for (const p of [1, 2, 3]) qf.fonts.set(p, fontBytes(p));
  await runQuranSync({ db, storage: new FakeStorage(), client: qf, deadline: Date.now() + 600_000 }, null);
});

const as = (id: string) => actor(db, id);
const status = async (who: string, page: number) => (await getQuranPage(db, await as(who), page)).status;

describe("the juz gate", () => {
  it("nothing is open before a sign-off; the Super Admin sees every page, marked unverified", async () => {
    for (const p of [1, 2, 3]) expect(await status(U.studentX, p)).toBe("closed");
    const r = await getQuranPage(db, await as(U.superAdmin), 2);
    expect(r.status).toBe("ok");
    if (r.status === "ok") expect(r.view.verified).toBe(false);
    expect([...(await juzStates(db)).values()].slice(0, 3).map((s) => s.state)).toEqual(["unsigned", "unsigned", "incomplete"]);
  });

  it("a page in two juz opens only when both are signed", async () => {
    const sa = await as(U.superAdmin);
    await signOffJuz(db, sa, { juz: 2 });
    expect(await status(U.studentX, 3)).toBe("ok");
    expect(await status(U.studentX, 2)).toBe("closed");
    await signOffJuz(db, sa, { juz: 1 });
    expect(await status(U.studentX, 1)).toBe("ok");
    const r = await getQuranPage(db, await as(U.teacherA), 2);
    expect(r.status).toBe("ok");
    if (r.status === "ok") {
      expect(r.view.verified).toBe(true);
      expect(r.view.juzFirst).toBe(1);
      expect(r.view.juzLast).toBe(2);
      // Surah 2's name and bismillah take lines 1–2 of page 2; the bismillah glyphs come from page 1.
      expect(r.view.lines.slice(0, 2).map((l) => l.kind)).toEqual(["surah", "bismillah"]);
      expect(r.view.bismillah?.fontUrl).toMatch(/^\/api\/quran\/font\/1\?v=/);
    }
  });

  it("revoking closes the juz again", async () => {
    const sa = await as(U.superAdmin);
    await signOffJuz(db, sa, { juz: 2 });
    await revokeJuzSignoff(db, sa, { juz: 2 });
    expect(await status(U.studentX, 3)).toBe("closed");
    await expect(revokeJuzSignoff(db, sa, { juz: 2 })).rejects.toMatchObject({ code: "not_found" });
  });

  it("signing again replaces the sign-off in force; both acts are audited", async () => {
    const sa = await as(U.superAdmin);
    await signOffJuz(db, sa, { juz: 1, note: "Compared with the Dar al-Ma'rifa print" });
    await signOffJuz(db, sa, { juz: 1 });
    expect(await db.quranJuzSignoff.count({ where: { juzNumber: 1, revokedAt: null } })).toBe(1);
    expect(await db.quranJuzSignoff.count({ where: { juzNumber: 1 } })).toBe(2);
    expect(await db.auditEvent.count({ where: { action: "QURAN_JUZ_SIGNED_OFF" } })).toBe(2);
    const reviews = await listJuzReviews(db, sa);
    expect(reviews[0]).toMatchObject({ juz: 1, state: "open", pages: 2, firstPage: 1 });
  });

  it("a juz with no synced page cannot be signed", async () => {
    await expect(signOffJuz(db, await as(U.superAdmin), { juz: 30 })).rejects.toMatchObject({ code: "invalid_state" });
    await expect(signOffJuz(db, await as(U.superAdmin), { juz: 31 })).rejects.toBeInstanceOf(DomainError);
  });

  it("only the Super Admin signs, revokes or lists reviews", async () => {
    for (const who of [U.adminA, U.teacherA, U.studentX]) {
      const a = await as(who);
      await expect(signOffJuz(db, a, { juz: 1 })).rejects.toBeInstanceOf(AuthorizationError);
      await expect(revokeJuzSignoff(db, a, { juz: 1 })).rejects.toBeInstanceOf(AuthorizationError);
      await expect(listJuzReviews(db, a)).rejects.toBeInstanceOf(AuthorizationError);
    }
  });
});

describe("who reads", () => {
  it("people with an active Markaz membership and the Super Admin; not parents, not former students", async () => {
    await signOffJuz(db, await as(U.superAdmin), { juz: 2 });
    for (const who of [U.studentX, U.studentY, U.teacherAB, U.adminB]) expect(await status(who, 3)).toBe("ok");
    for (const who of [U.parentActive, U.parentUnlinked, U.studentLeft]) {
      await expect(getQuranPage(db, await as(who), 3)).rejects.toBeInstanceOf(AuthorizationError);
      await expect(quranIndex(db, await as(who))).rejects.toBeInstanceOf(AuthorizationError);
      await expect(authorizeQuranFont(db, await as(who), 3)).rejects.toBeInstanceOf(AuthorizationError);
    }
  });

  it("a page outside the Mus-haf is invalid; an unsynced one is missing (for the Super Admin)", async () => {
    await expect(getQuranPage(db, await as(U.studentX), 605)).rejects.toMatchObject({ code: "invalid_input" });
    expect(await status(U.superAdmin, 400)).toBe("missing");
  });

  it("the index marks what is open", async () => {
    await signOffJuz(db, await as(U.superAdmin), { juz: 1 });
    const idx = await quranIndex(db, await as(U.studentX));
    // Surah 2 starts on page 2, which also needs juz 2.
    expect(idx.surahs.map((s) => [s.id, s.firstPage, s.open])).toEqual([
      [1, 1, true],
      [2, 2, false],
    ]);
    expect(idx.juz.slice(0, 2).map((j) => [j.juz, j.open])).toEqual([
      [1, true],
      [2, false],
    ]);
    // The Pages tab: every Mus-haf page, open only where the reader would open it.
    expect(idx.pages).toHaveLength(604);
    expect(idx.pages.slice(0, 2)).toEqual([
      { page: 1, juz: 1, open: true },
      { page: 2, juz: 2, open: false }, // the fixture starts juz 2 on page 2
    ]);
    const admin = await quranIndex(db, await as(U.superAdmin));
    expect(admin.surahs.every((s) => s.open)).toBe(true);
    expect(admin.pages.every((p) => p.open)).toBe(true);
  });

  it("fonts: any reader, only synced pages", async () => {
    expect(await authorizeQuranFont(db, await as(U.studentX), "3")).toMatch(/./);
    await expect(authorizeQuranFont(db, await as(U.studentX), 400)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(authorizeQuranFont(db, await as(U.studentX), "x")).rejects.toBeInstanceOf(AuthorizationError);
  });
});
