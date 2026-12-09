// Shapes the Qur'an server code hands to the browser (stage Q1). Client-safe: types only.
import type { PageLine, VerseTiming, WordRef } from "./quran-layout";

export type QuranPageView = {
  page: number;
  juzFirst: number;
  juzLast: number;
  /** Our font route, with the font's checksum in it so the browser may keep it for good. */
  fontUrl: string;
  lines: PageLine[];
  chapters: { id: number; nameArabic: string; nameSimple: string }[];
  /** The bismillah as written on page 1, in page 1's font. */
  bismillah: { fontUrl: string; glyphs: string[] } | null;
  /** False only for the Super Admin looking at a juz that is not open yet. */
  verified: boolean;
};

export type QuranPageResult = { status: "ok"; view: QuranPageView } | { status: "closed"; page: number } | { status: "missing"; page: number };

export type PieceAudio = { kind: "qf"; url: string; startMs: number; endMs: number } | { kind: "upload"; url: string } | null;

export type StudyPiece = {
  id: string | null;
  ordinal: number;
  start: WordRef;
  end: WordRef;
  text: string;
  /** Page of the piece's first word. */
  page: number | null;
  open: boolean;
  audio: PieceAudio;
};

export type StudySession = {
  reciter: { id: string; name: string; source: string };
  chapter: { id: number; nameArabic: string; nameSimple: string };
  pieces: StudyPiece[];
  /** The piece to start from: where this person stopped, else the first. */
  resume: number;
};

export type PieceEditor = {
  reciter: { id: string; name: string; source: string };
  chapter: { id: number; nameArabic: string; nameSimple: string; versesCount: number };
  /** Saved pieces (none: a Quran Foundation reciter plays one per ayah). */
  pieces: (StudyPiece & { uploaded: boolean })[];
  /** Where the next piece starts (the first gap); null when the surah is covered. */
  nextStart: WordRef | null;
  /** The last word the next piece may end on: the end of that gap. */
  nextEnd: WordRef | null;
  /** Words in each ayah (index 0 = ayah 1). */
  wordsPerVerse: number[];
  /** Quran Foundation reciter: are this surah's timings synced? */
  hasTimings: boolean;
  /** Quran Foundation reciter with synced timings: the relayed surah file and each ayah's timing, to hear a piece before saving it. */
  qf: { url: string; timings: Record<number, VerseTiming> } | null;
  /** Other reciters that have pieces, to copy theirs from. */
  others: { id: string; name: string }[];
  /** Pages of the surah's first word and of the next piece's first word. */
  firstPage: number | null;
  nextStartPage: number | null;
};
