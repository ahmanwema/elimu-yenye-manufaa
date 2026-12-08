import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { asAnon, asUser, createTestDatabase } from "./harness";
import { seed } from "./seed";
import { U } from "../support/fixture";

// Stage Q1 (migration 32): the thirteen Qur'an tables are SERVER-ONLY. Nobody reaches them
// through the Data API, not even the Super Admin: reading goes through the juz sign-off gate in
// the server, and a person's study place is private to them.

const TABLES = [
  "quran_sync_states",
  "quran_chapters",
  "quran_verses",
  "quran_words",
  "quran_mushaf_pages",
  "quran_mushaf_words",
  "quran_page_assets",
  "quran_juz_signoffs",
  "quran_recitation_files",
  "quran_recitation_timings",
  "quran_reciters",
  "quran_audio_pieces",
  "quran_study_positions",
] as const;

let db: PGlite;
const RECITER = "22222222-0000-4000-8000-000000000001";

beforeAll(async () => {
  db = await createTestDatabase();
  await seed(db);
  await db.query(`INSERT INTO quran_chapters (id, name_arabic, name_simple, bismillah_pre, verses_count, revelation_place) VALUES (1, 'الفاتحة', 'Al-Fatihah', false, 7, 'makkah')`);
  await db.query(`INSERT INTO quran_reciters (id, name, source, permission_note, created_by_id) VALUES ($1, 'Qari', 'UPLOAD', 'Written permission, 2026-12-08', $2)`, [RECITER, U.superAdmin]);
});

describe("Qur'an tables are unreachable through the Data API", () => {
  it.each(TABLES)("anon cannot read %s", async (table) => {
    await expect(asAnon(db, (tx) => tx.query(`SELECT * FROM ${table}`))).rejects.toThrow();
  });

  it.each(TABLES)("a student cannot read %s", async (table) => {
    await expect(asUser(db, U.studentX, (tx) => tx.query(`SELECT * FROM ${table}`))).rejects.toThrow();
  });

  it.each(TABLES)("the Super Admin cannot write to %s directly", async (table) => {
    await expect(asUser(db, U.superAdmin, (tx) => tx.query(`DELETE FROM ${table}`))).rejects.toThrow();
  });

  it("all thirteen have RLS enabled and no policy", async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean; policies: number }>(
      `SELECT c.relname, c.relrowsecurity, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid)::int AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ANY($1)`,
      [[...TABLES]],
    );
    expect(rows).toHaveLength(TABLES.length);
    for (const r of rows) expect(r).toMatchObject({ relrowsecurity: true, policies: 0 });
  });
});

describe("constraints", () => {
  it("one sign-off in force per juz; a revoked one may stay beside it", async () => {
    const pin = `'{"1":"a:b"}'::jsonb`;
    await db.query(`INSERT INTO quran_juz_signoffs (juz_number, signed_by_id, page_hashes, revoked_at) VALUES (30, $1, ${pin}, now())`, [U.superAdmin]);
    await db.query(`INSERT INTO quran_juz_signoffs (juz_number, signed_by_id, page_hashes) VALUES (30, $1, ${pin})`, [U.superAdmin]);
    await expect(db.query(`INSERT INTO quran_juz_signoffs (juz_number, signed_by_id, page_hashes) VALUES (30, $1, ${pin})`, [U.superAdmin])).rejects.toThrow();
    await expect(db.query(`INSERT INTO quran_juz_signoffs (juz_number, signed_by_id, page_hashes) VALUES (31, $1, ${pin})`, [U.superAdmin])).rejects.toThrow();
  });

  it("a Quran Foundation reciter needs its recitation id; an uploaded one must have none", async () => {
    await expect(db.query(`INSERT INTO quran_reciters (name, source, permission_note, created_by_id) VALUES ('Q', 'QURAN_FOUNDATION', 'n', $1)`, [U.superAdmin])).rejects.toThrow();
    await expect(db.query(`INSERT INTO quran_reciters (name, source, qf_recitation_id, permission_note, created_by_id) VALUES ('Q', 'UPLOAD', 7, 'n', $1)`, [U.superAdmin])).rejects.toThrow();
    await expect(db.query(`INSERT INTO quran_reciters (name, source, permission_note, created_by_id) VALUES ('Q', 'UPLOAD', '  ', $1)`, [U.superAdmin])).rejects.toThrow();
  });

  it("a piece ends at or after where it starts, and its window runs forward", async () => {
    const insert = (start: [number, number], end: [number, number], ms = "NULL, NULL") =>
      db.query(
        `INSERT INTO quran_audio_pieces (reciter_id, chapter_id, ordinal, start_verse, start_word, end_verse, end_word, text, start_ms, end_ms, created_by_id)
         VALUES ($1, 1, 1, ${start[0]}, ${start[1]}, ${end[0]}, ${end[1]}, 'نص', ${ms}, $2)`,
        [RECITER, U.superAdmin],
      );
    await expect(insert([2, 3], [2, 2])).rejects.toThrow();
    await expect(insert([1, 1], [2, 1], "500, 500")).rejects.toThrow();
    await insert([1, 1], [1, 1]);
    await expect(insert([2, 1], [2, 1])).rejects.toThrow(); // same ordinal again
  });

  it("page and line numbers stay inside the Mus-haf", async () => {
    await expect(db.query(`INSERT INTO quran_page_assets (page_number) VALUES (605)`)).rejects.toThrow();
    await expect(db.query(`INSERT INTO quran_page_assets (page_number, juz_first, juz_last) VALUES (10, 2, 1)`)).rejects.toThrow();
  });
});
