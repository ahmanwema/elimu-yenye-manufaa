import { createHash } from "node:crypto";
import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { MUSHAF_PAGES } from "@/lib/quran-layout";
import { canManageQuran } from "@/server/authz/quran";
import { AuthorizationError, type Actor } from "@/server/authz/policy";
import {
  QF_CORE_RESOURCE,
  QF_MUSHAF_RESOURCE,
  QuranFoundationError,
  qfRecitationResource,
  type QfMutation,
  type QuranFoundationClient,
} from "@/server/quran/qf-client";
import { MAX_QURAN_FONT_BYTES, newQuranFontObjectKey, QURAN_FONT_BUCKET, QURAN_FONT_MIME_TYPE, type ObjectStorage } from "@/server/storage/object-storage";
import { recordAudit, type Tx } from "./audit";

/**
 * Content Sync of the Qur'an (stage Q1, A168), following Quran Foundation's documented algorithm:
 * bootstrap a resource once (its snapshot replaces our copy), then apply the changes since the
 * stored token, in sequence order; the token is stored only after the last page, so an
 * interrupted run simply starts again from the previous token (every change is a replacement,
 * so applying one twice is harmless). Their terms allow keeping the content only this way, with a
 * sync at least every 7 days; a scheduled job runs it daily (A169, 37th authorization).
 *
 * Then every page gets our own record (juz, layout checksum) and its colour font is copied into
 * the private quran-fonts bucket, re-checked weekly with the font's ETag.
 */

const BATCH = 2000;
/** A font older than this is asked again (cheap: 304 when unchanged). */
export const FONT_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;
/** A sync older than this is shown as overdue (their terms: at least every 7 days). */
export const SYNC_OVERDUE_MS = 7 * 24 * 60 * 60 * 1000;
/** A bootstrap downloads tens of MB: it starts only with this much time left. */
const BOOTSTRAP_MIN_MS = 150_000;
const INCREMENTAL_MIN_MS = 20_000;
const FONT_MIN_MS = 5_000;
const FONT_CONCURRENCY = 6;
/** One run at a time: a lease row, taken with a conditional update. */
const LOCK_RESOURCE = "_lock";
const LOCK_LEASE_MS = 6 * 60 * 1000;

export type SyncDeps = {
  db: PrismaClient;
  storage: ObjectStorage;
  client: QuranFoundationClient;
  /** Epoch ms by which the run must stop starting new work. */
  deadline: number;
  now?: () => Date;
};

export type ResourceResult = {
  resource: string;
  status: "bootstrapped" | "updated" | "unchanged" | "failed" | "deferred";
  mutations: number;
  code?: string;
};

export type SyncSummary = {
  busy: boolean;
  resources: ResourceResult[];
  pagesRefreshed: boolean;
  fonts: { checked: number; changed: number; failed: number; remaining: number };
  /** Nothing left for a later run. */
  done: boolean;
};

// --- Record mapping ----------------------------------------------------------------------------

const int = z.number().int();
const chapterRow = z.object({ id: int, name_arabic: z.string(), name_simple: z.string(), bismillah_pre: z.boolean(), verses_count: int, revelation_place: z.string() });
const verseRow = z.object({ id: int, chapter_id: int, verse_number: int, verse_key: z.string(), text_uthmani: z.string(), juz_number: int, hizb_number: int });
const wordRow = z.object({ id: int, verse_id: int, chapter_id: int, verse_key: z.string(), position: int, char_type_name: z.string(), text_uthmani_tajweed: z.string().nullable() });
const mushafPageRow = z.object({ id: int, page_number: int, first_verse_id: int, last_verse_id: int, first_word_id: int, last_word_id: int });
const mushafWordRow = z.object({
  id: int,
  word_id: int,
  verse_id: int,
  page_number: int,
  line_number: int,
  position_in_line: int,
  position_in_verse: int,
  char_type_name: z.string(),
  text: z.string(),
});
const audioFileRow = z.object({ id: int, audio_recitation_id: int, chapter_id: int, audio_url: z.string(), duration_ms: int.nullable().optional(), duration: z.number().nullable().optional(), mime_type: z.string().nullable().optional() });
const segmentRow = z.object({
  id: int,
  audio_recitation_id: int,
  chapter_id: int,
  verse_key: z.string(),
  timestamp_from: int,
  timestamp_to: int,
  segments: z.array(z.array(z.number())).nullable().optional(),
});

function parseRow<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new QuranFoundationError("invalid_record");
  return r.data;
}

type Kind = { kind: "core" } | { kind: "mushaf" } | { kind: "recitation"; recitationId: number };

function kindOf(resource: string): Kind | null {
  if (resource === QF_CORE_RESOURCE) return { kind: "core" };
  if (resource === QF_MUSHAF_RESOURCE) return { kind: "mushaf" };
  const m = /^chapter_recitations:(\d+)$/.exec(resource);
  return m ? { kind: "recitation", recitationId: Number(m[1]) } : null;
}

/** Our row for one record, or null when the record type is not kept. */
function toRow(kind: Kind, recordType: string, raw: unknown): { table: Table; row: Record<string, unknown> } | null {
  switch (kind.kind) {
    case "core":
      if (recordType === "chapter") {
        const r = parseRow(chapterRow, raw);
        return { table: "chapter", row: { id: r.id, nameArabic: r.name_arabic, nameSimple: r.name_simple, bismillahPre: r.bismillah_pre, versesCount: r.verses_count, revelationPlace: r.revelation_place } };
      }
      if (recordType === "verse") {
        const r = parseRow(verseRow, raw);
        return { table: "verse", row: { id: r.id, chapterId: r.chapter_id, verseNumber: r.verse_number, verseKey: r.verse_key, textUthmani: r.text_uthmani, juzNumber: r.juz_number, hizbNumber: r.hizb_number } };
      }
      if (recordType === "word") {
        const r = parseRow(wordRow, raw);
        return { table: "word", row: { id: r.id, verseId: r.verse_id, chapterId: r.chapter_id, verseKey: r.verse_key, position: r.position, charType: r.char_type_name, textTajweed: r.text_uthmani_tajweed ?? "" } };
      }
      return null;
    case "mushaf":
      if (recordType === "mushaf_page") {
        const r = parseRow(mushafPageRow, raw);
        return { table: "mushafPage", row: { id: r.id, pageNumber: r.page_number, firstVerseId: r.first_verse_id, lastVerseId: r.last_verse_id, firstWordId: r.first_word_id, lastWordId: r.last_word_id } };
      }
      if (recordType === "mushaf_word") {
        const r = parseRow(mushafWordRow, raw);
        return {
          table: "mushafWord",
          row: { id: r.id, wordId: r.word_id, verseId: r.verse_id, pageNumber: r.page_number, lineNumber: r.line_number, positionInLine: r.position_in_line, positionInVerse: r.position_in_verse, charType: r.char_type_name, glyph: r.text },
        };
      }
      return null;
    case "recitation":
      if (recordType === "chapter_audio_file") {
        const r = parseRow(audioFileRow, raw);
        if (r.audio_recitation_id !== kind.recitationId) throw new QuranFoundationError("invalid_record");
        const durationMs = r.duration_ms ?? Math.round((r.duration ?? 0) * 1000);
        return { table: "recitationFile", row: { id: r.id, recitationId: r.audio_recitation_id, chapterId: r.chapter_id, audioUrl: r.audio_url, durationMs, mimeType: r.mime_type ?? "audio/mpeg" } };
      }
      if (recordType === "audio_segment") {
        const r = parseRow(segmentRow, raw);
        if (r.audio_recitation_id !== kind.recitationId) throw new QuranFoundationError("invalid_record");
        return { table: "recitationTiming", row: { id: r.id, recitationId: r.audio_recitation_id, chapterId: r.chapter_id, verseKey: r.verse_key, fromMs: r.timestamp_from, toMs: r.timestamp_to, segments: r.segments ?? [] } };
      }
      return null;
  }
}

type Table = "chapter" | "verse" | "word" | "mushafPage" | "mushafWord" | "recitationFile" | "recitationTiming";

// Each table, written explicitly (Prisma's delegates have no common type).
/* eslint-disable @typescript-eslint/no-explicit-any -- rows were validated by toRow() */
async function insertRows(tx: Tx, table: Table, rows: Record<string, unknown>[]) {
  for (let i = 0; i < rows.length; i += BATCH) {
    const data = rows.slice(i, i + BATCH) as any[];
    switch (table) {
      case "chapter": await tx.quranChapter.createMany({ data }); break;
      case "verse": await tx.quranVerse.createMany({ data }); break;
      case "word": await tx.quranWord.createMany({ data }); break;
      case "mushafPage": await tx.quranMushafPage.createMany({ data }); break;
      case "mushafWord": await tx.quranMushafWord.createMany({ data }); break;
      case "recitationFile": await tx.quranRecitationFile.createMany({ data }); break;
      case "recitationTiming": await tx.quranRecitationTiming.createMany({ data }); break;
    }
  }
}

async function upsertRow(tx: Tx | PrismaClient, table: Table, row: Record<string, unknown>) {
  const id = row.id as number;
  const args = { where: { id }, create: row as any, update: row as any };
  switch (table) {
    case "chapter": await tx.quranChapter.upsert(args); break;
    case "verse": await tx.quranVerse.upsert(args); break;
    case "word": await tx.quranWord.upsert(args); break;
    case "mushafPage": await tx.quranMushafPage.upsert(args); break;
    case "mushafWord": await tx.quranMushafWord.upsert(args); break;
    case "recitationFile": await tx.quranRecitationFile.upsert(args); break;
    case "recitationTiming": await tx.quranRecitationTiming.upsert(args); break;
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const TABLE_OF: Record<string, Table> = {
  chapter: "chapter",
  verse: "verse",
  word: "word",
  mushaf_page: "mushafPage",
  mushaf_word: "mushafWord",
  chapter_audio_file: "recitationFile",
  audio_segment: "recitationTiming",
};

async function deleteRow(tx: Tx | PrismaClient, kind: Kind, table: Table, id: number) {
  const where = { id };
  switch (table) {
    case "chapter": await tx.quranChapter.deleteMany({ where }); break;
    case "verse": await tx.quranVerse.deleteMany({ where }); break;
    case "word": await tx.quranWord.deleteMany({ where }); break;
    case "mushafPage": await tx.quranMushafPage.deleteMany({ where }); break;
    case "mushafWord": await tx.quranMushafWord.deleteMany({ where }); break;
    case "recitationFile":
      if (kind.kind === "recitation") await tx.quranRecitationFile.deleteMany({ where: { id, recitationId: kind.recitationId } });
      break;
    case "recitationTiming":
      if (kind.kind === "recitation") await tx.quranRecitationTiming.deleteMany({ where: { id, recitationId: kind.recitationId } });
      break;
  }
}

/** Replaces our whole copy of one resource (snapshot), in one transaction: all or nothing. */
async function replaceResource(db: PrismaClient, kind: Kind, records: Record<string, unknown>[]) {
  const byTable = new Map<Table, Record<string, unknown>[]>();
  for (const rec of records) {
    const mapped = toRow(kind, String(rec.record_type ?? ""), rec);
    if (!mapped) continue;
    const list = byTable.get(mapped.table) ?? [];
    list.push(mapped.row);
    byTable.set(mapped.table, list);
  }
  const rows = (t: Table) => byTable.get(t) ?? [];
  await db.$transaction(
    async (tx) => {
      if (kind.kind === "core") {
        await tx.quranWord.deleteMany({});
        await tx.quranVerse.deleteMany({});
        await tx.quranChapter.deleteMany({});
        await insertRows(tx, "chapter", rows("chapter"));
        await insertRows(tx, "verse", rows("verse"));
        await insertRows(tx, "word", rows("word"));
      } else if (kind.kind === "mushaf") {
        await tx.quranMushafWord.deleteMany({});
        await tx.quranMushafPage.deleteMany({});
        await insertRows(tx, "mushafPage", rows("mushafPage"));
        await insertRows(tx, "mushafWord", rows("mushafWord"));
      } else {
        await tx.quranRecitationTiming.deleteMany({ where: { recitationId: kind.recitationId } });
        await tx.quranRecitationFile.deleteMany({ where: { recitationId: kind.recitationId } });
        await insertRows(tx, "recitationFile", rows("recitationFile"));
        await insertRows(tx, "recitationTiming", rows("recitationTiming"));
      }
    },
    { maxWait: 30_000, timeout: 280_000 },
  );
}

/** Applies one change. Returns whether our copy changed. */
async function applyMutation(db: PrismaClient, client: QuranFoundationClient, kind: Kind, m: QfMutation): Promise<boolean> {
  switch (m.type) {
    case "RESOURCE_CREATE":
    case "RESOURCE_INVALIDATE": {
      if (!m.snapshot_url) throw new QuranFoundationError("snapshot_missing");
      const snap = await client.snapshot(m.snapshot_url);
      if (!Array.isArray(snap.records)) throw new QuranFoundationError("invalid_snapshot");
      await replaceResource(db, kind, snap.records);
      return true;
    }
    case "RESOURCE_DELETE":
      await replaceResource(db, kind, []);
      return true;
    case "ROW_CREATE":
    case "ROW_UPDATE": {
      if (!m.record_type || !m.data) return false;
      const mapped = toRow(kind, m.record_type, m.data);
      if (!mapped) return false;
      await upsertRow(db, mapped.table, mapped.row);
      return true;
    }
    case "ROW_DELETE": {
      const table = m.record_type ? TABLE_OF[m.record_type] : undefined;
      const id = m.source_record_id ?? (m.record_key != null ? Number(m.record_key) : NaN);
      if (!table || !Number.isInteger(id)) return false;
      await deleteRow(db, kind, table, id);
      return true;
    }
    default:
      // RESOURCE_UPDATE is only a freshness marker; unknown types are ignored.
      return false;
  }
}

function errorCode(e: unknown): string {
  if (e instanceof QuranFoundationError) return e.code;
  if (e instanceof Error && e.name === "TimeoutError") return "timeout";
  return "error";
}

async function syncResource(deps: SyncDeps, resource: string): Promise<ResourceResult & { changed: boolean }> {
  const { db, client } = deps;
  const now = deps.now ?? (() => new Date());
  const kind = kindOf(resource);
  if (!kind) return { resource, status: "failed", mutations: 0, code: "unknown_resource", changed: false };
  const state = await db.quranSyncState.upsert({ where: { resource }, create: { resource }, update: {} });
  const left = deps.deadline - Date.now();
  if (left < (state.syncToken ? INCREMENTAL_MIN_MS : BOOTSTRAP_MIN_MS)) return { resource, status: "deferred", mutations: 0, changed: false };
  await db.quranSyncState.update({ where: { id: state.id }, data: { lastAttemptAt: now() } });
  let count = 0;
  let changed = false;
  try {
    let page = await client.sync(resource, state.syncToken);
    for (;;) {
      for (const m of [...page.mutations].sort((a, b) => a.sequence - b.sequence)) {
        if (m.resource_group && `${m.resource_group}:${m.resource_id}` !== resource) continue;
        if (await applyMutation(db, client, kind, m)) changed = true;
        count++;
      }
      if (!page.has_more) break;
      if (!page.next_page_url) throw new QuranFoundationError("invalid_page");
      if (Date.now() > deps.deadline) throw new QuranFoundationError("deadline");
      page = await client.syncPage(page.next_page_url);
    }
    if (!page.next_sync_token) throw new QuranFoundationError("token_missing");
    await db.quranSyncState.update({
      where: { id: state.id },
      data: { syncToken: page.next_sync_token, syncSequence: page.sync_until_sequence ?? null, lastSuccessAt: now(), lastError: null },
    });
    return { resource, status: state.syncToken ? (changed ? "updated" : "unchanged") : "bootstrapped", mutations: count, changed };
  } catch (e) {
    const code = errorCode(e);
    if (code === "error") console.error("[quran-sync]", resource, e);
    await db.quranSyncState.update({ where: { id: state.id }, data: { lastError: code } });
    return { resource, status: "failed", mutations: count, code, changed };
  }
}

/** The page's layout as one string: what the words are and where they stand. */
function layoutDigest(words: { lineNumber: number; positionInLine: number; wordId: number; glyph: string; charType: string; positionInVerse: number; verseId: number }[]): string {
  const h = createHash("sha256");
  for (const w of words) h.update(`${w.lineNumber}|${w.positionInLine}|${w.wordId}|${w.verseId}|${w.positionInVerse}|${w.charType}|${w.glyph}\n`);
  return h.digest("hex");
}

/**
 * Our record of each page: its juz (first and last; four pages hold the end of one juz and the
 * start of the next) and the checksum of its layout. Rows that did not change are not written.
 */
export async function refreshPageAssets(db: PrismaClient): Promise<number> {
  const verses = await db.quranVerse.findMany({ select: { id: true, juzNumber: true } });
  const juzOf = new Map(verses.map((v) => [v.id, v.juzNumber]));
  const words = await db.quranMushafWord.findMany({
    // A total order (the record id last): the synced position_in_line repeats on some lines,
    // and a checksum over rows in an unstable order would close a juz for no change.
    orderBy: [{ pageNumber: "asc" }, { lineNumber: "asc" }, { verseId: "asc" }, { positionInVerse: "asc" }, { id: "asc" }],
    select: { pageNumber: true, lineNumber: true, positionInLine: true, wordId: true, glyph: true, charType: true, positionInVerse: true, verseId: true },
  });
  const byPage = new Map<number, typeof words>();
  for (const w of words) {
    const list = byPage.get(w.pageNumber) ?? [];
    list.push(w);
    byPage.set(w.pageNumber, list);
  }
  const existing = new Map((await db.quranPageAsset.findMany({ select: { pageNumber: true, juzFirst: true, juzLast: true, layoutSha256: true } })).map((a) => [a.pageNumber, a]));
  let written = 0;
  for (let page = 1; page <= MUSHAF_PAGES; page++) {
    const ws = byPage.get(page) ?? [];
    const juz = ws.map((w) => juzOf.get(w.verseId)).filter((j): j is number => j !== undefined);
    const next = {
      juzFirst: juz.length ? Math.min(...juz) : null,
      juzLast: juz.length ? Math.max(...juz) : null,
      layoutSha256: ws.length ? layoutDigest(ws) : null,
    };
    const old = existing.get(page);
    if (old && old.juzFirst === next.juzFirst && old.juzLast === next.juzLast && old.layoutSha256 === next.layoutSha256) continue;
    await db.quranPageAsset.upsert({ where: { pageNumber: page }, create: { pageNumber: page, ...next }, update: next });
    written++;
  }
  return written;
}

/** Copies (or re-checks) the colour font of every page whose copy is missing or a week old. */
export async function syncPageFonts(deps: SyncDeps): Promise<SyncSummary["fonts"]> {
  const { db, storage, client } = deps;
  const now = deps.now ?? (() => new Date());
  const pages = await db.quranMushafPage.findMany({ select: { pageNumber: true }, orderBy: { pageNumber: "asc" } });
  const assets = new Map(
    (await db.quranPageAsset.findMany({ select: { pageNumber: true, fontObjectKey: true, fontSha256: true, fontEtag: true, fontCheckedAt: true } })).map((a) => [a.pageNumber, a]),
  );
  const cutoff = now().getTime() - FONT_RECHECK_MS;
  const due = pages
    .map((p) => p.pageNumber)
    .filter((n) => {
      const a = assets.get(n);
      return !a?.fontObjectKey || !a.fontCheckedAt || a.fontCheckedAt.getTime() < cutoff;
    });
  const out = { checked: 0, changed: 0, failed: 0, remaining: 0 };
  let next = 0;
  async function worker() {
    for (;;) {
      if (Date.now() > deps.deadline - FONT_MIN_MS) return;
      const i = next++;
      if (i >= due.length) return;
      const page = due[i];
      const a = assets.get(page);
      try {
        const res = await client.pageFont(page, a?.fontObjectKey ? (a.fontEtag ?? null) : null);
        const at = now();
        if (res.status === 304) {
          await db.quranPageAsset.update({ where: { pageNumber: page }, data: { fontCheckedAt: at } });
        } else {
          if (res.bytes.byteLength === 0 || res.bytes.byteLength > MAX_QURAN_FONT_BYTES) throw new QuranFoundationError("font_size");
          const sha = createHash("sha256").update(res.bytes).digest("hex");
          if (a?.fontObjectKey && a.fontSha256 === sha) {
            await db.quranPageAsset.update({ where: { pageNumber: page }, data: { fontEtag: res.etag, fontCheckedAt: at } });
          } else {
            const key = newQuranFontObjectKey();
            await storage.putObject(QURAN_FONT_BUCKET, key, res.bytes, QURAN_FONT_MIME_TYPE);
            const data = { fontObjectKey: key, fontSha256: sha, fontByteSize: res.bytes.byteLength, fontEtag: res.etag, fontFetchedAt: at, fontCheckedAt: at };
            await db.quranPageAsset.upsert({ where: { pageNumber: page }, create: { pageNumber: page, ...data }, update: data });
            if (a?.fontObjectKey) await storage.deleteObject(QURAN_FONT_BUCKET, a.fontObjectKey);
            out.changed++;
          }
        }
        out.checked++;
      } catch (e) {
        out.failed++;
        if (!(e instanceof QuranFoundationError)) console.error("[quran-sync] font", page, e);
      }
    }
  }
  await Promise.all(Array.from({ length: FONT_CONCURRENCY }, worker));
  out.remaining = Math.max(0, due.length - out.checked - out.failed);
  return out;
}

/** The resources we keep: the text, the mushaf, and every Quran Foundation reciter added. */
export async function quranResources(db: PrismaClient | Tx): Promise<string[]> {
  const reciters = await db.quranReciter.findMany({ where: { qfRecitationId: { not: null } }, select: { qfRecitationId: true }, orderBy: { createdAt: "asc" } });
  return [QF_CORE_RESOURCE, QF_MUSHAF_RESOURCE, ...reciters.map((r) => qfRecitationResource(r.qfRecitationId!))];
}

async function takeLock(db: PrismaClient, now: Date): Promise<boolean> {
  await db.quranSyncState.upsert({ where: { resource: LOCK_RESOURCE }, create: { resource: LOCK_RESOURCE }, update: {} });
  const { count } = await db.quranSyncState.updateMany({
    where: { resource: LOCK_RESOURCE, OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: new Date(now.getTime() - LOCK_LEASE_MS) } }] },
    data: { lastAttemptAt: now },
  });
  return count === 1;
}

async function releaseLock(db: PrismaClient) {
  await db.quranSyncState.updateMany({ where: { resource: LOCK_RESOURCE }, data: { lastAttemptAt: null } });
}

/**
 * One sync run. `actor` is the Super Admin pressing "Sync now", or null for the scheduled job
 * (whose route checked the job secret first).
 */
export async function runQuranSync(deps: SyncDeps, actor: Actor | null): Promise<SyncSummary> {
  if (actor && !canManageQuran(actor)) throw new AuthorizationError();
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const empty: SyncSummary = { busy: true, resources: [], pagesRefreshed: false, fonts: { checked: 0, changed: 0, failed: 0, remaining: 0 }, done: false };
  if (!(await takeLock(db, now()))) return empty;
  try {
    const resources: ResourceResult[] = [];
    let layoutChanged = false;
    for (const resource of await quranResources(db)) {
      const { changed, ...r } = await syncResource(deps, resource);
      resources.push(r);
      if (changed && (resource === QF_CORE_RESOURCE || resource === QF_MUSHAF_RESOURCE)) layoutChanged = true;
    }
    const assetCount = await db.quranPageAsset.count({ where: { layoutSha256: { not: null } } });
    const pageCount = await db.quranMushafPage.count();
    const pagesRefreshed = layoutChanged || assetCount < pageCount;
    if (pagesRefreshed) await refreshPageAssets(db);
    const fonts = await syncPageFonts(deps);
    const done = resources.every((r) => r.status !== "deferred" && r.status !== "failed") && fonts.remaining === 0 && fonts.failed === 0;
    const coreState = await db.quranSyncState.findUniqueOrThrow({ where: { resource: QF_CORE_RESOURCE }, select: { id: true } });
    await recordAudit(db, {
      actorId: actor?.profileId ?? null,
      tenantId: null,
      action: "QURAN_SYNC_RUN",
      targetType: "QURAN_SYNC_STATE",
      targetId: coreState.id,
      metadata: {
        trigger: actor ? "super_admin" : "schedule",
        failed: resources.filter((r) => r.status === "failed").length,
        changed: resources.filter((r) => r.status === "bootstrapped" || r.status === "updated").length,
        fontsChanged: fonts.changed,
        done,
      },
      now: now(),
    });
    return { busy: false, resources, pagesRefreshed, fonts, done };
  } finally {
    await releaseLock(db);
  }
}

export type QuranSyncStatus = {
  resources: { resource: string; lastSuccessAt: Date | null; lastError: string | null; synced: boolean }[];
  counts: { chapters: number; verses: number; pages: number; fonts: number };
  /** When the oldest kept resource last synced successfully (null: never). */
  lastSuccessAt: Date | null;
  overdue: boolean;
};

export async function quranSyncStatus(db: PrismaClient, actor: Actor, now: Date = new Date()): Promise<QuranSyncStatus> {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const names = await quranResources(db);
  const states = new Map((await db.quranSyncState.findMany({ where: { resource: { in: names } } })).map((s) => [s.resource, s]));
  const resources = names.map((resource) => {
    const s = states.get(resource);
    return { resource, lastSuccessAt: s?.lastSuccessAt ?? null, lastError: s?.lastError ?? null, synced: Boolean(s?.syncToken) };
  });
  const [chapters, verses, pages, fonts] = await Promise.all([
    db.quranChapter.count(),
    db.quranVerse.count(),
    db.quranMushafPage.count(),
    db.quranPageAsset.count({ where: { fontObjectKey: { not: null } } }),
  ]);
  const times = resources.map((r) => r.lastSuccessAt);
  const lastSuccessAt = times.some((t) => t === null) ? null : new Date(Math.min(...times.map((t) => t!.getTime())));
  return { resources, counts: { chapters, verses, pages, fonts }, lastSuccessAt, overdue: !lastSuccessAt || now.getTime() - lastSuccessAt.getTime() > SYNC_OVERDUE_MS };
}
