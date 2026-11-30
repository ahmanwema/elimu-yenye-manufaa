"use server";

import type { ActionResult } from "@/lib/action-result";
import {
  archiveLessonMaterial,
  createLessonMaterial,
  finishMaterialPages,
  reserveMaterialPages,
  sessionMaterials,
  type SessionMaterial,
} from "@/server/services/lesson-materials";
import { listBoardMaterialPages } from "@/server/services/whiteboard";
import type { BoardMaterialPage } from "@/server/services/lesson-materials";
import { createSupabaseObjectStorage } from "@/server/storage/supabase-storage";
import { field, runAsActor, runAsActorQuiet } from "./run";

// Lesson preparation (A163). Every service authorizes the actor itself; these only pass input on.
// The upload calls come from the teacher's browser page by page, so they do not refresh the page.

export async function createLessonMaterialAction(input: unknown): Promise<ActionResult<{ materialId: string }>> {
  return runAsActorQuiet((db, actor) => createLessonMaterial(db, actor, input));
}

export async function reserveMaterialPagesAction(input: unknown): Promise<ActionResult<{ pageNo: number; uploadUrl: string }[]>> {
  return runAsActorQuiet((db, actor) => reserveMaterialPages(db, createSupabaseObjectStorage(), actor, input));
}

export async function finishMaterialPagesAction(input: unknown): Promise<ActionResult<{ done: number; ready: boolean }>> {
  return runAsActorQuiet((db, actor) => finishMaterialPages(db, createSupabaseObjectStorage(), actor, input));
}

export async function archiveLessonMaterialAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  return runAsActor(async (db, actor) => {
    await archiveLessonMaterial(db, actor, { materialId: field(formData, "materialId") });
  });
}

/** In a lesson, for a teaching role: the class's ready materials, each at the page where the class stopped. */
export async function sessionMaterialsAction(sessionId: string): Promise<ActionResult<SessionMaterial[]>> {
  return runAsActorQuiet((db, actor) => sessionMaterials(db, actor, sessionId));
}

/** The prepared pages shown on this lesson's board (for everyone who may see the board). */
export async function boardMaterialPagesAction(sessionId: string): Promise<ActionResult<BoardMaterialPage[]>> {
  return runAsActorQuiet((db, actor) => listBoardMaterialPages(db, actor, sessionId));
}
