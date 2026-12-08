import { randomBytes, randomUUID } from "node:crypto";

/**
 * Vendor-neutral object storage contract. The approved backend is Supabase Storage
 * (A38); see ./supabase-storage.ts. Application code depends only on this interface.
 *
 * Rules:
 * - Buckets are PRIVATE. Nothing is served from a public URL.
 * - Object keys are generated server-side and are never accepted from a client.
 * - Access is decided by the database + authz layer, then granted with a short-lived
 *   signed URL. The key itself confers no authority, and nothing is inferred from it.
 * - Objects are removed only by the approved purge (after the grace period) or when an
 *   upload was never finalized — never as part of a normal request.
 */
export interface ObjectStorage {
  createSignedUploadUrl(bucket: string, key: string): Promise<{ url: string }>;
  createSignedDownloadUrl(bucket: string, key: string, expiresInSeconds: number): Promise<{ url: string }>;
  /** Server-side check of what was actually stored (never trust a client-reported size). */
  statObject(bucket: string, key: string): Promise<{ exists: false } | { exists: true; byteSize: number }>;
  /** Server-side ranged read, used to inspect a stored file's container metadata. */
  readRange(bucket: string, key: string, offset: number, length: number): Promise<Uint8Array>;
  /** Removes an object. Missing objects are not an error (idempotent purge). */
  deleteObject(bucket: string, key: string): Promise<void>;
  /** Server-side write of content the server itself fetched (never client bytes). */
  putObject(bucket: string, key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** Server-side read of a whole (small) object. */
  readObject(bucket: string, key: string): Promise<Uint8Array>;
}

/** Private bucket for standalone correction clips. Not created by this code. */
export const CORRECTION_CLIP_BUCKET = "correction-clips";

/**
 * Private bucket for full-session recordings and their approved segments (Option C).
 * NOT created yet — creating it on the dev project needs owner approval (see
 * docs/testing/dev-supabase-verification.md). No capture pipeline writes to it yet.
 */
export const RECORDING_BUCKET = "recordings";

/** Engineering default; not a business rule. */
export const SIGNED_DOWNLOAD_TTL_SECONDS = 300;

/** A69: correction clips are AAC audio in an M4A container. Stored MIME type of a finalized clip. */
export const CORRECTION_CLIP_MIME_TYPE = "audio/mp4";
/** MIME types a client may declare for an M4A upload (the server still inspects the bytes). */
export const ACCEPTED_CLIP_UPLOAD_TYPES = ["audio/mp4", "audio/x-m4a", "audio/m4a"] as const;
/** A69: maximum correction clip duration. */
export const MAX_CORRECTION_CLIP_MS = 60_000;
/**
 * A91/A98: maximum correction clip file size — 10 MB, confirmed as exactly 10 × 1024 × 1024
 * = 10,485,760 bytes (never 10,000,000). Same value in the DB CHECK and the bucket limit.
 */
export const MAX_CORRECTION_CLIP_BYTES = 10 * 1024 * 1024;

/**
 * Non-guessable key for a new object. Deliberately contains no tenant, student, teacher or
 * correction identifiers: those relationships live in the database and are never derived
 * from the path.
 */
function newObjectKey(prefix: string): string {
  return `${prefix}/${randomUUID()}/${randomBytes(16).toString("base64url")}`;
}

export function newCorrectionClipObjectKey(): string {
  return newObjectKey("clips");
}

export function newRecordingObjectKey(): string {
  return newObjectKey("recordings");
}

export function newRecordingSegmentObjectKey(): string {
  return newObjectKey("segments");
}

/** M6 (A160): a live session's audio, recorded in the teacher's browser, one file per piece. */
export function newRecordingAudioObjectKey(): string {
  return newObjectKey("session-audio");
}
/** Browsers record Opus in WebM (Chrome, Firefox, Android) or AAC in MP4 (Safari, iPhone). */
export const RECORDING_AUDIO_MIME_TYPES = ["audio/webm", "audio/mp4", "audio/ogg"] as const;
/** Same ceiling as a correction clip (10 MiB); a minute of speech is well under 1 MiB. */
export const MAX_RECORDING_AUDIO_CHUNK_BYTES = 10 * 1024 * 1024;
/** Length of one piece. Engineering default, not a business rule. */
export const RECORDING_AUDIO_CHUNK_MS = 60_000;

/**
 * A163: private bucket for prepared lesson materials (books, notes), one picture per page. The
 * teacher's browser makes the pictures; the original PDF is never uploaded.
 */
export const LESSON_MATERIAL_BUCKET = "lesson-materials";
export const LESSON_MATERIAL_PAGE_MIME_TYPES = ["image/webp", "image/jpeg", "image/png"] as const;
/** One page picture: 3 MiB (same value in the DB CHECK and the bucket limit). */
export const MAX_LESSON_MATERIAL_PAGE_BYTES = 3 * 1024 * 1024;

export function newLessonMaterialPageObjectKey(): string {
  return newObjectKey("material-pages");
}

/**
 * Qur'an stage Q1 (A168): the colour font of each Mus-haf page, copied from Quran Foundation by
 * the sync (their terms allow caching fonts, with credit). Served only through our font route, so
 * no reader's page view reaches a third party.
 */
export const QURAN_FONT_BUCKET = "quran-fonts";
export const QURAN_FONT_MIME_TYPE = "font/woff2";
/** One page font is about 100 KB; 2 MiB is the ceiling (same value in the DB CHECK and the bucket). */
export const MAX_QURAN_FONT_BYTES = 2 * 1024 * 1024;

export function newQuranFontObjectKey(): string {
  return newObjectKey("quran-fonts");
}

/** Qur'an stage Q1: audio pieces the Super Admin uploads for a reciter (A165). */
export const QURAN_AUDIO_BUCKET = "quran-audio";
export const QURAN_AUDIO_MIME_TYPES = ["audio/mpeg", "audio/mp4"] as const;
/** One piece (an ayah or part of one): 2 MiB (same value in the DB CHECK and the bucket). */
export const MAX_QURAN_AUDIO_BYTES = 2 * 1024 * 1024;

export function newQuranAudioObjectKey(): string {
  return newObjectKey("quran-audio");
}
