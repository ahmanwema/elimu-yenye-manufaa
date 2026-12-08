import type { QfFont, QfMutation, QfReciter, QfSnapshot, QfSyncPage, QuranFoundationClient } from "@/server/quran/qf-client";

// A miniature Qur'an in Quran Foundation's Content Sync format (stage Q1 tests). Small enough to
// read, shaped like the real thing: two surahs, three pages, two juz, one page in both juz.
//
//   page 1: surah 1 (no bismillah before it): heading on line 1, ayahs 1–2 on lines 2–3   (juz 1)
//   page 2: heading + bismillah of surah 2 on lines 1–2, ayahs 2:1–2:2 on lines 3–4       (juz 1 and 2)
//   page 3: ayah 2:3 on line 1                                                             (juz 2)
// Every ayah has `words` words and an ayah-end marker.

type Rec = Record<string, unknown>;

const AYAHS: { chapter: number; verse: number; words: number; juz: number; page: number; line: number }[] = [
  { chapter: 1, verse: 1, words: 2, juz: 1, page: 1, line: 2 },
  { chapter: 1, verse: 2, words: 2, juz: 1, page: 1, line: 3 },
  { chapter: 2, verse: 1, words: 3, juz: 1, page: 2, line: 3 },
  { chapter: 2, verse: 2, words: 2, juz: 2, page: 2, line: 4 },
  { chapter: 2, verse: 3, words: 2, juz: 2, page: 3, line: 1 },
];

export const MINI_RECITATION_ID = 7;

export function miniCore(changes: { verseText?: Record<string, string> } = {}): Rec[] {
  const out: Rec[] = [
    { record_type: "chapter", id: 1, chapter_number: 1, name_arabic: "الفاتحة", name_simple: "Al-Fatihah", bismillah_pre: false, verses_count: 2, revelation_place: "makkah" },
    { record_type: "chapter", id: 2, chapter_number: 2, name_arabic: "البقرة", name_simple: "Al-Baqarah", bismillah_pre: true, verses_count: 3, revelation_place: "madinah" },
    { record_type: "juz", id: 1, juz_number: 1 }, // a record type we do not keep
  ];
  let wordId = 1;
  AYAHS.forEach((a, i) => {
    const key = `${a.chapter}:${a.verse}`;
    out.push({ record_type: "verse", id: 100 + i, chapter_id: a.chapter, verse_number: a.verse, verse_key: key, text_uthmani: changes.verseText?.[key] ?? `آية ${key}`, juz_number: a.juz, hizb_number: a.juz * 2 - 1 });
    for (let p = 1; p <= a.words + 1; p++) {
      const end = p === a.words + 1;
      out.push({ record_type: "word", id: wordId++, verse_id: 100 + i, chapter_id: a.chapter, verse_key: key, position: p, char_type_name: end ? "end" : "word", text_uthmani_tajweed: end ? String(a.verse) : `<rule class=ham_wasl>ك</rule>${key}.${p}` });
    }
  });
  return out;
}

export function miniMushaf(changes: { glyphOn?: { page: number; glyph: string } } = {}): Rec[] {
  const out: Rec[] = [{ record_type: "mushaf", id: 19, name: "QCF V4 Tajweed", pages_count: 604, lines_per_page: 15 }];
  for (const page of [1, 2, 3]) out.push({ record_type: "mushaf_page", id: 9000 + page, page_number: page, first_verse_id: 100, last_verse_id: 104, first_word_id: 1, last_word_id: 20 });
  let wordId = 1;
  let id = 5000;
  const posInLine = new Map<string, number>();
  AYAHS.forEach((a, i) => {
    for (let p = 1; p <= a.words + 1; p++) {
      const k = `${a.page}:${a.line}`;
      const pil = (posInLine.get(k) ?? 0) + 1;
      posInLine.set(k, pil);
      const glyph = changes.glyphOn?.page === a.page && p === 1 ? changes.glyphOn.glyph : String.fromCodePoint(0xfb51 + wordId);
      out.push({
        record_type: "mushaf_word",
        id: id++,
        word_id: wordId++,
        verse_id: 100 + i,
        page_number: a.page,
        line_number: a.line,
        position_in_line: pil,
        position_in_verse: p,
        char_type_name: p === a.words + 1 ? "end" : "word",
        text: glyph,
      });
    }
  });
  return out;
}

export function miniRecitation(id = MINI_RECITATION_ID): Rec[] {
  const out: Rec[] = [
    { record_type: "chapter_audio_file", id: 1, audio_recitation_id: id, chapter_id: 1, audio_url: "https://download.quranicaudio.com/qdc/test/1.mp3", duration_ms: 10_000, mime_type: "audio/mpeg" },
    { record_type: "chapter_audio_file", id: 2, audio_recitation_id: id, chapter_id: 2, audio_url: "https://download.quranicaudio.com/qdc/test/2.mp3", duration_ms: 20_000, mime_type: "audio/mpeg" },
  ];
  let t = 0;
  let seg = 1;
  for (const a of AYAHS) {
    const from = t;
    const segments: number[][] = [];
    for (let w = 1; w <= a.words; w++) {
      segments.push([w, t, t + 1000]);
      t += 1000;
    }
    t += 500;
    out.push({ record_type: "audio_segment", id: seg++, audio_recitation_id: id, chapter_id: a.chapter, verse_key: `${a.chapter}:${a.verse}`, timestamp_from: from, timestamp_to: t, segments });
    if (a.chapter === 1 && a.verse === 2) t = 0; // each surah has its own file
  }
  return out;
}

/** Programmable stand-in for Quran Foundation: scripted sync pages, snapshots and fonts. */
export class FakeQf implements QuranFoundationClient {
  /** Snapshot records by URL. */
  snapshots = new Map<string, Rec[]>();
  /** What `sync` returns per resource: for a bootstrap and for a token. */
  bootstraps = new Map<string, QfSyncPage[]>();
  increments = new Map<string, QfSyncPage[]>();
  /** Font bytes per page (absent: 404). */
  fonts = new Map<number, Uint8Array>();
  fontCalls: { page: number; etag: string | null }[] = [];
  syncCalls: { resource: string; token: string | null }[] = [];
  snapshotCalls: string[] = [];
  failSnapshot = false;
  private pending: QfSyncPage[] = [];

  /** A resource that bootstraps with one RESOURCE_CREATE, then has no changes. */
  resource(resource: string, records: Rec[]) {
    const url = `/api/v4/resources/snapshots/${resource.replace(":", "/")}`;
    this.snapshots.set(url, records);
    this.bootstraps.set(resource, [page([mutation(resource, 1, "RESOURCE_CREATE", { snapshot_url: url })], `tok-${resource}-1`)]);
    this.increments.set(resource, [page([], `tok-${resource}-1`)]);
    return this;
  }

  async sync(resource: string, token: string | null): Promise<QfSyncPage> {
    this.syncCalls.push({ resource, token });
    const pages = (token ? this.increments.get(resource) : this.bootstraps.get(resource)) ?? [page([], `tok-${resource}-empty`)];
    this.pending = pages.slice(1);
    return pages[0];
  }
  async syncPage(): Promise<QfSyncPage> {
    const next = this.pending.shift();
    if (!next) throw new Error("no more pages");
    return next;
  }
  async snapshot(url: string): Promise<QfSnapshot> {
    this.snapshotCalls.push(url);
    if (this.failSnapshot) throw new Error("network");
    const records = this.snapshots.get(url);
    if (!records) throw new Error(`no snapshot ${url}`);
    return { resource_group: "", resource_id: 0, schema_version: 1, sync_sequence: 1, records };
  }
  async pageFont(p: number, etag: string | null): Promise<QfFont> {
    this.fontCalls.push({ page: p, etag });
    const bytes = this.fonts.get(p);
    if (!bytes) throw new Error("font 404");
    const tag = `"etag-${p}-${bytes[0]}"`;
    if (etag === tag) return { status: 304 };
    return { status: 200, bytes, etag: tag };
  }
  async chapterReciters(): Promise<QfReciter[]> {
    return [{ id: MINI_RECITATION_ID, name: "Test Reciter", style: "Murattal" }];
  }
}

export function page(mutations: QfMutation[], token: string | null, more = false): QfSyncPage {
  return { sync_until_sequence: 1, has_more: more, next_page_url: more ? "/api/v4/resources/sync?cursor=x" : null, next_sync_token: more ? null : token, mutations };
}

export function mutation(resource: string, sequence: number, type: string, extra: Partial<QfMutation> = {}): QfMutation {
  const [group, id] = resource.split(":");
  return { sequence, type, resource_group: group, resource_id: Number(id), record_type: null, record_key: null, source_record_id: null, data: null, snapshot_url: null, ...extra };
}

/** A fake page font: distinct bytes per page and version. */
export const fontBytes = (page: number, version = 1) => new Uint8Array([version, page, 0x77, 0x4f, 0x46, 0x32]);
