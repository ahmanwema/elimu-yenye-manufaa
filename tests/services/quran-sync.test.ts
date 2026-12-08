import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { AuthorizationError } from "@/server/authz/policy";
import { getQuranPage, juzStates, signOffJuz } from "@/server/services/quran";
import { quranSyncStatus, runQuranSync, type SyncDeps } from "@/server/services/quran-sync";
import { QURAN_FONT_BUCKET } from "@/server/storage/object-storage";
import { actor, createTestPrisma, FakeStorage } from "../db/prisma";
import { U } from "../support/fixture";
import { FakeQf, fontBytes, miniCore, miniMushaf, mutation, page } from "../support/quran";

// Stage Q1 (A168): Content Sync keeps our copy of the Qur'an; the token is stored only after a
// complete run; every change is a replacement; page fonts are copied into our private bucket;
// a page that changes closes its juz again (A169 B).

let pg: PGlite;
let db: PrismaClient;
let storage: FakeStorage;
let qf: FakeQf;

beforeEach(async () => {
  ({ pg, db } = await createTestPrisma());
  storage = new FakeStorage();
  qf = new FakeQf().resource("quran_core:1", miniCore()).resource("mushafs:19", miniMushaf());
  for (const p of [1, 2, 3]) qf.fonts.set(p, fontBytes(p));
});

const deps = (over: Partial<SyncDeps> = {}): SyncDeps => ({ db, storage, client: qf, deadline: Date.now() + 600_000, ...over });
const as = (id: string) => actor(db, id);

describe("the first sync", () => {
  it("copies the text, the mushaf layout and every page font, and stores each token", async () => {
    const s = await runQuranSync(deps(), await as(U.superAdmin));
    expect(s.busy).toBe(false);
    expect(s.resources.map((r) => [r.resource, r.status])).toEqual([
      ["quran_core:1", "bootstrapped"],
      ["mushafs:19", "bootstrapped"],
    ]);
    expect(s.done).toBe(true);
    expect(await db.quranChapter.count()).toBe(2);
    expect(await db.quranVerse.count()).toBe(5);
    expect(await db.quranWord.count()).toBe(16); // 11 words + 5 ayah-end markers
    expect(await db.quranMushafWord.count()).toBe(16);
    // Record types we do not keep are ignored (juz, mushaf).
    const tokens = await db.quranSyncState.findMany({ where: { resource: { in: ["quran_core:1", "mushafs:19"] } }, select: { syncToken: true } });
    expect(tokens.map((t) => t.syncToken).sort()).toEqual(["tok-mushafs:19-1", "tok-quran_core:1-1"]);
    // Our page records: juz and layout checksum; page 2 holds the end of juz 1 and the start of juz 2.
    const assets = await db.quranPageAsset.findMany({ where: { pageNumber: { lte: 3 } }, orderBy: { pageNumber: "asc" } });
    expect(assets.map((a) => [a.pageNumber, a.juzFirst, a.juzLast])).toEqual([
      [1, 1, 1],
      [2, 1, 2],
      [3, 2, 2],
    ]);
    expect(assets.every((a) => a.layoutSha256 && a.fontSha256 && a.fontObjectKey)).toBe(true);
    // The fonts are in OUR private bucket, as woff2.
    for (const a of assets) {
      expect(storage.has(QURAN_FONT_BUCKET, a.fontObjectKey!)).toBe(true);
      expect(storage.contentTypes.get(`${QURAN_FONT_BUCKET}/${a.fontObjectKey}`)).toBe("font/woff2");
    }
    // The tajwid markup is kept as received (the text is never modified).
    const w = await db.quranWord.findFirstOrThrow({ where: { verseKey: "1:1", position: 1 } });
    expect(w.textTajweed).toBe("<rule class=ham_wasl>ك</rule>1:1.1");
    // One audit event per run.
    expect(await db.auditEvent.count({ where: { action: "QURAN_SYNC_RUN" } })).toBe(1);
  });

  it("only the Super Admin may run it (the scheduled job passes no actor)", async () => {
    for (const who of [U.adminA, U.teacherA, U.studentX]) {
      await expect(runQuranSync(deps(), await as(who))).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect(qf.syncCalls).toEqual([]);
    const job = await runQuranSync(deps(), null);
    expect(job.done).toBe(true);
    const ev = await db.auditEvent.findFirstOrThrow({ where: { action: "QURAN_SYNC_RUN" } });
    expect(ev.actorId).toBeNull();
  });

  it("a second run with nothing new changes nothing and re-asks no font", async () => {
    await runQuranSync(deps(), null);
    const before = await db.quranPageAsset.findMany({ orderBy: { pageNumber: "asc" } });
    qf.fontCalls = [];
    const s = await runQuranSync(deps(), null);
    expect(s.resources.map((r) => r.status)).toEqual(["unchanged", "unchanged"]);
    expect(qf.syncCalls.slice(-2).map((c) => c.token)).toEqual(["tok-quran_core:1-1", "tok-mushafs:19-1"]);
    expect(qf.snapshotCalls).toHaveLength(2); // only the bootstraps
    expect(qf.fontCalls).toEqual([]); // checked less than a week ago
    expect(await db.quranPageAsset.findMany({ orderBy: { pageNumber: "asc" } })).toEqual(before);
  });

  it("a failed snapshot keeps no half copy and stores no token; the next run starts again", async () => {
    qf.failSnapshot = true;
    const s = await runQuranSync(deps(), null);
    expect(s.resources.map((r) => r.status)).toEqual(["failed", "failed"]);
    expect(s.done).toBe(false);
    expect(await db.quranVerse.count()).toBe(0);
    const state = await db.quranSyncState.findUniqueOrThrow({ where: { resource: "quran_core:1" } });
    expect(state.syncToken).toBeNull();
    expect(state.lastError).toBe("error");
    qf.failSnapshot = false;
    const again = await runQuranSync(deps(), null);
    expect(again.resources.map((r) => r.status)).toEqual(["bootstrapped", "bootstrapped"]);
  });

  it("a bootstrap is deferred when too little time is left", async () => {
    const s = await runQuranSync(deps({ deadline: Date.now() + 10_000 }), null);
    expect(s.resources.map((r) => r.status)).toEqual(["deferred", "deferred"]);
    expect(s.done).toBe(false);
    expect(qf.syncCalls).toEqual([]);
  });

  it("only one run at a time", async () => {
    await db.quranSyncState.create({ data: { resource: "_lock", lastAttemptAt: new Date() } });
    const s = await runQuranSync(deps(), null);
    expect(s.busy).toBe(true);
    expect(qf.syncCalls).toEqual([]);
  });
});

describe("changes after the first sync", () => {
  beforeEach(async () => {
    await runQuranSync(deps(), null);
  });

  it("ROW_UPDATE replaces one row; ROW_DELETE removes one; the token moves on only after the last page", async () => {
    const verse = miniCore().find((r) => r.record_type === "verse" && r.verse_key === "2:3")!;
    qf.increments.set("quran_core:1", [
      page([mutation("quran_core:1", 2, "ROW_UPDATE", { record_type: "verse", source_record_id: verse.id as number, data: { ...verse, text_uthmani: "نص جديد" } })], null, true),
      page([mutation("quran_core:1", 3, "ROW_DELETE", { record_type: "word", source_record_id: 16 })], "tok-core-2"),
    ]);
    const s = await runQuranSync(deps(), null);
    expect(s.resources[0]).toMatchObject({ status: "updated", mutations: 2 });
    expect((await db.quranVerse.findUniqueOrThrow({ where: { verseKey: "2:3" } })).textUthmani).toBe("نص جديد");
    expect(await db.quranWord.count()).toBe(15);
    expect((await db.quranSyncState.findUniqueOrThrow({ where: { resource: "quran_core:1" } })).syncToken).toBe("tok-core-2");
  });

  it("a run cut short keeps the previous token, so the changes come again", async () => {
    qf.increments.set("quran_core:1", [page([mutation("quran_core:1", 2, "RESOURCE_UPDATE")], null, true)]); // the second page never comes
    const s = await runQuranSync(deps(), null);
    expect(s.resources[0].status).toBe("failed");
    expect((await db.quranSyncState.findUniqueOrThrow({ where: { resource: "quran_core:1" } })).syncToken).toBe("tok-quran_core:1-1");
  });

  it("RESOURCE_INVALIDATE reloads the whole resource", async () => {
    qf.snapshots.set("/api/v4/resources/snapshots/quran_core/1", miniCore({ verseText: { "1:1": "تغيير" } }));
    qf.increments.set("quran_core:1", [page([mutation("quran_core:1", 4, "RESOURCE_INVALIDATE", { snapshot_url: "/api/v4/resources/snapshots/quran_core/1" })], "tok-core-3")]);
    await runQuranSync(deps(), null);
    expect((await db.quranVerse.findUniqueOrThrow({ where: { verseKey: "1:1" } })).textUthmani).toBe("تغيير");
    expect(await db.quranVerse.count()).toBe(5);
  });

  it("a changed page font is stored under a new key, the old copy removed, and its juz closes again", async () => {
    const sa = await as(U.superAdmin);
    await signOffJuz(db, sa, { juz: 1 });
    await signOffJuz(db, sa, { juz: 2 });
    expect([...(await juzStates(db)).values()].slice(0, 2).map((s) => s.state)).toEqual(["open", "open"]);
    const old = await db.quranPageAsset.findUniqueOrThrow({ where: { pageNumber: 3 } });
    // A week later the fonts are asked again; page 3's font changed.
    qf.fonts.set(3, fontBytes(3, 2));
    const later = () => new Date(Date.now() + 8 * 24 * 3600 * 1000);
    const s = await runQuranSync(deps({ now: later }), null);
    expect(s.fonts).toMatchObject({ checked: 3, changed: 1, failed: 0 });
    expect(qf.fontCalls.slice(-3).every((c) => c.etag !== null)).toBe(true); // conditional requests
    const now = await db.quranPageAsset.findUniqueOrThrow({ where: { pageNumber: 3 } });
    expect(now.fontObjectKey).not.toBe(old.fontObjectKey);
    expect(storage.deleted).toContain(`${QURAN_FONT_BUCKET}/${old.fontObjectKey}`);
    const states = await juzStates(db);
    expect(states.get(1)?.state).toBe("open");
    expect(states.get(2)?.state).toBe("changed");
    const student = await as(U.studentX);
    expect((await getQuranPage(db, student, 1)).status).toBe("ok");
    expect((await getQuranPage(db, student, 3)).status).toBe("closed");
  });

  it("a changed layout closes the juz of that page", async () => {
    const sa = await as(U.superAdmin);
    await signOffJuz(db, sa, { juz: 1 });
    qf.snapshots.set("/api/v4/resources/snapshots/mushafs/19", miniMushaf({ glyphOn: { page: 1, glyph: "X" } }));
    qf.increments.set("mushafs:19", [page([mutation("mushafs:19", 5, "RESOURCE_INVALIDATE", { snapshot_url: "/api/v4/resources/snapshots/mushafs/19" })], "tok-m-2")]);
    const s = await runQuranSync(deps(), null);
    expect(s.pagesRefreshed).toBe(true);
    expect((await juzStates(db)).get(1)?.state).toBe("changed");
  });
});

describe("sync status", () => {
  it("is for the Super Admin, and overdue until a complete sync", async () => {
    await expect(quranSyncStatus(db, await as(U.adminA))).rejects.toBeInstanceOf(AuthorizationError);
    const before = await quranSyncStatus(db, await as(U.superAdmin));
    expect(before.overdue).toBe(true);
    expect(before.lastSuccessAt).toBeNull();
    await runQuranSync(deps(), null);
    const after = await quranSyncStatus(db, await as(U.superAdmin));
    expect(after.overdue).toBe(false);
    expect(after.counts).toEqual({ chapters: 2, verses: 5, pages: 3, fonts: 3 });
    const old = await quranSyncStatus(db, await as(U.superAdmin), new Date(Date.now() + 8 * 24 * 3600 * 1000));
    expect(old.overdue).toBe(true);
  });
});

// Keep the PGlite handle referenced (other suites use it for raw SQL).
void (() => pg);
