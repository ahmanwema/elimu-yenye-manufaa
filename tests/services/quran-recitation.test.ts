import { beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { AuthorizationError } from "@/server/authz/policy";
import { signOffJuz } from "@/server/services/quran";
import {
  addPiece,
  authorizePieceAudio,
  authorizeQfAudio,
  copyPieces,
  createReciter,
  fillPiecesPerAyah,
  finishPieceUpload,
  listStudyReciters,
  myRecentStudy,
  pieceEditor,
  recordStudyPosition,
  removePiece,
  reservePieceUpload,
  setReciterActive,
  studyChapter,
  updatePieceText,
} from "@/server/services/quran-recitation";
import { runQuranSync } from "@/server/services/quran-sync";
import { MAX_QURAN_AUDIO_BYTES, QURAN_AUDIO_BUCKET } from "@/server/storage/object-storage";
import { actor, createTestPrisma, FakeStorage } from "../db/prisma";
import { U } from "../support/fixture";
import { FakeQf, fontBytes, MINI_RECITATION_ID, miniCore, miniMushaf, miniRecitation } from "../support/quran";

// Stage Q1 (A165, A166, A169 A): reciters, pieces cut from word to word, and private self-study.
// Mini timings: surah 1 — 1:1 0–2500 ms (words 0–1000, 1000–2000), 1:2 2500–5000;
// surah 2 — 2:1 0–3500, 2:2 3500–6000, 2:3 6000–8500.

let db: PrismaClient;
let storage: FakeStorage;
let qf: FakeQf;
let upload: string;
let qfReciter: string;

const as = (id: string) => actor(db, id);
const sync = () => runQuranSync({ db, storage, client: qf, deadline: Date.now() + 600_000 }, null);

beforeEach(async () => {
  ({ db } = await createTestPrisma());
  storage = new FakeStorage();
  qf = new FakeQf()
    .resource("quran_core:1", miniCore())
    .resource("mushafs:19", miniMushaf())
    .resource(`chapter_recitations:${MINI_RECITATION_ID}`, miniRecitation());
  for (const p of [1, 2, 3]) qf.fonts.set(p, fontBytes(p));
  const sa = await as(U.superAdmin);
  upload = (await createReciter(db, sa, { source: "UPLOAD", name: "Qari A", permissionNote: "Written permission 2026-12-08" })).reciterId;
  qfReciter = (await createReciter(db, sa, { source: "QURAN_FOUNDATION", name: "Alafasy", permissionNote: "Quran Foundation terms", qfRecitationId: MINI_RECITATION_ID })).reciterId;
  await sync();
});

describe("reciters", () => {
  it("the sync fetches the recitation of a Quran Foundation reciter", async () => {
    expect(await db.quranRecitationFile.count()).toBe(2);
    expect(await db.quranRecitationTiming.count()).toBe(5);
  });

  it("only the Super Admin adds them; a recitation is added once; a permission note is required", async () => {
    const sa = await as(U.superAdmin);
    await expect(createReciter(db, await as(U.adminA), { source: "UPLOAD", name: "X", permissionNote: "y" })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(createReciter(db, sa, { source: "QURAN_FOUNDATION", name: "X", permissionNote: "y", qfRecitationId: MINI_RECITATION_ID })).rejects.toMatchObject({ code: "conflict" });
    await expect(createReciter(db, sa, { source: "UPLOAD", name: "X", permissionNote: " " })).rejects.toMatchObject({ code: "invalid_input" });
    expect(await db.auditEvent.count({ where: { action: "QURAN_RECITER_SAVED" } })).toBe(2);
  });

  it("students see an uploaded reciter only once a piece has audio, and no inactive reciter", async () => {
    const student = await as(U.studentX);
    expect((await listStudyReciters(db, student)).map((r) => r.id)).toEqual([qfReciter]);
    await setReciterActive(db, await as(U.superAdmin), { reciterId: qfReciter, active: false });
    expect(await listStudyReciters(db, student)).toEqual([]);
    await expect(studyChapter(db, student, { reciterId: qfReciter, chapter: 1 })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("pieces", () => {
  it("follow each other with no gap: each starts after the previous one; only the end is chosen", async () => {
    const sa = await as(U.superAdmin);
    await addPiece(db, sa, { reciterId: upload, chapter: 2, endVerse: 1, endWord: 2 });
    await addPiece(db, sa, { reciterId: upload, chapter: 2, endVerse: 2, endWord: 1, text: "نص مكتوب" });
    const ed = await pieceEditor(db, sa, { reciterId: upload, chapter: 2 });
    expect(ed.pieces.map((p) => [p.start, p.end])).toEqual([
      [{ verse: 1, word: 1 }, { verse: 1, word: 2 }],
      [{ verse: 1, word: 3 }, { verse: 2, word: 1 }],
    ]);
    // Text left empty: the words' own text, without the tajwid markup.
    expect(ed.pieces[0].text).toBe("ك2:1.1 ك2:1.2");
    expect(ed.pieces[1].text).toBe("نص مكتوب");
    expect(ed.nextStart).toEqual({ verse: 2, word: 2 });
    expect(ed.nextStartPage).toBe(2);
    expect(ed.wordsPerVerse).toEqual([3, 2, 2]);
    // An end before the next start, or past the surah, is refused.
    await expect(addPiece(db, sa, { reciterId: upload, chapter: 2, endVerse: 2, endWord: 1 })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(addPiece(db, sa, { reciterId: upload, chapter: 2, endVerse: 3, endWord: 3 })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(addPiece(db, sa, { reciterId: upload, chapter: 2, endVerse: 4, endWord: 1 })).rejects.toMatchObject({ code: "invalid_input" });
    await addPiece(db, sa, { reciterId: upload, chapter: 2, endVerse: 3, endWord: 2 });
    const done = await pieceEditor(db, sa, { reciterId: upload, chapter: 2 });
    expect(done.nextStart).toBeNull();
    await expect(addPiece(db, sa, { reciterId: upload, chapter: 2, endVerse: 3, endWord: 2 })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("a Quran Foundation piece takes its window from the word timings", async () => {
    const sa = await as(U.superAdmin);
    await addPiece(db, sa, { reciterId: qfReciter, chapter: 1, endVerse: 1, endWord: 1 });
    await addPiece(db, sa, { reciterId: qfReciter, chapter: 1, endVerse: 2, endWord: 2 });
    const pieces = await db.quranAudioPiece.findMany({ where: { reciterId: qfReciter }, orderBy: { ordinal: "asc" } });
    expect(pieces.map((p) => [p.startMs, p.endMs])).toEqual([
      [0, 1000],
      [1000, 5000],
    ]);
  });

  it("with no saved pieces a Quran Foundation reciter plays one piece per ayah; fill saves them", async () => {
    const sa = await as(U.superAdmin);
    await signOffJuz(db, sa, { juz: 1 });
    await signOffJuz(db, sa, { juz: 2 });
    const s = await studyChapter(db, await as(U.studentX), { reciterId: qfReciter, chapter: 2 });
    expect(s.pieces.map((p) => [p.ordinal, p.id, p.audio && "startMs" in p.audio ? [p.audio.startMs, p.audio.endMs] : null])).toEqual([
      [1, null, [0, 3500]],
      [2, null, [3500, 6000]],
      [3, null, [6000, 8500]],
    ]);
    expect(s.pieces[0].audio?.url).toBe(`/api/quran/audio/qf/${qfReciter}/2`);
    // A first piece by hand, then the rest one per ayah (the first ends where ayah 1 ends).
    await addPiece(db, sa, { reciterId: qfReciter, chapter: 2, endVerse: 1, endWord: 1 });
    expect(await fillPiecesPerAyah(db, sa, { reciterId: qfReciter, chapter: 2 })).toEqual({ added: 3 });
    const saved = await db.quranAudioPiece.findMany({ where: { reciterId: qfReciter, chapterId: 2 }, orderBy: { ordinal: "asc" } });
    expect(saved.map((p) => `${p.startVerse}:${p.startWord}-${p.endVerse}:${p.endWord}`)).toEqual(["1:1-1:1", "1:2-1:3", "2:1-2:2", "3:1-3:2"]);
    expect(saved[2].text).toBe("آية 2:2");
    await expect(fillPiecesPerAyah(db, sa, { reciterId: upload, chapter: 2 })).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("removing a piece removes its audio too", async () => {
    const sa = await as(U.superAdmin);
    const { pieceId } = await addPiece(db, sa, { reciterId: upload, chapter: 1, endVerse: 1, endWord: 2 });
    await reservePieceUpload(db, storage, sa, { pieceId, mimeType: "audio/mpeg" });
    const key = (await db.quranAudioPiece.findUniqueOrThrow({ where: { id: pieceId } })).storageObjectKey!;
    await removePiece(db, storage, sa, { pieceId });
    expect(await db.quranAudioPiece.count()).toBe(0);
    expect(storage.deleted).toContain(`${QURAN_AUDIO_BUCKET}/${key}`);
    await expect(removePiece(db, storage, sa, { pieceId })).rejects.toMatchObject({ code: "not_found" });
  });

  it("a piece removed from the middle leaves a gap; new pieces fill it, stay inside it and are numbered in reading order", async () => {
    const sa = await as(U.superAdmin);
    const r = { reciterId: upload, chapter: 2 };
    const ids: string[] = [];
    for (const [endVerse, endWord] of [[1, 3], [2, 2], [3, 2]]) ids.push((await addPiece(db, sa, { ...r, endVerse, endWord })).pieceId);
    await removePiece(db, storage, sa, { pieceId: ids[1] });
    let ed = await pieceEditor(db, sa, r);
    expect(ed.pieces.map((p) => [p.ordinal, `${p.start.verse}:${p.start.word}-${p.end.verse}:${p.end.word}`])).toEqual([
      [1, "1:1-1:3"],
      [2, "3:1-3:2"],
    ]);
    expect([ed.nextStart, ed.nextEnd]).toEqual([{ verse: 2, word: 1 }, { verse: 2, word: 2 }]);
    // A piece may not run into the piece after the gap.
    await expect(addPiece(db, sa, { ...r, endVerse: 3, endWord: 1 })).rejects.toMatchObject({ code: "invalid_input" });
    await addPiece(db, sa, { ...r, endVerse: 2, endWord: 1 });
    await addPiece(db, sa, { ...r, endVerse: 2, endWord: 2 });
    ed = await pieceEditor(db, sa, r);
    expect(ed.pieces.map((p) => [p.ordinal, `${p.start.verse}:${p.start.word}-${p.end.verse}:${p.end.word}`])).toEqual([
      [1, "1:1-1:3"],
      [2, "2:1-2:1"],
      [3, "2:2-2:2"],
      [4, "3:1-3:2"],
    ]);
    expect([ed.nextStart, ed.nextEnd]).toEqual([null, null]);
  });

  it("pieces copy to another reciter with that reciter's own timings; a surah it already has is skipped", async () => {
    const sa = await as(U.superAdmin);
    await addPiece(db, sa, { reciterId: upload, chapter: 1, endVerse: 1, endWord: 1, text: "نص أول" });
    await addPiece(db, sa, { reciterId: upload, chapter: 1, endVerse: 2, endWord: 2 });
    await addPiece(db, sa, { reciterId: upload, chapter: 2, endVerse: 3, endWord: 2 });
    await addPiece(db, sa, { reciterId: qfReciter, chapter: 2, endVerse: 1, endWord: 3 });
    expect((await pieceEditor(db, sa, { reciterId: qfReciter, chapter: 1 })).others).toEqual([{ id: upload, name: "Qari A" }]);
    await expect(copyPieces(db, await as(U.teacherA), { fromReciterId: upload, toReciterId: qfReciter })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(copyPieces(db, sa, { fromReciterId: upload, toReciterId: upload })).rejects.toMatchObject({ code: "invalid_input" });
    expect(await copyPieces(db, sa, { fromReciterId: upload, toReciterId: qfReciter })).toEqual({ copied: [1], skipped: [2] });
    const copied = await db.quranAudioPiece.findMany({ where: { reciterId: qfReciter, chapterId: 1 }, orderBy: { ordinal: "asc" } });
    expect(copied.map((p) => [p.ordinal, `${p.startVerse}:${p.startWord}-${p.endVerse}:${p.endWord}`, p.text, p.startMs, p.endMs, p.storageObjectKey])).toEqual([
      [1, "1:1-1:1", "نص أول", 0, 1000, null],
      [2, "1:2-2:2", copied[1].text, 1000, 5000, null],
    ]);
    // Copied once: a second copy skips it.
    expect(await copyPieces(db, sa, { fromReciterId: upload, toReciterId: qfReciter, chapter: 1 })).toEqual({ copied: [], skipped: [1] });
  });

  it("fill per ayah fills every gap and never runs into a saved piece", async () => {
    const sa = await as(U.superAdmin);
    const r = { reciterId: qfReciter, chapter: 2 };
    const first = (await addPiece(db, sa, { ...r, endVerse: 1, endWord: 3 })).pieceId;
    await addPiece(db, sa, { ...r, endVerse: 2, endWord: 1 });
    await removePiece(db, storage, sa, { pieceId: first });
    expect(await fillPiecesPerAyah(db, sa, r)).toEqual({ added: 3 });
    const saved = await db.quranAudioPiece.findMany({ where: { reciterId: qfReciter, chapterId: 2 }, orderBy: { ordinal: "asc" } });
    expect(saved.map((p) => `${p.ordinal} ${p.startVerse}:${p.startWord}-${p.endVerse}:${p.endWord}`)).toEqual(["1 1:1-1:3", "2 2:1-2:1", "3 2:2-2:2", "4 3:1-3:2"]);
    expect(saved[0].text).toBe("آية 2:1");
  });

  it("uploads: audio only, at most 2 MiB, and only for uploaded reciters; a new upload replaces the old", async () => {
    const sa = await as(U.superAdmin);
    const { pieceId } = await addPiece(db, sa, { reciterId: upload, chapter: 1, endVerse: 2, endWord: 2 });
    await expect(reservePieceUpload(db, storage, sa, { pieceId, mimeType: "video/mp4" })).rejects.toMatchObject({ code: "invalid_input" });
    await reservePieceUpload(db, storage, sa, { pieceId, mimeType: "audio/mpeg" });
    const first = (await db.quranAudioPiece.findUniqueOrThrow({ where: { id: pieceId } })).storageObjectKey!;
    await expect(finishPieceUpload(db, storage, sa, { pieceId })).rejects.toMatchObject({ code: "invalid_media" }); // nothing stored
    storage.put(QURAN_AUDIO_BUCKET, first, MAX_QURAN_AUDIO_BYTES + 1);
    await expect(finishPieceUpload(db, storage, sa, { pieceId })).rejects.toMatchObject({ code: "invalid_media" });
    await reservePieceUpload(db, storage, sa, { pieceId, mimeType: "audio/mp4" });
    expect(storage.deleted).toContain(`${QURAN_AUDIO_BUCKET}/${first}`);
    const second = (await db.quranAudioPiece.findUniqueOrThrow({ where: { id: pieceId } })).storageObjectKey!;
    storage.put(QURAN_AUDIO_BUCKET, second, 1000);
    await finishPieceUpload(db, storage, sa, { pieceId });
    expect(await db.quranAudioPiece.findUniqueOrThrow({ where: { id: pieceId } })).toMatchObject({ byteSize: 1000, mimeType: "audio/mp4" });
    const qfPiece = (await addPiece(db, sa, { reciterId: qfReciter, chapter: 1, endVerse: 1, endWord: 2 })).pieceId;
    await expect(reservePieceUpload(db, storage, sa, { pieceId: qfPiece, mimeType: "audio/mpeg" })).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("only the Super Admin edits pieces", async () => {
    const sa = await as(U.superAdmin);
    const { pieceId } = await addPiece(db, sa, { reciterId: upload, chapter: 1, endVerse: 1, endWord: 2 });
    const t = await as(U.teacherA);
    await expect(pieceEditor(db, t, { reciterId: upload, chapter: 1 })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(addPiece(db, t, { reciterId: upload, chapter: 1, endVerse: 2, endWord: 2 })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(updatePieceText(db, t, { pieceId, text: "x" })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(removePiece(db, storage, t, { pieceId })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(reservePieceUpload(db, storage, t, { pieceId, mimeType: "audio/mpeg" })).rejects.toBeInstanceOf(AuthorizationError);
    await updatePieceText(db, sa, { pieceId, text: "  نص  " });
    expect((await db.quranAudioPiece.findUniqueOrThrow({ where: { id: pieceId } })).text).toBe("نص");
  });
});

describe("self-study", () => {
  it("a closed page's pieces are marked closed; the place is remembered for that person only", async () => {
    const sa = await as(U.superAdmin);
    await signOffJuz(db, sa, { juz: 2 }); // page 3 opens; pages 1–2 stay closed
    const x = await as(U.studentX);
    const s = await studyChapter(db, x, { reciterId: qfReciter, chapter: 2 });
    expect(s.pieces.map((p) => [p.page, p.open])).toEqual([
      [2, false],
      [2, false],
      [3, true],
    ]);
    expect(s.resume).toBe(1);
    await recordStudyPosition(db, x, { reciterId: qfReciter, chapter: 2, ordinal: 3 });
    expect((await studyChapter(db, x, { reciterId: qfReciter, chapter: 2 })).resume).toBe(3);
    const y = await as(U.studentY);
    expect((await studyChapter(db, y, { reciterId: qfReciter, chapter: 2 })).resume).toBe(1);
    expect(await myRecentStudy(db, y)).toEqual([]);
    expect((await myRecentStudy(db, x)).map((r) => [r.chapter, r.ordinal, r.reciterName])).toEqual([[2, 3, "Alafasy"]]);
    await expect(recordStudyPosition(db, await as(U.parentActive), { reciterId: qfReciter, chapter: 2, ordinal: 1 })).rejects.toBeInstanceOf(AuthorizationError);
  });
});

describe("audio", () => {
  async function uploadedPiece(chapter: number, endVerse: number, endWord: number) {
    const sa = await as(U.superAdmin);
    const { pieceId } = await addPiece(db, sa, { reciterId: upload, chapter, endVerse, endWord });
    await reservePieceUpload(db, storage, sa, { pieceId, mimeType: "audio/mpeg" });
    const key = (await db.quranAudioPiece.findUniqueOrThrow({ where: { id: pieceId } })).storageObjectKey!;
    storage.put(QURAN_AUDIO_BUCKET, key, 500);
    await finishPieceUpload(db, storage, sa, { pieceId });
    return pieceId;
  }

  it("an uploaded piece is heard only when its page is open and its reciter active", async () => {
    const pieceId = await uploadedPiece(1, 2, 2); // page 1, juz 1
    const x = await as(U.studentX);
    await expect(authorizePieceAudio(db, x, pieceId)).rejects.toBeInstanceOf(AuthorizationError);
    expect(await authorizePieceAudio(db, await as(U.superAdmin), pieceId)).toMatchObject({ bucket: QURAN_AUDIO_BUCKET });
    await signOffJuz(db, await as(U.superAdmin), { juz: 1 });
    expect(await authorizePieceAudio(db, x, pieceId)).toMatchObject({ bucket: QURAN_AUDIO_BUCKET });
    await setReciterActive(db, await as(U.superAdmin), { reciterId: upload, active: false });
    await expect(authorizePieceAudio(db, x, pieceId)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(authorizePieceAudio(db, await as(U.parentActive), pieceId)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(authorizePieceAudio(db, x, "not-a-uuid")).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("a Quran Foundation recitation is relayed only for an open surah, and only from an allowed host", async () => {
    const x = await as(U.studentX);
    await expect(authorizeQfAudio(db, x, qfReciter, 2)).rejects.toBeInstanceOf(AuthorizationError);
    await signOffJuz(db, await as(U.superAdmin), { juz: 2 });
    expect(await authorizeQfAudio(db, x, qfReciter, 2)).toBe("https://download.quranicaudio.com/qdc/test/2.mp3");
    await expect(authorizeQfAudio(db, x, qfReciter, 1)).rejects.toBeInstanceOf(AuthorizationError); // juz 1 not signed
    await expect(authorizeQfAudio(db, x, upload, 2)).rejects.toBeInstanceOf(AuthorizationError);
    // A file address that is not on an allowed host is never fetched.
    await db.quranRecitationFile.updateMany({ where: { chapterId: 2 }, data: { audioUrl: "https://evil.example/2.mp3" } });
    await expect(authorizeQfAudio(db, await as(U.superAdmin), qfReciter, 2)).rejects.toBeInstanceOf(AuthorizationError);
  });
});

describe("pieces: whole ayahs before the chosen piece (fillBefore)", () => {
  it("each ayah up to the chosen word's ayah becomes a piece, then the piece starts at that ayah", async () => {
    const sa = await as(U.superAdmin);
    await addPiece(db, sa, { reciterId: upload, chapter: 2, endVerse: 1, endWord: 2 });
    await addPiece(db, sa, { reciterId: upload, chapter: 2, endVerse: 3, endWord: 1, fillBefore: true });
    const ed = await pieceEditor(db, sa, { reciterId: upload, chapter: 2 });
    expect(ed.pieces.map((p) => [p.start, p.end])).toEqual([
      [{ verse: 1, word: 1 }, { verse: 1, word: 2 }],
      // The rest of ayah 1 (a start inside an ayah ends with that ayah), then ayah 2 whole.
      [{ verse: 1, word: 3 }, { verse: 1, word: 3 }],
      [{ verse: 2, word: 1 }, { verse: 2, word: 2 }],
      [{ verse: 3, word: 1 }, { verse: 3, word: 1 }],
    ]);
    expect(ed.pieces[1].text).toBe("ك2:1.3");
    expect(ed.nextStart).toEqual({ verse: 3, word: 2 });
  });

  it("a Quran Foundation reciter's pieces get their windows; within one ayah it is an ordinary add", async () => {
    const sa = await as(U.superAdmin);
    await addPiece(db, sa, { reciterId: qfReciter, chapter: 2, endVerse: 3, endWord: 1, fillBefore: true });
    await addPiece(db, sa, { reciterId: qfReciter, chapter: 2, endVerse: 3, endWord: 2, fillBefore: true });
    const pieces = await db.quranAudioPiece.findMany({ where: { reciterId: qfReciter, chapterId: 2 }, orderBy: { ordinal: "asc" } });
    expect(pieces.map((p) => [`${p.startVerse}:${p.startWord}-${p.endVerse}:${p.endWord}`, p.startMs, p.endMs])).toEqual([
      ["1:1-1:3", 0, 3500],
      ["2:1-2:2", 3500, 6000],
      ["3:1-3:1", 6000, 7000],
      ["3:2-3:2", 7000, 8500],
    ]);
  });

  it("nothing is saved when one of the pieces cannot be cut", async () => {
    const sa = await as(U.superAdmin);
    await db.quranRecitationTiming.deleteMany({ where: { verseKey: "2:2" } });
    await expect(addPiece(db, sa, { reciterId: qfReciter, chapter: 2, endVerse: 3, endWord: 1, fillBefore: true })).rejects.toMatchObject({ code: "invalid_state" });
    expect(await db.quranAudioPiece.count({ where: { reciterId: qfReciter } })).toBe(0);
  });

  it("the editor carries the relayed file and the timings, to hear a piece before saving it", async () => {
    const sa = await as(U.superAdmin);
    const ed = await pieceEditor(db, sa, { reciterId: qfReciter, chapter: 2 });
    expect(ed.qf?.url).toBe(`/api/quran/audio/qf/${qfReciter}/2`);
    expect(ed.qf?.timings[2]).toMatchObject({ fromMs: 3500, toMs: 6000 });
    expect((await pieceEditor(db, sa, { reciterId: upload, chapter: 2 })).qf).toBeNull();
  });
});
