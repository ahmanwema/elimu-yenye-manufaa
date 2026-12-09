import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { compareRefs, nextWordRef, pieceGaps, pieceWindow, stripTajweedMarkup, type VerseTiming, type WordRef } from "@/lib/quran-layout";
import { canManageQuran, canReadQuran } from "@/server/authz/quran";
import { AuthorizationError, type Actor } from "@/server/authz/policy";
import { isAllowedAudioUrl } from "@/server/quran/qf-client";
import {
  MAX_QURAN_AUDIO_BYTES,
  newQuranAudioObjectKey,
  QURAN_AUDIO_BUCKET,
  QURAN_AUDIO_MIME_TYPES,
  type ObjectStorage,
} from "@/server/storage/object-storage";
import type { PieceAudio, PieceEditor, StudyPiece, StudySession } from "@/lib/quran-types";
import { recordAudit, type Tx } from "./audit";
import { DomainError } from "./errors";
import { openPages } from "./quran";

/**
 * Reciters, audio pieces and self-study (stage Q1, A165, A166, A169 A).
 *
 * A piece runs from a word to a word of one surah. Pieces never overlap and are numbered in reading
 * order. The Super Admin may remove any piece; that leaves a gap, and the next piece added fills the
 * first gap: it starts where the gap starts and may not run past it (the Super Admin only chooses
 * where a piece ENDS). With no gap left, pieces follow each other from the surah's first word to its
 * last. Two kinds of reciter:
 * - UPLOAD: the Super Admin uploads each piece's audio (private quran-audio bucket);
 * - QURAN_FOUNDATION: the surah's recitation file, cut by its word timings. A surah with no saved
 *   pieces plays one piece per ayah.
 * Self-study is private: a person's place is read and written only by that person.
 */

export type { PieceAudio, PieceEditor, StudyPiece, StudySession } from "@/lib/quran-types";

export const PIECE_AUDIO_URL_TTL_SECONDS = 120;
const MAX_PIECES_PER_CHAPTER = 1000;

const uuid = z.uuid();
const chapterNo = z.coerce.number().int().min(1).max(114);

type ReciterRow = { id: string; name: string; source: string; qfRecitationId: number | null; active: boolean };

async function loadReciter(db: PrismaClient, reciterId: unknown): Promise<ReciterRow> {
  const id = uuid.safeParse(reciterId);
  if (!id.success) throw new DomainError("invalid_input");
  const r = await db.quranReciter.findUnique({ where: { id: id.data }, select: { id: true, name: true, source: true, qfRecitationId: true, active: true } });
  if (!r) throw new DomainError("not_found");
  return r;
}

/** Words per ayah of a surah (ayah-end markers excluded), and the ayah texts. */
async function chapterWords(db: PrismaClient, chapter: number) {
  const c = await db.quranChapter.findUnique({ where: { id: chapter }, select: { id: true, nameArabic: true, nameSimple: true, versesCount: true } });
  if (!c) throw new DomainError("not_found");
  const verses = await db.quranVerse.findMany({ where: { chapterId: chapter }, orderBy: { verseNumber: "asc" }, select: { id: true, verseNumber: true, textUthmani: true } });
  const words = await db.quranWord.findMany({ where: { chapterId: chapter, charType: "word" }, select: { verseKey: true, position: true, textTajweed: true } });
  const count = new Map<number, number>();
  const textOf = new Map<string, string>();
  for (const w of words) {
    const v = Number(w.verseKey.split(":")[1]);
    count.set(v, Math.max(count.get(v) ?? 0, w.position));
    textOf.set(`${v}:${w.position}`, stripTajweedMarkup(w.textTajweed));
  }
  return { chapter: c, verses, wordsIn: (v: number) => count.get(v) ?? 0, wordText: (v: number, p: number) => textOf.get(`${v}:${p}`) ?? "" };
}

/** The page of each word of a surah ("verse:position" → page). */
async function chapterPages(db: PrismaClient, verses: { id: number; verseNumber: number }[]) {
  const numberOf = new Map(verses.map((v) => [v.id, v.verseNumber]));
  const rows = await db.quranMushafWord.findMany({ where: { verseId: { in: verses.map((v) => v.id) }, charType: "word" }, select: { verseId: true, positionInVerse: true, pageNumber: true } });
  return new Map(rows.map((r) => [`${numberOf.get(r.verseId)}:${r.positionInVerse}`, r.pageNumber]));
}

const nextRef = nextWordRef;

/** The first stretch of a surah no saved piece covers (where the next piece goes), and how many pieces there are. */
async function firstGap(db: PrismaClient, reciterId: string, chapter: number, info: Awaited<ReturnType<typeof chapterWords>>) {
  const saved = await db.quranAudioPiece.findMany({ where: { reciterId, chapterId: chapter }, orderBy: [{ startVerse: "asc" }, { startWord: "asc" }], select: { startVerse: true, startWord: true, endVerse: true, endWord: true } });
  const pieces = saved.map((p) => ({ start: { verse: p.startVerse, word: p.startWord }, end: { verse: p.endVerse, word: p.endWord } }));
  return { gap: pieceGaps(pieces, info.wordsIn, info.chapter.versesCount)[0] ?? null, count: saved.length };
}

/** Above every real ordinal (at most MAX_PIECES_PER_CHAPTER): renumbering passes through it. */
const ORDINAL_SHIFT = 100_000;

/**
 * Numbers a surah's pieces 1..n in reading order. Every ordinal is first moved above any real one,
 * so the (reciter, surah, ordinal) unique index never sees two pieces on one number.
 */
async function renumber(tx: Tx, reciterId: string, chapter: number) {
  await tx.quranAudioPiece.updateMany({ where: { reciterId, chapterId: chapter }, data: { ordinal: { increment: ORDINAL_SHIFT } } });
  await tx.$executeRaw`UPDATE quran_audio_pieces AS p SET ordinal = r.n FROM (SELECT id, (row_number() OVER (ORDER BY start_verse, start_word))::int AS n FROM quran_audio_pieces WHERE reciter_id = ${reciterId}::uuid AND chapter_id = ${chapter}) AS r WHERE p.id = r.id`;
}

async function chapterTimings(db: PrismaClient, recitationId: number, chapter: number) {
  const [file, rows] = await Promise.all([
    db.quranRecitationFile.findUnique({ where: { recitationId_chapterId: { recitationId, chapterId: chapter } }, select: { audioUrl: true, durationMs: true } }),
    db.quranRecitationTiming.findMany({ where: { recitationId, chapterId: chapter }, select: { verseKey: true, fromMs: true, toMs: true, segments: true } }),
  ]);
  const byVerse = new Map<number, VerseTiming>(rows.map((r) => [Number(r.verseKey.split(":")[1]), { fromMs: r.fromMs, toMs: r.toMs, segments: (r.segments ?? []) as number[][] }]));
  return { file, byVerse };
}

export { pieceWindow };

/**
 * The pieces of a surah for a reciter: the saved ones, or — for a Quran Foundation reciter with
 * none saved — one per ayah. No authorization here (callers authorize).
 */
async function piecesOf(db: PrismaClient, reciter: ReciterRow, chapter: number, open: Set<number> | "all"): Promise<{ pieces: StudyPiece[]; info: Awaited<ReturnType<typeof chapterWords>> }> {
  const info = await chapterWords(db, chapter);
  const pages = await chapterPages(db, info.verses);
  const saved = await db.quranAudioPiece.findMany({ where: { reciterId: reciter.id, chapterId: chapter }, orderBy: { ordinal: "asc" } });
  const timings = reciter.qfRecitationId !== null ? await chapterTimings(db, reciter.qfRecitationId, chapter) : null;
  const qfUrl = `/api/quran/audio/qf/${reciter.id}/${chapter}`;
  const pageOf = (r: WordRef) => pages.get(`${r.verse}:${r.word}`) ?? null;
  const isOpen = (p: number | null) => p !== null && (open === "all" || open.has(p));
  let pieces: StudyPiece[];
  if (saved.length > 0) {
    pieces = saved.map((p) => {
      const start = { verse: p.startVerse, word: p.startWord };
      const end = { verse: p.endVerse, word: p.endWord };
      let audio: PieceAudio = null;
      if (reciter.source === "UPLOAD") audio = p.finalizedAt ? { kind: "upload", url: `/api/quran/audio/piece/${p.id}` } : null;
      else if (p.startMs !== null && p.endMs !== null && timings?.file) audio = { kind: "qf", url: qfUrl, startMs: p.startMs, endMs: p.endMs };
      return { id: p.id, ordinal: p.ordinal, start, end, text: p.text, page: pageOf(start), open: isOpen(pageOf(start)), audio };
    });
  } else if (timings?.file) {
    pieces = info.verses.map((v, i) => {
      const start = { verse: v.verseNumber, word: 1 };
      const end = { verse: v.verseNumber, word: info.wordsIn(v.verseNumber) };
      const w = pieceWindow(timings.byVerse, start, end, info.wordsIn);
      return { id: null, ordinal: i + 1, start, end, text: v.textUthmani, page: pageOf(start), open: isOpen(pageOf(start)), audio: w ? { kind: "qf", url: qfUrl, ...w } : null };
    });
  } else pieces = [];
  return { pieces, info };
}

// --- Reciters (Super Admin) ---------------------------------------------------------------------

const reciterSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("UPLOAD"), name: z.string().trim().min(1).max(120), permissionNote: z.string().trim().min(1).max(1000) }),
  z.object({ source: z.literal("QURAN_FOUNDATION"), name: z.string().trim().min(1).max(120), permissionNote: z.string().trim().min(1).max(1000), qfRecitationId: z.coerce.number().int().min(1) }),
]);

/** Adds a reciter. A Quran Foundation reciter is fetched by the next sync. */
export async function createReciter(db: PrismaClient, actor: Actor, input: unknown, now: Date = new Date()) {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = reciterSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const d = parsed.data;
  const qfRecitationId = d.source === "QURAN_FOUNDATION" ? d.qfRecitationId : null;
  if (qfRecitationId !== null && (await db.quranReciter.findUnique({ where: { qfRecitationId }, select: { id: true } }))) throw new DomainError("conflict");
  const r = await db.quranReciter.create({ data: { name: d.name, source: d.source, qfRecitationId, permissionNote: d.permissionNote, createdById: actor.profileId, createdAt: now } });
  await recordAudit(db, { actorId: actor.profileId, tenantId: null, action: "QURAN_RECITER_SAVED", targetType: "QURAN_RECITER", targetId: r.id, metadata: { source: d.source, op: "create" }, now });
  return { reciterId: r.id };
}

export async function setReciterActive(db: PrismaClient, actor: Actor, input: unknown, now: Date = new Date()) {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = z.object({ reciterId: uuid, active: z.boolean() }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const r = await loadReciter(db, parsed.data.reciterId);
  await db.quranReciter.update({ where: { id: r.id }, data: { active: parsed.data.active } });
  await recordAudit(db, { actorId: actor.profileId, tenantId: null, action: "QURAN_RECITER_SAVED", targetType: "QURAN_RECITER", targetId: r.id, metadata: { op: parsed.data.active ? "activate" : "deactivate" }, now });
}

export type ReciterSummary = { id: string; name: string; source: string; qfRecitationId: number | null; active: boolean; permissionNote: string; surahsWithPieces: number; synced: boolean };

export async function listRecitersForAdmin(db: PrismaClient, actor: Actor): Promise<ReciterSummary[]> {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const rows = await db.quranReciter.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true, source: true, qfRecitationId: true, active: true, permissionNote: true } });
  const out: ReciterSummary[] = [];
  for (const r of rows) {
    const chapters = await db.quranAudioPiece.groupBy({ by: ["chapterId"], where: { reciterId: r.id } });
    const synced = r.qfRecitationId === null ? true : (await db.quranRecitationFile.count({ where: { recitationId: r.qfRecitationId } })) > 0;
    out.push({ ...r, surahsWithPieces: chapters.length, synced });
  }
  return out;
}

/** Reciters a student may choose: active, and for Quran Foundation ones, already synced. */
export async function listStudyReciters(db: PrismaClient, actor: Actor): Promise<{ id: string; name: string; source: string }[]> {
  if (!canReadQuran(actor)) throw new AuthorizationError();
  const rows = await db.quranReciter.findMany({ where: { active: true }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, source: true, qfRecitationId: true } });
  const out: { id: string; name: string; source: string }[] = [];
  for (const r of rows) {
    if (r.qfRecitationId !== null && (await db.quranRecitationFile.count({ where: { recitationId: r.qfRecitationId } })) === 0) continue;
    if (r.qfRecitationId === null && (await db.quranAudioPiece.count({ where: { reciterId: r.id, finalizedAt: { not: null } } })) === 0) continue;
    out.push({ id: r.id, name: r.name, source: r.source });
  }
  return out;
}

// --- Pieces (Super Admin) -----------------------------------------------------------------------

export async function pieceEditor(db: PrismaClient, actor: Actor, input: unknown): Promise<PieceEditor> {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = z.object({ reciterId: uuid, chapter: chapterNo }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const reciter = await loadReciter(db, parsed.data.reciterId);
  const chapter = parsed.data.chapter;
  const saved = await db.quranAudioPiece.findMany({ where: { reciterId: reciter.id, chapterId: chapter }, orderBy: { ordinal: "asc" }, select: { id: true, finalizedAt: true } });
  const { pieces, info } = await piecesOf(db, reciter, chapter, "all");
  const uploaded = new Map(saved.map((s) => [s.id, s.finalizedAt !== null]));
  const { gap } = await firstGap(db, reciter.id, chapter, info);
  const nextStart = gap?.start ?? null;
  const hasTimings = reciter.qfRecitationId !== null && (await db.quranRecitationTiming.count({ where: { recitationId: reciter.qfRecitationId, chapterId: chapter } })) > 0;
  const pages = await chapterPages(db, info.verses);
  let qf: PieceEditor["qf"] = null;
  if (reciter.qfRecitationId !== null && hasTimings) {
    const t = await chapterTimings(db, reciter.qfRecitationId, chapter);
    if (t.file) qf = { url: `/api/quran/audio/qf/${reciter.id}/${chapter}`, timings: Object.fromEntries(t.byVerse) };
  }
  const others = await db.quranReciter.findMany({ where: { id: { not: reciter.id }, pieces: { some: {} } }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  return {
    qf,
    others,
    firstPage: pages.get("1:1") ?? null,
    nextStartPage: nextStart ? (pages.get(`${nextStart.verse}:${nextStart.word}`) ?? null) : null,
    reciter: { id: reciter.id, name: reciter.name, source: reciter.source },
    chapter: info.chapter,
    pieces: saved.length ? pieces.map((p) => ({ ...p, uploaded: p.id ? (uploaded.get(p.id) ?? false) : false })) : [],
    nextStart,
    nextEnd: gap?.end ?? null,
    wordsPerVerse: Array.from({ length: info.chapter.versesCount }, (_, i) => info.wordsIn(i + 1)),
    hasTimings,
  };
}

const addSchema = z.object({
  reciterId: uuid,
  chapter: chapterNo,
  endVerse: z.coerce.number().int().min(1),
  endWord: z.coerce.number().int().min(1),
  /** Typed by the Super Admin (A166); when left empty the words' own text is used. */
  text: z.string().trim().max(4000).optional(),
  /**
   * The piece starts at the first word of the chosen word's ayah, and every ayah between the
   * previous piece and it becomes a piece of its own (each with the ayah's text).
   */
  fillBefore: z.boolean().optional(),
});

/** Adds a piece in the surah's first gap, ending at the chosen word (see fillBefore). */
export async function addPiece(db: PrismaClient, actor: Actor, input: unknown, now: Date = new Date()): Promise<{ pieceId: string }> {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = addSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const d = parsed.data;
  if (d.fillBefore) return addPieceAfterWholeAyahs(db, actor, d, now);
  const reciter = await loadReciter(db, d.reciterId);
  const info = await chapterWords(db, d.chapter);
  const end = { verse: d.endVerse, word: d.endWord };
  if (end.verse > info.chapter.versesCount || end.word > info.wordsIn(end.verse)) throw new DomainError("invalid_input");
  const { gap, count } = await firstGap(db, reciter.id, d.chapter, info);
  if (!gap || compareRefs(end, gap.start) < 0 || compareRefs(end, gap.end) > 0) throw new DomainError("invalid_input");
  const start = gap.start;
  if (count >= MAX_PIECES_PER_CHAPTER) throw new DomainError("limit_exceeded");
  let window: { startMs: number; endMs: number } | null = null;
  if (reciter.qfRecitationId !== null) {
    const t = await chapterTimings(db, reciter.qfRecitationId, d.chapter);
    window = pieceWindow(t.byVerse, start, end, info.wordsIn);
    if (!window) throw new DomainError("invalid_state");
  }
  let text = d.text ?? "";
  if (!text) {
    const parts: string[] = [];
    for (let r: WordRef | null = start; r && compareRefs(r, end) <= 0; r = nextRef(r, info.wordsIn, info.chapter.versesCount)) parts.push(info.wordText(r.verse, r.word));
    text = parts.join(" ").trim();
  }
  if (!text) throw new DomainError("invalid_input");
  const data = {
    reciterId: reciter.id,
    chapterId: d.chapter,
    startVerse: start.verse,
    startWord: start.word,
    endVerse: end.verse,
    endWord: end.word,
    text,
    startMs: window?.startMs ?? null,
    endMs: window?.endMs ?? null,
    createdById: actor.profileId,
    createdAt: now,
  };
  // After the last piece it takes the next number; in a gap it is placed, then the surah renumbered.
  const atEnd = compareRefs(gap.end, { verse: info.chapter.versesCount, word: info.wordsIn(info.chapter.versesCount) }) === 0;
  const piece = atEnd
    ? await db.quranAudioPiece.create({ data: { ...data, ordinal: count + 1 }, select: { id: true } })
    : await db.$transaction(async (tx) => {
        const created = await tx.quranAudioPiece.create({ data: { ...data, ordinal: ORDINAL_SHIFT - 1 }, select: { id: true } });
        await renumber(tx, reciter.id, d.chapter);
        return created;
      });
  await recordAudit(db, { actorId: actor.profileId, tenantId: null, action: "QURAN_PIECES_CHANGED", targetType: "QURAN_RECITER", targetId: reciter.id, metadata: { chapter: d.chapter, op: "add" }, now });
  return { pieceId: piece.id };
}

/**
 * fillBefore: the ayahs from the next start up to the chosen word's ayah become one piece each
 * (a start inside an ayah ends with that ayah), then the chosen piece runs from the first word of
 * its ayah. Everything is checked before anything is saved.
 */
async function addPieceAfterWholeAyahs(db: PrismaClient, actor: Actor, d: z.infer<typeof addSchema>, now: Date): Promise<{ pieceId: string }> {
  const reciter = await loadReciter(db, d.reciterId);
  const info = await chapterWords(db, d.chapter);
  const end = { verse: d.endVerse, word: d.endWord };
  if (end.verse > info.chapter.versesCount || end.word > info.wordsIn(end.verse)) throw new DomainError("invalid_input");
  const { gap, count } = await firstGap(db, reciter.id, d.chapter, info);
  if (!gap || compareRefs(end, gap.start) < 0 || compareRefs(end, gap.end) > 0) throw new DomainError("invalid_input");
  const start = gap.start;
  if (end.verse <= start.verse) return addPiece(db, actor, { reciterId: d.reciterId, chapter: d.chapter, endVerse: end.verse, endWord: end.word, text: d.text }, now);
  const plan: { endVerse: number; endWord: number; text?: string; startVerse: number; startWord: number }[] = [];
  for (let v = start.verse, w = start.word; v < end.verse; v++, w = 1) {
    plan.push({ startVerse: v, startWord: w, endVerse: v, endWord: info.wordsIn(v), text: w === 1 ? info.verses.find((x) => x.verseNumber === v)?.textUthmani : undefined });
  }
  plan.push({ startVerse: end.verse, startWord: 1, endVerse: end.verse, endWord: end.word, text: d.text });
  if (count + plan.length > MAX_PIECES_PER_CHAPTER) throw new DomainError("limit_exceeded");
  if (reciter.qfRecitationId !== null) {
    const t = await chapterTimings(db, reciter.qfRecitationId, d.chapter);
    for (const p of plan) if (!pieceWindow(t.byVerse, { verse: p.startVerse, word: p.startWord }, { verse: p.endVerse, word: p.endWord }, info.wordsIn)) throw new DomainError("invalid_state");
  }
  let pieceId = "";
  for (const p of plan) pieceId = (await addPiece(db, actor, { reciterId: d.reciterId, chapter: d.chapter, endVerse: p.endVerse, endWord: p.endWord, text: p.text }, now)).pieceId;
  return { pieceId };
}

/**
 * Quran Foundation reciter: fills every gap of the surah with one piece per ayah (a piece that
 * would start inside an ayah ends with that ayah; one that would run into the next saved piece ends
 * just before it).
 */
export async function fillPiecesPerAyah(db: PrismaClient, actor: Actor, input: unknown, now: Date = new Date()) {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = z.object({ reciterId: uuid, chapter: chapterNo }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const reciter = await loadReciter(db, parsed.data.reciterId);
  if (reciter.qfRecitationId === null) throw new DomainError("invalid_state");
  const info = await chapterWords(db, parsed.data.chapter);
  let added = 0;
  for (;;) {
    const { gap } = await firstGap(db, reciter.id, parsed.data.chapter, info);
    if (!gap) break;
    const start = gap.start;
    const end = gap.end.verse === start.verse ? gap.end : { verse: start.verse, word: info.wordsIn(start.verse) };
    const whole = start.word === 1 && end.word === info.wordsIn(start.verse);
    const verse = info.verses.find((v) => v.verseNumber === start.verse);
    await addPiece(db, actor, { reciterId: reciter.id, chapter: parsed.data.chapter, endVerse: end.verse, endWord: end.word, text: whole ? verse?.textUthmani : undefined }, now);
    added++;
  }
  return { added };
}

/**
 * Copies the pieces another reciter already has (same words, same text) so a surah is cut once for
 * every reciter. A Quran Foundation reciter's windows come from ITS OWN word timings. A surah that
 * already has pieces for the reciter is left alone, and so is one whose timings are missing; both
 * are reported. Uploaded reciters get the pieces without audio, to upload one by one.
 */
export async function copyPieces(db: PrismaClient, actor: Actor, input: unknown, now: Date = new Date()): Promise<{ copied: number[]; skipped: number[] }> {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = z.object({ fromReciterId: uuid, toReciterId: uuid, chapter: chapterNo.optional() }).safeParse(input);
  if (!parsed.success || parsed.data.fromReciterId === parsed.data.toReciterId) throw new DomainError("invalid_input");
  const from = await loadReciter(db, parsed.data.fromReciterId);
  const to = await loadReciter(db, parsed.data.toReciterId);
  const chapters = parsed.data.chapter
    ? [parsed.data.chapter]
    : (await db.quranAudioPiece.findMany({ where: { reciterId: from.id }, distinct: ["chapterId"], orderBy: { chapterId: "asc" }, select: { chapterId: true } })).map((r) => r.chapterId);
  const copied: number[] = [];
  const skipped: number[] = [];
  for (const chapter of chapters) {
    const source = await db.quranAudioPiece.findMany({ where: { reciterId: from.id, chapterId: chapter }, orderBy: { ordinal: "asc" } });
    if (source.length === 0 || (await db.quranAudioPiece.count({ where: { reciterId: to.id, chapterId: chapter } })) > 0) {
      skipped.push(chapter);
      continue;
    }
    let windows: ({ startMs: number; endMs: number } | null)[] = source.map(() => null);
    if (to.qfRecitationId !== null) {
      const info = await chapterWords(db, chapter);
      const t = await chapterTimings(db, to.qfRecitationId, chapter);
      windows = source.map((p) => pieceWindow(t.byVerse, { verse: p.startVerse, word: p.startWord }, { verse: p.endVerse, word: p.endWord }, info.wordsIn));
      if (windows.some((w) => !w)) {
        skipped.push(chapter);
        continue;
      }
    }
    await db.quranAudioPiece.createMany({
      data: source.map((p, i) => ({
        reciterId: to.id,
        chapterId: chapter,
        ordinal: p.ordinal,
        startVerse: p.startVerse,
        startWord: p.startWord,
        endVerse: p.endVerse,
        endWord: p.endWord,
        text: p.text,
        startMs: windows[i]?.startMs ?? null,
        endMs: windows[i]?.endMs ?? null,
        createdById: actor.profileId,
        createdAt: now,
      })),
    });
    copied.push(chapter);
  }
  if (copied.length) await recordAudit(db, { actorId: actor.profileId, tenantId: null, action: "QURAN_PIECES_CHANGED", targetType: "QURAN_RECITER", targetId: to.id, metadata: { op: "copy", from: from.id, chapters: copied.length }, now });
  return { copied, skipped };
}

/**
 * Removes one piece of a surah (and its audio, if it had any). A piece from the middle leaves a gap
 * where the next piece added goes; the pieces after it are renumbered.
 */
export async function removePiece(db: PrismaClient, storage: ObjectStorage, actor: Actor, input: unknown, now: Date = new Date()) {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = z.object({ pieceId: uuid }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const piece = await db.quranAudioPiece.findUnique({ where: { id: parsed.data.pieceId }, select: { id: true, reciterId: true, chapterId: true, storageObjectKey: true } });
  if (!piece) throw new DomainError("not_found");
  await db.$transaction(async (tx) => {
    await tx.quranAudioPiece.delete({ where: { id: piece.id } });
    await renumber(tx, piece.reciterId, piece.chapterId);
  });
  if (piece.storageObjectKey) await storage.deleteObject(QURAN_AUDIO_BUCKET, piece.storageObjectKey);
  await recordAudit(db, { actorId: actor.profileId, tenantId: null, action: "QURAN_PIECES_CHANGED", targetType: "QURAN_RECITER", targetId: piece.reciterId, metadata: { chapter: piece.chapterId, op: "remove" }, now });
}

export async function updatePieceText(db: PrismaClient, actor: Actor, input: unknown, now: Date = new Date()) {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = z.object({ pieceId: uuid, text: z.string().trim().min(1).max(4000) }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const p = await db.quranAudioPiece.findUnique({ where: { id: parsed.data.pieceId }, select: { id: true, reciterId: true, chapterId: true } });
  if (!p) throw new DomainError("not_found");
  await db.quranAudioPiece.update({ where: { id: p.id }, data: { text: parsed.data.text } });
  await recordAudit(db, { actorId: actor.profileId, tenantId: null, action: "QURAN_PIECES_CHANGED", targetType: "QURAN_RECITER", targetId: p.reciterId, metadata: { chapter: p.chapterId, op: "text" }, now });
}

async function loadUploadPiece(db: PrismaClient, pieceId: unknown) {
  const id = uuid.safeParse(pieceId);
  if (!id.success) throw new DomainError("invalid_input");
  const p = await db.quranAudioPiece.findUnique({ where: { id: id.data }, select: { id: true, reciterId: true, chapterId: true, storageObjectKey: true, finalizedAt: true, reciter: { select: { source: true } } } });
  if (!p) throw new DomainError("not_found");
  if (p.reciter.source !== "UPLOAD") throw new DomainError("invalid_state");
  return p;
}

/** A signed upload URL for a piece's audio. A new upload replaces the old audio. */
export async function reservePieceUpload(db: PrismaClient, storage: ObjectStorage, actor: Actor, input: unknown) {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = z.object({ pieceId: uuid, mimeType: z.enum(QURAN_AUDIO_MIME_TYPES) }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const p = await loadUploadPiece(db, parsed.data.pieceId);
  const key = newQuranAudioObjectKey();
  await db.quranAudioPiece.update({ where: { id: p.id }, data: { storageObjectKey: key, mimeType: parsed.data.mimeType, byteSize: null, finalizedAt: null } });
  if (p.storageObjectKey) await storage.deleteObject(QURAN_AUDIO_BUCKET, p.storageObjectKey);
  const { url } = await storage.createSignedUploadUrl(QURAN_AUDIO_BUCKET, key);
  return { uploadUrl: url };
}

/** The upload finished: check what was stored, then the piece can be played. */
export async function finishPieceUpload(db: PrismaClient, storage: ObjectStorage, actor: Actor, input: unknown, now: Date = new Date()) {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = z.object({ pieceId: uuid }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const p = await loadUploadPiece(db, parsed.data.pieceId);
  if (!p.storageObjectKey) throw new DomainError("invalid_state");
  if (p.finalizedAt) return;
  const stat = await storage.statObject(QURAN_AUDIO_BUCKET, p.storageObjectKey);
  if (!stat.exists || stat.byteSize <= 0 || stat.byteSize > MAX_QURAN_AUDIO_BYTES) throw new DomainError("invalid_media");
  await db.quranAudioPiece.update({ where: { id: p.id }, data: { byteSize: stat.byteSize, finalizedAt: now } });
  await recordAudit(db, { actorId: actor.profileId, tenantId: null, action: "QURAN_PIECES_CHANGED", targetType: "QURAN_RECITER", targetId: p.reciterId, metadata: { chapter: p.chapterId, op: "audio" }, now });
}

// --- Self-study (every reader) ------------------------------------------------------------------

export async function studyChapter(db: PrismaClient, actor: Actor, input: unknown): Promise<StudySession> {
  if (!canReadQuran(actor)) throw new AuthorizationError();
  const parsed = z.object({ reciterId: uuid, chapter: chapterNo }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const reciter = await loadReciter(db, parsed.data.reciterId);
  const admin = canManageQuran(actor);
  if (!reciter.active && !admin) throw new DomainError("not_found");
  const { pieces, info } = await piecesOf(db, reciter, parsed.data.chapter, admin ? "all" : await openPages(db));
  const pos = await db.quranStudyPosition.findUnique({
    where: { profileId_reciterId_chapterId: { profileId: actor.profileId, reciterId: reciter.id, chapterId: parsed.data.chapter } },
    select: { ordinal: true },
  });
  const resume = pos && pos.ordinal <= pieces.length ? pos.ordinal : 1;
  return { reciter: { id: reciter.id, name: reciter.name, source: reciter.source }, chapter: { id: info.chapter.id, nameArabic: info.chapter.nameArabic, nameSimple: info.chapter.nameSimple }, pieces, resume };
}

/** Remembers where this person is (their own row only). */
export async function recordStudyPosition(db: PrismaClient, actor: Actor, input: unknown, now: Date = new Date()) {
  if (!canReadQuran(actor)) throw new AuthorizationError();
  const parsed = z.object({ reciterId: uuid, chapter: chapterNo, ordinal: z.coerce.number().int().min(1).max(MAX_PIECES_PER_CHAPTER) }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const reciter = await loadReciter(db, parsed.data.reciterId);
  const where = { profileId_reciterId_chapterId: { profileId: actor.profileId, reciterId: reciter.id, chapterId: parsed.data.chapter } };
  await db.quranStudyPosition.upsert({
    where,
    create: { profileId: actor.profileId, reciterId: reciter.id, chapterId: parsed.data.chapter, ordinal: parsed.data.ordinal, updatedAt: now },
    update: { ordinal: parsed.data.ordinal, updatedAt: now },
  });
}

export type RecentStudy = { reciterId: string; reciterName: string; chapter: number; nameSimple: string; nameArabic: string; ordinal: number; updatedAt: Date };

/** This person's own recent places (for "continue"). */
export async function myRecentStudy(db: PrismaClient, actor: Actor, limit = 3): Promise<RecentStudy[]> {
  if (!canReadQuran(actor)) throw new AuthorizationError();
  const rows = await db.quranStudyPosition.findMany({
    where: { profileId: actor.profileId, reciter: { active: true } },
    orderBy: { updatedAt: "desc" },
    take: limit,
    select: { reciterId: true, chapterId: true, ordinal: true, updatedAt: true, reciter: { select: { name: true } } },
  });
  const chapters = new Map((await db.quranChapter.findMany({ where: { id: { in: rows.map((r) => r.chapterId) } }, select: { id: true, nameSimple: true, nameArabic: true } })).map((c) => [c.id, c]));
  return rows.map((r) => ({ reciterId: r.reciterId, reciterName: r.reciter.name, chapter: r.chapterId, nameSimple: chapters.get(r.chapterId)?.nameSimple ?? "", nameArabic: chapters.get(r.chapterId)?.nameArabic ?? "", ordinal: r.ordinal, updatedAt: r.updatedAt }));
}

/** May this person hear this uploaded piece? Returns where it is stored. */
export async function authorizePieceAudio(db: PrismaClient, actor: Actor, pieceId: unknown) {
  if (!canReadQuran(actor)) throw new AuthorizationError();
  const id = uuid.safeParse(pieceId);
  if (!id.success) throw new AuthorizationError();
  const p = await db.quranAudioPiece.findUnique({
    where: { id: id.data },
    select: { chapterId: true, startVerse: true, startWord: true, storageObjectKey: true, finalizedAt: true, reciter: { select: { active: true } } },
  });
  if (!p?.storageObjectKey || !p.finalizedAt) throw new AuthorizationError();
  if (!canManageQuran(actor)) {
    if (!p.reciter.active) throw new AuthorizationError();
    const verse = await db.quranVerse.findUnique({ where: { verseKey: `${p.chapterId}:${p.startVerse}` }, select: { id: true } });
    const word = verse ? await db.quranMushafWord.findFirst({ where: { verseId: verse.id, positionInVerse: p.startWord }, select: { pageNumber: true } }) : null;
    if (!word || !(await openPages(db)).has(word.pageNumber)) throw new AuthorizationError();
  }
  return { bucket: QURAN_AUDIO_BUCKET, key: p.storageObjectKey };
}

/**
 * May this person hear this Quran Foundation surah recitation (through our server)? Only an
 * active reciter, a surah with at least one open page, and an address on an allowed host.
 */
export async function authorizeQfAudio(db: PrismaClient, actor: Actor, reciterId: unknown, chapterInput: unknown): Promise<string> {
  if (!canReadQuran(actor)) throw new AuthorizationError();
  const id = uuid.safeParse(reciterId);
  const chapter = chapterNo.safeParse(chapterInput);
  if (!id.success || !chapter.success) throw new AuthorizationError();
  const r = await db.quranReciter.findUnique({ where: { id: id.data }, select: { active: true, qfRecitationId: true } });
  if (!r || r.qfRecitationId === null) throw new AuthorizationError();
  const admin = canManageQuran(actor);
  if (!r.active && !admin) throw new AuthorizationError();
  const file = await db.quranRecitationFile.findUnique({ where: { recitationId_chapterId: { recitationId: r.qfRecitationId, chapterId: chapter.data } }, select: { audioUrl: true } });
  if (!file || !isAllowedAudioUrl(file.audioUrl)) throw new AuthorizationError();
  if (!admin) {
    const verses = await db.quranVerse.findMany({ where: { chapterId: chapter.data }, select: { id: true } });
    const pages = await db.quranMushafWord.findMany({ where: { verseId: { in: verses.map((v) => v.id) } }, distinct: ["pageNumber"], select: { pageNumber: true } });
    const open = await openPages(db);
    if (!pages.some((p) => open.has(p.pageNumber))) throw new AuthorizationError();
  }
  return file.audioUrl;
}
