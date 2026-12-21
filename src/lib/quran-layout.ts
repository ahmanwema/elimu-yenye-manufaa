// Pure layout of one Mus-haf page (stage Q1, A168). Client-safe: no server imports.
//
// The synced mushaf (Quran Foundation mushaf 19, "QCF V4 Tajweed", the Madina 15-line print)
// gives every word its page, line and place on the line. The lines that hold no word are the
// surah headings: a surah's name and, unless the surah is Al-Fatiha or At-Tawba, the
// bismillah. They sit right before the surah's first word, sometimes at the foot of the page
// before it.

export const MUSHAF_PAGES = 604;
export const LINES_PER_PAGE = 15;
export const JUZ_COUNT = 30;
/** Pages 1 and 2 (Al-Fatiha, the opening of Al-Baqarah) are printed on 8 centred lines. */
export const SHORT_PAGES: readonly number[] = [1, 2];

export function linesOnPage(page: number): number {
  return SHORT_PAGES.includes(page) ? 8 : LINES_PER_PAGE;
}

export function isMushafPage(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MUSHAF_PAGES;
}

export type LayoutWord = {
  /** The Quran Foundation word id (stable across mushafs). */
  wordId: number;
  verseKey: string;
  /** Place of the word in its ayah (1-based); the ayah-end marker comes last. */
  position: number;
  /** "word", or "end" for the ayah-number marker. */
  charType: string;
  /** Glyph code(s) for this page's font. */
  glyph: string;
  line: number;
  positionInLine: number;
};

/** A surah whose first word is on this page (or, for `next`, at the top of the following page). */
export type SurahStart = { chapter: number; line: number; bismillahPre: boolean };

export type PageLine =
  | { kind: "words"; line: number; words: LayoutWord[] }
  | { kind: "surah"; line: number; chapter: number }
  | { kind: "bismillah"; line: number; chapter: number }
  | { kind: "blank"; line: number };

/**
 * The order of words on a line: reading order (surah, ayah, word in the ayah). NOT the synced
 * `position_in_line`, which is wrong on 2,376 of the mushaf's lines (gaps, repeats, a line's
 * first word numbered last; found 2026-12-08). The synced `line_number` and `position_in_page`
 * are consistent on all 604 pages, and reading order within a line equals `position_in_page`.
 */
function readingOrder(a: LayoutWord, b: LayoutWord): number {
  const [ac, av] = parseVerseKey(a.verseKey) ?? [0, 0];
  const [bc, bv] = parseVerseKey(b.verseKey) ?? [0, 0];
  return ac - bc || av - bv || a.position - b.position;
}

/** The heading lines a surah needs, top to bottom. */
function headingsFor(start: SurahStart): ("surah" | "bismillah")[] {
  return start.bismillahPre ? ["surah", "bismillah"] : ["surah"];
}

/**
 * Builds the lines of one page.
 * - `starts`: the surahs that begin on this page, with the line of their first word.
 * - `next`: the surah that begins on the FOLLOWING page, if its headings do not all fit above
 *   its first word there; they then take the empty lines at the foot of this page.
 * A line that is still empty is returned as "blank" (and reported by `unassigned`).
 */
export function buildPageLines(page: number, words: readonly LayoutWord[], starts: readonly SurahStart[], next?: SurahStart): PageLine[] {
  const count = linesOnPage(page);
  const byLine = new Map<number, LayoutWord[]>();
  for (const w of words) {
    const list = byLine.get(w.line) ?? [];
    list.push(w);
    byLine.set(w.line, list);
  }
  const lines: PageLine[] = [];
  for (let line = 1; line <= count; line++) {
    const ws = byLine.get(line);
    lines.push(ws ? { kind: "words", line, words: [...ws].sort(readingOrder) } : { kind: "blank", line });
  }
  const put = (line: number, kind: "surah" | "bismillah", chapter: number) => {
    const at = lines[line - 1];
    if (at && at.kind === "blank") lines[line - 1] = { kind, line, chapter };
  };
  // Headings directly above a surah's first word, as far as they fit on this page.
  for (const s of starts) {
    const heads = headingsFor(s);
    for (let i = 0; i < heads.length; i++) {
      const line = s.line - heads.length + i;
      if (line >= 1) put(line, heads[i], s.chapter);
    }
  }
  // Headings of the next page's first surah that did not fit there go at the foot of this page.
  if (next) {
    const heads = headingsFor(next);
    const fitThere = Math.max(0, next.line - 1);
    const here = heads.slice(0, Math.max(0, heads.length - fitThere));
    for (let i = 0; i < here.length; i++) put(count - here.length + 1 + i, here[i], next.chapter);
  }
  return lines;
}

/** Lines left empty after the headings were placed (expected: none). */
export function unassigned(lines: readonly PageLine[]): number[] {
  return lines.filter((l) => l.kind === "blank").map((l) => l.line);
}

/** "2:255" → [2, 255]; anything else → null. */
export function parseVerseKey(key: string): [number, number] | null {
  const m = /^(\d{1,3}):(\d{1,3})$/.exec(key);
  if (!m) return null;
  const chapter = Number(m[1]);
  const verse = Number(m[2]);
  return chapter >= 1 && chapter <= 114 && verse >= 1 ? [chapter, verse] : null;
}

/** A place in a surah: ayah number and word position in that ayah. Ordered by ayah, then word. */
export type WordRef = { verse: number; word: number };

export function compareRefs(a: WordRef, b: WordRef): number {
  return a.verse - b.verse || a.word - b.word;
}

/** Is the word at `ref` inside the piece [start, end] (both inclusive)? */
export function inPiece(ref: WordRef, start: WordRef, end: WordRef): boolean {
  return compareRefs(ref, start) >= 0 && compareRefs(ref, end) <= 0;
}

/**
 * Tajwid colour classes from the Quran Foundation text (`<rule class=...>`) are kept in the
 * database; for a piece's plain text they are removed. Nothing else is changed (the Qur'an text
 * must never be modified: Quran Foundation Developer Terms).
 */
export function stripTajweedMarkup(text: string): string {
  return text.replace(/<\/?rule[^>]*>/g, "").replace(/<\/?tajweed[^>]*>/g, "").replace(/<span[^>]*>.*?<\/span>/g, "").trim();
}

/**
 * The QCF V4 page fonts draw, in colour-palette entry 14 alone, a frame or ring around the last
 * haraka of a word that carries a waqf sign (the haraka dropped when stopping there). The printed
 * Madina Mus-haf has no such frames, so the owner chose to hide them (2026-12-09): this palette
 * keeps the font's own light palette and makes entry 14 transparent. Only a colour changes;
 * the glyphs and the Qur'an text do not.
 */
export const MUSHAF_HIDDEN_PALETTE_ENTRY = 14;

export function mushafPaletteName(family: string): string {
  return `--${family.replace(/[^a-zA-Z0-9-]/g, "")}`;
}

export function mushafPaletteRule(family: string): string {
  const safe = family.replace(/[^a-zA-Z0-9-]/g, "");
  return `@font-palette-values ${mushafPaletteName(safe)} { font-family: "${safe}"; base-palette: 0; override-colors: ${MUSHAF_HIDDEN_PALETTE_ENTRY} rgb(0 0 0 / 0); }`;
}

/** One ayah of a recitation: its time span and its words' spans ([word, fromMs, toMs]). */
export type VerseTiming = { fromMs: number; toMs: number; segments: number[][] };

/**
 * The time window of a piece in the surah's recitation file, from the word timings. The timings
 * sometimes leave a word out (Minshawi's 65:1 has no word 24); such a word then starts where the
 * nearest timed word before it in the ayah ends, and ends where the nearest timed word after it
 * starts, falling back to the ayah's own start or end.
 */
export function pieceWindow(byVerse: Map<number, VerseTiming>, start: WordRef, end: WordRef, wordsIn: (v: number) => number): { startMs: number; endMs: number } | null {
  const s = byVerse.get(start.verse);
  const e = byVerse.get(end.verse);
  if (!s || !e) return null;
  const seg = (t: VerseTiming, word: number) => t.segments.find((x) => x[0] === word);
  const startOf = (t: VerseTiming, word: number): number => {
    const own = seg(t, word);
    if (own) return own[1];
    const before = t.segments.filter((x) => x[0] < word).sort((a, b) => b[0] - a[0])[0];
    return before ? before[2] : t.fromMs;
  };
  const endOf = (t: VerseTiming, word: number): number => {
    const own = seg(t, word);
    if (own) return own[2];
    const after = t.segments.filter((x) => x[0] > word).sort((a, b) => a[0] - b[0])[0];
    return after ? after[1] : t.toMs;
  };
  const startMs = start.word === 1 ? s.fromMs : startOf(s, start.word);
  const endMs = end.word >= wordsIn(end.verse) ? e.toMs : endOf(e, end.word);
  if (startMs === undefined || endMs === undefined || !(endMs > startMs)) return null;
  return { startMs: Math.round(startMs), endMs: Math.round(endMs) };
}

/** The word after `r` in a surah, or null after its last word. */
export function nextWordRef(r: WordRef, wordsIn: (v: number) => number, versesCount: number): WordRef | null {
  if (r.word < wordsIn(r.verse)) return { verse: r.verse, word: r.word + 1 };
  return r.verse < versesCount ? { verse: r.verse + 1, word: 1 } : null;
}

/** The word before `r` in a surah, or null before its first word. */
export function prevWordRef(r: WordRef, wordsIn: (v: number) => number): WordRef | null {
  if (r.word > 1) return { verse: r.verse, word: r.word - 1 };
  return r.verse > 1 ? { verse: r.verse - 1, word: wordsIn(r.verse - 1) } : null;
}

/**
 * The stretches of a surah no piece covers, in reading order: what removing a piece from the
 * middle leaves open, and the rest of the surah after the last piece. `pieces` are in order and
 * never overlap.
 */
export function pieceGaps(pieces: readonly { start: WordRef; end: WordRef }[], wordsIn: (v: number) => number, versesCount: number): { start: WordRef; end: WordRef }[] {
  const gaps: { start: WordRef; end: WordRef }[] = [];
  let expected: WordRef | null = { verse: 1, word: 1 };
  for (const p of pieces) {
    if (!expected) break;
    if (compareRefs(p.start, expected) > 0) gaps.push({ start: expected, end: prevWordRef(p.start, wordsIn)! });
    expected = nextWordRef(p.end, wordsIn, versesCount);
  }
  if (expected) gaps.push({ start: expected, end: { verse: versesCount, word: wordsIn(versesCount) } });
  return gaps;
}
