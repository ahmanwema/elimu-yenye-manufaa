import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { buildPageLines, JUZ_COUNT, MUSHAF_PAGES, type LayoutWord, type SurahStart } from "@/lib/quran-layout";
import type { QuranPageResult, QuranPageView } from "@/lib/quran-types";
import { canManageQuran, canReadQuran } from "@/server/authz/quran";
import { AuthorizationError, type Actor } from "@/server/authz/policy";
import { recordAudit, type Tx } from "./audit";
import { DomainError } from "./errors";

/**
 * Reading the Mus-haf (stage Q1, A168, A169 B).
 *
 * The juz sign-off gate: someone who is not the Super Admin sees a page only when every juz it
 * belongs to was compared with the printed Mus-haf by the Super Admin, and not one page of that
 * juz changed since (font or layout). The check is computed from the stored checksums on every
 * read, so a sync that changes a page closes its juz at once, with nothing to remember to do.
 */

type Db = PrismaClient | Tx;

type AssetHash = { pageNumber: number; juzFirst: number | null; juzLast: number | null; fontSha256: string | null; layoutSha256: string | null };

const pageHash = (a: AssetHash) => (a.fontSha256 && a.layoutSha256 ? `${a.fontSha256}:${a.layoutSha256}` : null);
const pagesOfJuz = (assets: AssetHash[], juz: number) => assets.filter((a) => a.juzFirst !== null && a.juzFirst <= juz && a.juzLast! >= juz);

export type JuzState = "open" | "changed" | "unsigned" | "incomplete";

const ASSET_HASH = { pageNumber: true, juzFirst: true, juzLast: true, fontSha256: true, layoutSha256: true } as const;

async function loadAssets(db: Db): Promise<AssetHash[]> {
  return db.quranPageAsset.findMany({ select: ASSET_HASH, orderBy: { pageNumber: "asc" } });
}

type Signoff = { id: string; juzNumber: number; pageHashes: unknown; signedAt: Date; signedById: string };

function stateOf(pages: AssetHash[], s: Signoff | null): JuzState {
  if (pages.length === 0 || pages.some((p) => pageHash(p) === null)) return "incomplete";
  if (!s) return "unsigned";
  const pinned = (s.pageHashes ?? {}) as Record<string, string>;
  return pages.length === Object.keys(pinned).length && pages.every((p) => pinned[String(p.pageNumber)] === pageHash(p)) ? "open" : "changed";
}

/**
 * Is this one page open to readers who are not the Super Admin? Reads only the pages and the
 * sign-offs of the juz the page belongs to (the same rule as juzStates, scoped to one page).
 */
async function isPageOpen(db: Db, page: { juzFirst: number | null; juzLast: number | null; fontSha256: string | null; layoutSha256: string | null }): Promise<boolean> {
  const { juzFirst, juzLast } = page;
  if (juzFirst === null || juzLast === null || !page.fontSha256 || !page.layoutSha256) return false;
  const [assets, signoffs] = await Promise.all([
    db.quranPageAsset.findMany({ where: { juzFirst: { lte: juzLast }, juzLast: { gte: juzFirst } }, select: ASSET_HASH }),
    db.quranJuzSignoff.findMany({ where: { revokedAt: null, juzNumber: { gte: juzFirst, lte: juzLast } }, select: { id: true, juzNumber: true, pageHashes: true, signedAt: true, signedById: true } }),
  ]);
  const byJuz = new Map(signoffs.map((s) => [s.juzNumber, s]));
  for (let j = juzFirst; j <= juzLast; j++) if (stateOf(pagesOfJuz(assets, j), byJuz.get(j) ?? null) !== "open") return false;
  return true;
}

/** May this person open this page: the Super Admin always, anyone else once its juz are open. */
export async function canOpenQuranPage(db: Db, actor: Actor | null, page: number): Promise<boolean> {
  if (!Number.isInteger(page) || page < 1 || page > MUSHAF_PAGES) return false;
  if (actor && canManageQuran(actor)) return true;
  const asset = await db.quranPageAsset.findUnique({ where: { pageNumber: page }, select: { juzFirst: true, juzLast: true, fontSha256: true, layoutSha256: true } });
  return asset ? isPageOpen(db, asset) : false;
}

/** The state of every juz: open, changed since its sign-off, never signed, or not fully synced. */
export async function juzStates(db: Db, preloaded?: AssetHash[]): Promise<Map<number, { state: JuzState; signoffId: string | null; signedAt: Date | null; signedById: string | null; firstPage: number | null; pages: number }>> {
  const [assets, rows] = await Promise.all([
    preloaded ?? loadAssets(db),
    db.quranJuzSignoff.findMany({ where: { revokedAt: null }, select: { id: true, juzNumber: true, pageHashes: true, signedAt: true, signedById: true } }),
  ]);
  const signoffs = new Map(rows.map((s) => [s.juzNumber, s]));
  const out = new Map<number, { state: JuzState; signoffId: string | null; signedAt: Date | null; signedById: string | null; firstPage: number | null; pages: number }>();
  for (let juz = 1; juz <= JUZ_COUNT; juz++) {
    const pages = pagesOfJuz(assets, juz);
    const s = signoffs.get(juz) ?? null;
    const state = stateOf(pages, s);
    out.set(juz, { state, signoffId: s?.id ?? null, signedAt: s?.signedAt ?? null, signedById: s?.signedById ?? null, firstPage: pages[0]?.pageNumber ?? null, pages: pages.length });
  }
  return out;
}

/** The pages a reader who is not the Super Admin may open. */
export async function openPages(db: Db): Promise<Set<number>> {
  const assets = await loadAssets(db);
  const states = await juzStates(db, assets);
  const open = new Set<number>();
  for (const a of assets) {
    if (a.juzFirst === null || a.juzLast === null || pageHash(a) === null) continue;
    let ok = true;
    for (let j = a.juzFirst; j <= a.juzLast; j++) if (states.get(j)?.state !== "open") ok = false;
    if (ok) open.add(a.pageNumber);
  }
  return open;
}

export type { QuranPageResult, QuranPageView } from "@/lib/quran-types";

export const fontUrlFor = (page: number, sha: string) => `/api/quran/font/${page}?v=${sha.slice(0, 16)}`;

async function surahStarts(db: Db, page: number): Promise<SurahStart[]> {
  const firsts = await db.quranMushafWord.findMany({
    where: { pageNumber: page, positionInVerse: 1, charType: "word" },
    select: { verseId: true, lineNumber: true },
  });
  if (firsts.length === 0) return [];
  const verses = await db.quranVerse.findMany({ where: { id: { in: firsts.map((f) => f.verseId) }, verseNumber: 1 }, select: { id: true, chapterId: true } });
  if (verses.length === 0) return [];
  const chapters = new Map((await db.quranChapter.findMany({ where: { id: { in: verses.map((v) => v.chapterId) } }, select: { id: true, bismillahPre: true } })).map((c) => [c.id, c]));
  const lineOf = new Map(firsts.map((f) => [f.verseId, f.lineNumber]));
  return verses.map((v) => ({ chapter: v.chapterId, line: lineOf.get(v.id)!, bismillahPre: chapters.get(v.chapterId)?.bismillahPre ?? true })).sort((a, b) => a.line - b.line);
}

/** The words of a page with their ayah keys. */
async function wordsOfPage(db: Db, page: number) {
  const words = await db.quranMushafWord.findMany({
    where: { pageNumber: page },
    select: { wordId: true, verseId: true, lineNumber: true, positionInLine: true, positionInVerse: true, charType: true, glyph: true },
  });
  if (words.length === 0) return [];
  const keys = new Map((await db.quranVerse.findMany({ where: { id: { in: [...new Set(words.map((w) => w.verseId))] } }, select: { id: true, verseKey: true } })).map((v) => [v.id, v.verseKey]));
  return words.map((w) => ({ ...w, verseKey: keys.get(w.verseId) ?? "" }));
}

/** Builds the page as stored, without any authorization (callers authorize). */
export async function buildQuranPage(db: Db, page: number): Promise<QuranPageView | null> {
  // Everything the page needs, fetched at once (each round trip to the database costs time).
  const [asset, words, starts, nextStarts] = await Promise.all([
    db.quranPageAsset.findUnique({ where: { pageNumber: page } }),
    wordsOfPage(db, page),
    surahStarts(db, page),
    page < MUSHAF_PAGES ? surahStarts(db, page + 1) : Promise.resolve([]),
  ]);
  if (!asset?.fontSha256 || asset.juzFirst === null || asset.juzLast === null) return null;
  if (words.length === 0) return null;
  const layoutWords: LayoutWord[] = words.map((w) => ({
    wordId: w.wordId,
    verseKey: w.verseKey,
    position: w.positionInVerse,
    charType: w.charType,
    glyph: w.glyph,
    line: w.lineNumber,
    positionInLine: w.positionInLine,
  }));
  const lines = buildPageLines(page, layoutWords, starts, nextStarts.filter((s) => s.line <= 2)[0]);
  const chapterIds = [...new Set(lines.flatMap((l) => (l.kind === "surah" || l.kind === "bismillah" ? [l.chapter] : [])))];
  const needBismillah = lines.some((l) => l.kind === "bismillah");
  const [chapters, p1, glyphs] = await Promise.all([
    chapterIds.length ? db.quranChapter.findMany({ where: { id: { in: chapterIds } }, select: { id: true, nameArabic: true, nameSimple: true } }) : Promise.resolve([]),
    needBismillah ? db.quranPageAsset.findUnique({ where: { pageNumber: 1 }, select: { fontSha256: true } }) : Promise.resolve(null),
    // Page 1, line 2 is Al-Fatiha 1:1, the bismillah.
    needBismillah ? db.quranMushafWord.findMany({ where: { pageNumber: 1, lineNumber: 2, charType: "word" }, orderBy: { positionInVerse: "asc" }, select: { glyph: true } }) : Promise.resolve([]),
  ]);
  const bismillah: QuranPageView["bismillah"] = p1?.fontSha256 && glyphs.length ? { fontUrl: fontUrlFor(1, p1.fontSha256), glyphs: glyphs.map((g) => g.glyph) } : null;
  return { page, juzFirst: asset.juzFirst, juzLast: asset.juzLast, fontUrl: fontUrlFor(page, asset.fontSha256), lines, chapters, bismillah, verified: true };
}

/** One page for this person, behind the juz sign-off gate. */
export async function getQuranPage(db: PrismaClient, actor: Actor, pageInput: unknown): Promise<QuranPageResult> {
  if (!canReadQuran(actor)) throw new AuthorizationError();
  const parsed = z.number().int().min(1).max(MUSHAF_PAGES).safeParse(pageInput);
  if (!parsed.success) throw new DomainError("invalid_input");
  const page = parsed.data;
  const asset = await db.quranPageAsset.findUnique({ where: { pageNumber: page }, select: { juzFirst: true, juzLast: true, fontSha256: true, layoutSha256: true } });
  const admin = canManageQuran(actor);
  // The Super Admin builds the page while the gate is checked; anyone else only after it opens.
  const [open, early] = await Promise.all([asset ? isPageOpen(db, asset) : Promise.resolve(false), admin ? buildQuranPage(db, page) : Promise.resolve(null)]);
  if (!open && !admin) return { status: "closed", page };
  const view = early ?? (await buildQuranPage(db, page));
  if (!view) return { status: "missing", page };
  return { status: "ok", view: { ...view, verified: open } };
}

/** May this person load the font of this page? Fonts carry no text: any reader. */
export async function authorizeQuranFont(db: PrismaClient, actor: Actor, pageInput: unknown) {
  if (!canReadQuran(actor)) throw new AuthorizationError();
  const page = z.coerce.number().int().min(1).max(MUSHAF_PAGES).safeParse(pageInput);
  if (!page.success) throw new AuthorizationError();
  const asset = await db.quranPageAsset.findUnique({ where: { pageNumber: page.data }, select: { fontObjectKey: true } });
  if (!asset?.fontObjectKey) throw new AuthorizationError();
  return asset.fontObjectKey;
}

export type SurahEntry = { id: number; nameArabic: string; nameSimple: string; versesCount: number; firstPage: number | null; open: boolean };
export type JuzEntry = { juz: number; firstPage: number | null; open: boolean };
/** One Mus-haf page in the index's "Pages" tab: the juz it is listed under (the juz it starts in). */
export type PageEntry = { page: number; juz: number; open: boolean };

/** The surah and juz lists of the reader. A surah is "open" when its first page is. */
export async function quranIndex(db: PrismaClient, actor: Actor): Promise<{ surahs: SurahEntry[]; juz: JuzEntry[]; pages: PageEntry[] }> {
  if (!canReadQuran(actor)) throw new AuthorizationError();
  const admin = canManageQuran(actor);
  const [chapters, open, states] = await Promise.all([
    db.quranChapter.findMany({ orderBy: { id: "asc" }, select: { id: true, nameArabic: true, nameSimple: true, versesCount: true } }),
    openPages(db),
    juzStates(db),
  ]);
  const firstVerses = await db.quranVerse.findMany({ where: { verseNumber: 1 }, select: { id: true, chapterId: true } });
  const firstWords = await db.quranMushafWord.findMany({ where: { verseId: { in: firstVerses.map((v) => v.id) }, positionInVerse: 1 }, select: { verseId: true, pageNumber: true } });
  const pageOfVerse = new Map(firstWords.map((w) => [w.verseId, w.pageNumber]));
  const firstPageOf = new Map(firstVerses.map((v) => [v.chapterId, pageOfVerse.get(v.id) ?? null]));
  const surahs = chapters.map((c) => {
    const firstPage = firstPageOf.get(c.id) ?? null;
    return { ...c, firstPage, open: firstPage !== null && (admin || open.has(firstPage)) };
  });
  const juz = [...states.entries()].map(([n, s]) => ({ juz: n, firstPage: s.firstPage, open: s.firstPage !== null && (admin || s.state === "open") }));
  // A page is listed under the last juz that starts on or before it; it opens like the reader does.
  const starts = juz.filter((j) => j.firstPage !== null).sort((a, b) => a.firstPage! - b.firstPage!);
  const pages: PageEntry[] = [];
  for (let page = 1, k = 0; page <= MUSHAF_PAGES; page++) {
    while (k + 1 < starts.length && starts[k + 1].firstPage! <= page) k++;
    pages.push({ page, juz: starts[k]?.juz ?? 1, open: admin || open.has(page) });
  }
  return { surahs, juz, pages };
}

// --- Juz sign-off (Super Admin, A37, A169 B) ----------------------------------------------------

export type JuzReview = { juz: number; state: JuzState; firstPage: number | null; pages: number; signedAt: Date | null; signedByName: string | null };

export async function listJuzReviews(db: PrismaClient, actor: Actor): Promise<JuzReview[]> {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const states = await juzStates(db);
  const ids = [...new Set([...states.values()].map((s) => s.signedById).filter((x): x is string => x !== null))];
  const names = new Map((await db.profile.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } })).map((p) => [p.id, p.displayName]));
  return [...states.entries()].map(([juz, s]) => ({ juz, state: s.state, firstPage: s.firstPage, pages: s.pages, signedAt: s.signedAt, signedByName: s.signedById ? (names.get(s.signedById) ?? null) : null }));
}

const signSchema = z.object({ juz: z.coerce.number().int().min(1).max(JUZ_COUNT), note: z.string().trim().max(500).optional() });

/**
 * The Super Admin compared this juz, page by page, with the printed Mus-haf. Pins the checksum
 * of every page as it is now; a sign-off already in force is replaced.
 */
export async function signOffJuz(db: PrismaClient, actor: Actor, input: unknown, now: Date = new Date()) {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = signSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const { juz } = parsed.data;
  const pages = pagesOfJuz(await loadAssets(db), juz);
  if (pages.length === 0 || pages.some((p) => pageHash(p) === null)) throw new DomainError("invalid_state");
  const pageHashes = Object.fromEntries(pages.map((p) => [String(p.pageNumber), pageHash(p)!]));
  await db.$transaction(async (tx) => {
    await tx.quranJuzSignoff.updateMany({ where: { juzNumber: juz, revokedAt: null }, data: { revokedAt: now } });
    const s = await tx.quranJuzSignoff.create({ data: { juzNumber: juz, signedById: actor.profileId, signedAt: now, note: parsed.data.note || null, pageHashes } });
    await recordAudit(tx, { actorId: actor.profileId, tenantId: null, action: "QURAN_JUZ_SIGNED_OFF", targetType: "QURAN_JUZ_SIGNOFF", targetId: s.id, metadata: { juz, pages: pages.length }, now });
  });
}

export async function revokeJuzSignoff(db: PrismaClient, actor: Actor, input: unknown, now: Date = new Date()) {
  if (!canManageQuran(actor)) throw new AuthorizationError();
  const parsed = signSchema.pick({ juz: true }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  await db.$transaction(async (tx) => {
    const s = await tx.quranJuzSignoff.findFirst({ where: { juzNumber: parsed.data.juz, revokedAt: null }, select: { id: true } });
    if (!s) throw new DomainError("not_found");
    await tx.quranJuzSignoff.update({ where: { id: s.id }, data: { revokedAt: now } });
    await recordAudit(tx, { actorId: actor.profileId, tenantId: null, action: "QURAN_JUZ_SIGNOFF_REVOKED", targetType: "QURAN_JUZ_SIGNOFF", targetId: s.id, metadata: { juz: parsed.data.juz }, now });
  });
}
