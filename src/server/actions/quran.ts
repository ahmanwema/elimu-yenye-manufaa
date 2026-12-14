"use server";

import type { ActionResult } from "@/lib/action-result";
import { isQuranFoundationConfigured } from "@/env";
import { createQuranFoundationClient } from "@/server/quran/qf-client";
import { getQuranPage, quranIndex, revokeJuzSignoff, signOffJuz, type QuranPageResult, type SurahEntry } from "@/server/services/quran";
import {
  addPiece,
  createReciter,
  fillPiecesPerAyah,
  finishPieceUpload,
  pieceEditor,
  recordStudyPosition,
  copyPieces,
  removePiece,
  reservePieceUpload,
  setReciterActive,
  studyChapter,
  updatePieceText,
  type PieceEditor,
  type StudySession,
} from "@/server/services/quran-recitation";
import { runQuranSync, type SyncSummary } from "@/server/services/quran-sync";
import { DomainError } from "@/server/services/errors";
import { createSupabaseObjectStorage } from "@/server/storage/supabase-storage";
import { field, runAsActor, runAsActorQuiet } from "./run";

// Qur'an darsa, stage Q1 (A165–A169). Every service authorizes the actor itself; these only pass
// input on. The Super Admin actions (sync, sign-off, reciters, pieces) refuse anyone else.

/** Reader: one Mus-haf page, behind the juz sign-off gate. */
export async function quranPageAction(page: number): Promise<ActionResult<QuranPageResult>> {
  return runAsActorQuiet((db, actor) => getQuranPage(db, actor, page));
}

/** The surah list with first pages (which are open), for choosing a page in a live halaqa (A171). */
export async function quranSurahsAction(): Promise<ActionResult<SurahEntry[]>> {
  return runAsActorQuiet(async (db, actor) => (await quranIndex(db, actor)).surahs);
}

/** Self-study: a surah's pieces for a reciter, and where this person stopped. */
export async function studyChapterAction(input: unknown): Promise<ActionResult<StudySession>> {
  return runAsActorQuiet((db, actor) => studyChapter(db, actor, input));
}

export async function recordStudyPositionAction(input: unknown): Promise<ActionResult> {
  return runAsActorQuiet((db, actor) => recordStudyPosition(db, actor, input));
}

/** Super Admin: one sync run now (the scheduled job runs it daily). */
export async function syncQuranNowAction(): Promise<ActionResult<SyncSummary>> {
  return runAsActor(async (db, actor) => {
    if (!isQuranFoundationConfigured()) throw new DomainError("invalid_state");
    return runQuranSync({ db, storage: createSupabaseObjectStorage(), client: createQuranFoundationClient(), deadline: Date.now() + 240_000 }, actor);
  });
}

export async function signOffJuzAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  return runAsActor((db, actor) => signOffJuz(db, actor, { juz: field(formData, "juz"), note: field(formData, "note") }));
}

export async function revokeJuzSignoffAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  return runAsActor((db, actor) => revokeJuzSignoff(db, actor, { juz: field(formData, "juz") }));
}

export async function createReciterAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  return runAsActor(async (db, actor) => {
    await createReciter(db, actor, {
      source: field(formData, "source"),
      name: field(formData, "name"),
      permissionNote: field(formData, "permissionNote"),
      qfRecitationId: field(formData, "qfRecitationId"),
    });
  });
}

export async function setReciterActiveAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  return runAsActor((db, actor) => setReciterActive(db, actor, { reciterId: field(formData, "reciterId"), active: field(formData, "active") === "true" }));
}

export async function pieceEditorAction(input: unknown): Promise<ActionResult<PieceEditor>> {
  return runAsActorQuiet((db, actor) => pieceEditor(db, actor, input));
}

export async function addPieceAction(input: unknown): Promise<ActionResult<{ pieceId: string }>> {
  return runAsActorQuiet((db, actor) => addPiece(db, actor, input));
}

export async function fillPiecesPerAyahAction(input: unknown): Promise<ActionResult<{ added: number }>> {
  return runAsActorQuiet((db, actor) => fillPiecesPerAyah(db, actor, input));
}

export async function copyPiecesAction(input: unknown): Promise<ActionResult<{ copied: number[]; skipped: number[] }>> {
  return runAsActorQuiet((db, actor) => copyPieces(db, actor, input));
}

export async function removePieceAction(input: unknown): Promise<ActionResult> {
  return runAsActorQuiet((db, actor) => removePiece(db, createSupabaseObjectStorage(), actor, input));
}

export async function updatePieceTextAction(input: unknown): Promise<ActionResult> {
  return runAsActorQuiet((db, actor) => updatePieceText(db, actor, input));
}

export async function reservePieceUploadAction(input: unknown): Promise<ActionResult<{ uploadUrl: string }>> {
  return runAsActorQuiet((db, actor) => reservePieceUpload(db, createSupabaseObjectStorage(), actor, input));
}

export async function finishPieceUploadAction(input: unknown): Promise<ActionResult> {
  return runAsActorQuiet((db, actor) => finishPieceUpload(db, createSupabaseObjectStorage(), actor, input));
}
