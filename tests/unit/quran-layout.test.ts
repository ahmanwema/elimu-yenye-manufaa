import { describe, expect, it } from "vitest";
import {
  buildPageLines,
  compareRefs,
  inPiece,
  isMushafPage,
  linesOnPage,
  mushafPaletteName,
  mushafPaletteRule,
  parseVerseKey,
  pieceGaps,
  pieceWindow,
  stripTajweedMarkup,
  unassigned,
  type LayoutWord,
  type VerseTiming,
} from "@/lib/quran-layout";

// Stage Q1 (A168): the lines of a Mus-haf page. Lines that hold no word are surah headings;
// these rules were checked against all 604 pages of the synced mushaf (no line left over).

const w = (line: number, pil: number, verseKey = "1:1"): LayoutWord => ({ wordId: line * 100 + pil, verseKey, position: pil, charType: "word", glyph: "x", line, positionInLine: pil });
const fullPage = (except: number[]) => Array.from({ length: 15 }, (_, i) => i + 1).filter((l) => !except.includes(l)).map((l) => w(l, 1));

describe("page lines", () => {
  it("pages 1 and 2 have 8 lines, all others 15", () => {
    expect(linesOnPage(1)).toBe(8);
    expect(linesOnPage(2)).toBe(8);
    expect(linesOnPage(3)).toBe(15);
    expect(linesOnPage(604)).toBe(15);
  });

  it("orders the words of a line by their place on it", () => {
    const lines = buildPageLines(3, [w(1, 2), w(1, 1), ...fullPage([1])], []);
    const first = lines[0];
    expect(first.kind).toBe("words");
    if (first.kind === "words") expect(first.words.map((x) => x.positionInLine)).toEqual([1, 2]);
  });

  it("orders a line by reading order, not by the synced position_in_line (wrong on page 604)", () => {
    // Page 604, line 4 as synced: 112:4 word 1 "وَلَمۡ" carries position_in_line 14, after words 2–6.
    const synced = [
      { ...w(4, 1, "112:4"), position: 2 },
      { ...w(4, 2, "112:4"), position: 3 },
      { ...w(4, 5, "112:4"), position: 6, charType: "end" },
      { ...w(4, 14, "112:4"), position: 1 },
    ];
    const line = buildPageLines(604, [...synced, ...fullPage([4])], [])[3];
    expect(line.kind === "words" && line.words.map((x) => `${x.verseKey}:${x.position}`)).toEqual(["112:4:1", "112:4:2", "112:4:3", "112:4:6"]);
    // Across ayahs and surahs, too.
    const mixed = buildPageLines(3, [{ ...w(1, 1, "2:10"), position: 1 }, { ...w(1, 9, "2:9"), position: 4 }, ...fullPage([1])], [])[0];
    expect(mixed.kind === "words" && mixed.words.map((x) => x.verseKey)).toEqual(["2:9", "2:10"]);
  });

  it("puts the surah name and the bismillah right above the first word", () => {
    const lines = buildPageLines(50, fullPage([5, 6]), [{ chapter: 4, line: 7, bismillahPre: true }]);
    expect(lines[4]).toEqual({ kind: "surah", line: 5, chapter: 4 });
    expect(lines[5]).toEqual({ kind: "bismillah", line: 6, chapter: 4 });
    expect(unassigned(lines)).toEqual([]);
  });

  it("At-Tawba (no bismillah) takes one heading line", () => {
    const lines = buildPageLines(187, fullPage([2]), [{ chapter: 9, line: 3, bismillahPre: false }]);
    expect(lines[1]).toEqual({ kind: "surah", line: 2, chapter: 9 });
    expect(unassigned(lines)).toEqual([]);
  });

  it("headings that do not fit above the first word go to the foot of the page before", () => {
    // The next surah starts on line 2 of the next page: its bismillah fits there, its name does not.
    const lines = buildPageLines(100, fullPage([15]), [], { chapter: 5, line: 2, bismillahPre: true });
    expect(lines[14]).toEqual({ kind: "surah", line: 15, chapter: 5 });
    // Starts on line 1: both headings at the foot.
    const both = buildPageLines(100, fullPage([14, 15]), [], { chapter: 5, line: 1, bismillahPre: true });
    expect(both.slice(13).map((l) => l.kind)).toEqual(["surah", "bismillah"]);
    expect(unassigned(both)).toEqual([]);
  });

  it("an empty line that no heading explains is reported", () => {
    expect(unassigned(buildPageLines(3, fullPage([8]), []))).toEqual([8]);
  });

  it("never overwrites a line that holds words", () => {
    const lines = buildPageLines(3, fullPage([]), [{ chapter: 2, line: 2, bismillahPre: true }]);
    expect(lines.every((l) => l.kind === "words")).toBe(true);
  });
});

describe("references", () => {
  it("parses verse keys and rejects anything else", () => {
    expect(parseVerseKey("2:255")).toEqual([2, 255]);
    for (const bad of ["0:1", "115:1", "2:0", "2-255", "2:255:1", ""]) expect(parseVerseKey(bad)).toBeNull();
    expect(isMushafPage(604)).toBe(true);
    for (const bad of [0, 605, 1.5, "3"]) expect(isMushafPage(bad)).toBe(false);
  });

  it("orders words by ayah, then word; a piece includes both ends", () => {
    expect(compareRefs({ verse: 2, word: 1 }, { verse: 1, word: 9 })).toBeGreaterThan(0);
    expect(compareRefs({ verse: 2, word: 3 }, { verse: 2, word: 3 })).toBe(0);
    const s = { verse: 1, word: 3 };
    const e = { verse: 2, word: 2 };
    expect(inPiece(s, s, e)).toBe(true);
    expect(inPiece(e, s, e)).toBe(true);
    expect(inPiece({ verse: 1, word: 9 }, s, e)).toBe(true);
    expect(inPiece({ verse: 1, word: 2 }, s, e)).toBe(false);
    expect(inPiece({ verse: 2, word: 3 }, s, e)).toBe(false);
  });

  it("removes the tajwid markup and nothing else", () => {
    expect(stripTajweedMarkup("<rule class=ham_wasl>ٱ</rule>لْحَمْدُ")).toBe("ٱلْحَمْدُ");
    expect(stripTajweedMarkup(" بِسْمِ ")).toBe("بِسْمِ");
  });
});

describe("mushaf palette", () => {
  it("hides only palette entry 14 (waqf frames) on the light palette", () => {
    const rule = mushafPaletteRule("qpc-apiquranfont7v0123");
    expect(rule).toBe('@font-palette-values --qpc-apiquranfont7v0123 { font-family: "qpc-apiquranfont7v0123"; base-palette: 0; override-colors: 14 rgb(0 0 0 / 0); }');
    expect(mushafPaletteName("qpc-apiquranfont7v0123")).toBe("--qpc-apiquranfont7v0123");
  });
  it("cannot be broken out of by an odd family name", () => {
    expect(mushafPaletteRule('x"; } body { color: red')).not.toMatch(/[";]\s*}\s*body/);
    expect(mushafPaletteName("a b{c}")).toBe("--abc");
  });
});

describe("pieceGaps", () => {
  const words = [3, 2, 2];
  const w = (v: number) => words[v - 1] ?? 0;
  const piece = (sv: number, sw: number, ev: number, ew: number) => ({ start: { verse: sv, word: sw }, end: { verse: ev, word: ew } });

  it("an empty surah is one gap; a covered surah has none", () => {
    expect(pieceGaps([], w, 3)).toEqual([{ start: { verse: 1, word: 1 }, end: { verse: 3, word: 2 } }]);
    expect(pieceGaps([piece(1, 1, 3, 2)], w, 3)).toEqual([]);
  });

  it("finds a gap left in the middle, across ayahs, and the rest of the surah", () => {
    expect(pieceGaps([piece(1, 1, 1, 2), piece(2, 2, 2, 2)], w, 3)).toEqual([
      { start: { verse: 1, word: 3 }, end: { verse: 2, word: 1 } },
      { start: { verse: 3, word: 1 }, end: { verse: 3, word: 2 } },
    ]);
    expect(pieceGaps([piece(2, 1, 3, 2)], w, 3)).toEqual([{ start: { verse: 1, word: 1 }, end: { verse: 1, word: 3 } }]);
  });
});

describe("pieceWindow", () => {
  // Minshawi's 65:1 as synced from Quran Foundation: word 24 has no timing.
  const v1: VerseTiming = { fromMs: 0, toMs: 49400, segments: [[22, 30010, 31992], [23, 31992, 33040], [25, 33060, 35560], [26, 35560, 36190], [41, 48180, 49085]] };
  const timings = new Map([[1, v1]]);
  const words = () => 41;
  const ref = (word: number) => ({ verse: 1, word });

  it("uses the words' own timings when they are there", () => {
    expect(pieceWindow(timings, ref(22), ref(23), words)).toEqual({ startMs: 30010, endMs: 33040 });
  });

  it("starts an untimed word where the timed word before it ends", () => {
    expect(pieceWindow(timings, ref(24), ref(26), words)).toEqual({ startMs: 33040, endMs: 36190 });
  });

  it("ends an untimed word where the timed word after it starts", () => {
    expect(pieceWindow(timings, ref(22), ref(24), words)).toEqual({ startMs: 30010, endMs: 33060 });
  });

  it("falls back to the ayah's own start and end", () => {
    const sparse = new Map([[1, { fromMs: 100, toMs: 900, segments: [[3, 400, 500]] }]]);
    expect(pieceWindow(sparse, ref(2), ref(3), () => 5)).toEqual({ startMs: 100, endMs: 500 });
    expect(pieceWindow(sparse, ref(3), ref(4), () => 5)).toEqual({ startMs: 400, endMs: 900 });
  });

  it("refuses an ayah with no timings or an empty window", () => {
    expect(pieceWindow(timings, { verse: 2, word: 1 }, { verse: 2, word: 3 }, words)).toBeNull();
    expect(pieceWindow(timings, ref(24), ref(24), words)).toEqual({ startMs: 33040, endMs: 33060 });
    // Word 2 squeezed to nothing between its neighbours.
    expect(pieceWindow(new Map([[1, { fromMs: 0, toMs: 10, segments: [[1, 0, 5], [3, 5, 10]] }]]), ref(2), ref(2), () => 3)).toBeNull();
  });
});
