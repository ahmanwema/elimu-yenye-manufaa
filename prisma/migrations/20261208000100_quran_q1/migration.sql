-- Qur'an darsa, stage Q1: content and self-study (A165–A169). ADDITIVE.
--
-- The Quran Foundation tables are a copy kept by Content Sync (quran_core:1, mushafs:19 and the
-- chosen reciters' chapter_recitations). Their ids are Quran Foundation's ids; a synced resource
-- is replaced whole, so they have no foreign keys between them. quran_page_assets holds our own
-- per-page record (the stored colour font, layout checksum, juz). A juz is shown to students only
-- after the Super Admin signed it off against the printed Mus-haf; the sign-off pins every page's
-- checksums, so a page that changes later closes the juz again (A169 B). Reciters are uploaded
-- recordings or Quran Foundation reciters cut by word timings (A169 A). Positions are private.

-- AlterEnum


ALTER TYPE "AuditAction" ADD VALUE 'QURAN_SYNC_RUN';
ALTER TYPE "AuditAction" ADD VALUE 'QURAN_JUZ_SIGNED_OFF';
ALTER TYPE "AuditAction" ADD VALUE 'QURAN_JUZ_SIGNOFF_REVOKED';
ALTER TYPE "AuditAction" ADD VALUE 'QURAN_RECITER_SAVED';
ALTER TYPE "AuditAction" ADD VALUE 'QURAN_PIECES_CHANGED';

-- AlterEnum


ALTER TYPE "AuditTargetType" ADD VALUE 'QURAN_SYNC_STATE';
ALTER TYPE "AuditTargetType" ADD VALUE 'QURAN_JUZ_SIGNOFF';
ALTER TYPE "AuditTargetType" ADD VALUE 'QURAN_RECITER';

-- CreateTable
CREATE TABLE "quran_sync_states" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "resource" TEXT NOT NULL,
    "sync_token" TEXT,
    "sync_sequence" INTEGER,
    "last_attempt_at" TIMESTAMPTZ(6),
    "last_success_at" TIMESTAMPTZ(6),
    "last_error" TEXT,

    CONSTRAINT "quran_sync_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quran_chapters" (
    "id" INTEGER NOT NULL,
    "name_arabic" TEXT NOT NULL,
    "name_simple" TEXT NOT NULL,
    "bismillah_pre" BOOLEAN NOT NULL,
    "verses_count" INTEGER NOT NULL,
    "revelation_place" TEXT NOT NULL,

    CONSTRAINT "quran_chapters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quran_verses" (
    "id" INTEGER NOT NULL,
    "chapter_id" INTEGER NOT NULL,
    "verse_number" INTEGER NOT NULL,
    "verse_key" TEXT NOT NULL,
    "text_uthmani" TEXT NOT NULL,
    "juz_number" INTEGER NOT NULL,
    "hizb_number" INTEGER NOT NULL,

    CONSTRAINT "quran_verses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quran_words" (
    "id" INTEGER NOT NULL,
    "verse_id" INTEGER NOT NULL,
    "chapter_id" INTEGER NOT NULL,
    "verse_key" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "char_type" TEXT NOT NULL,
    "text_tajweed" TEXT NOT NULL,

    CONSTRAINT "quran_words_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quran_mushaf_pages" (
    "id" INTEGER NOT NULL,
    "page_number" INTEGER NOT NULL,
    "first_verse_id" INTEGER NOT NULL,
    "last_verse_id" INTEGER NOT NULL,
    "first_word_id" INTEGER NOT NULL,
    "last_word_id" INTEGER NOT NULL,

    CONSTRAINT "quran_mushaf_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quran_mushaf_words" (
    "id" INTEGER NOT NULL,
    "word_id" INTEGER NOT NULL,
    "verse_id" INTEGER NOT NULL,
    "page_number" INTEGER NOT NULL,
    "line_number" INTEGER NOT NULL,
    "position_in_line" INTEGER NOT NULL,
    "position_in_verse" INTEGER NOT NULL,
    "char_type" TEXT NOT NULL,
    "glyph" TEXT NOT NULL,

    CONSTRAINT "quran_mushaf_words_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quran_page_assets" (
    "page_number" INTEGER NOT NULL,
    "juz_first" INTEGER,
    "juz_last" INTEGER,
    "layout_sha256" TEXT,
    "font_object_key" TEXT,
    "font_sha256" TEXT,
    "font_byte_size" INTEGER,
    "font_etag" TEXT,
    "font_fetched_at" TIMESTAMPTZ(6),
    "font_checked_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quran_page_assets_pkey" PRIMARY KEY ("page_number")
);

-- CreateTable
CREATE TABLE "quran_juz_signoffs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "juz_number" INTEGER NOT NULL,
    "signed_by_id" UUID NOT NULL,
    "signed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "page_hashes" JSONB NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "quran_juz_signoffs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quran_recitation_files" (
    "id" INTEGER NOT NULL,
    "recitation_id" INTEGER NOT NULL,
    "chapter_id" INTEGER NOT NULL,
    "audio_url" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "mime_type" TEXT NOT NULL,

    CONSTRAINT "quran_recitation_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quran_recitation_timings" (
    "id" INTEGER NOT NULL,
    "recitation_id" INTEGER NOT NULL,
    "chapter_id" INTEGER NOT NULL,
    "verse_key" TEXT NOT NULL,
    "from_ms" INTEGER NOT NULL,
    "to_ms" INTEGER NOT NULL,
    "segments" JSONB NOT NULL,

    CONSTRAINT "quran_recitation_timings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quran_reciters" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "qf_recitation_id" INTEGER,
    "permission_note" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quran_reciters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quran_audio_pieces" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reciter_id" UUID NOT NULL,
    "chapter_id" INTEGER NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "start_verse" INTEGER NOT NULL,
    "start_word" INTEGER NOT NULL,
    "end_verse" INTEGER NOT NULL,
    "end_word" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "start_ms" INTEGER,
    "end_ms" INTEGER,
    "storage_object_key" TEXT,
    "mime_type" TEXT,
    "byte_size" INTEGER,
    "finalized_at" TIMESTAMPTZ(6),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quran_audio_pieces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quran_study_positions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "profile_id" UUID NOT NULL,
    "reciter_id" UUID NOT NULL,
    "chapter_id" INTEGER NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quran_study_positions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "quran_mushaf_pages_page_number_key" ON "quran_mushaf_pages"("page_number");

-- CreateIndex
CREATE UNIQUE INDEX "quran_sync_states_resource_key" ON "quran_sync_states"("resource");

-- CreateIndex
CREATE UNIQUE INDEX "quran_verses_verse_key_key" ON "quran_verses"("verse_key");

-- CreateIndex
CREATE UNIQUE INDEX "quran_verses_chapter_id_verse_number_key" ON "quran_verses"("chapter_id", "verse_number");

-- CreateIndex
CREATE INDEX "quran_words_verse_id_idx" ON "quran_words"("verse_id");

-- CreateIndex
CREATE UNIQUE INDEX "quran_words_verse_key_position_key" ON "quran_words"("verse_key", "position");

-- CreateIndex
CREATE INDEX "quran_mushaf_words_page_number_line_number_position_in_line_idx" ON "quran_mushaf_words"("page_number", "line_number", "position_in_line");

-- CreateIndex
CREATE INDEX "quran_mushaf_words_word_id_idx" ON "quran_mushaf_words"("word_id");

-- CreateIndex
CREATE UNIQUE INDEX "quran_page_assets_font_object_key_key" ON "quran_page_assets"("font_object_key");

-- CreateIndex
CREATE INDEX "quran_page_assets_juz_first_juz_last_idx" ON "quran_page_assets"("juz_first", "juz_last");

-- CreateIndex
CREATE INDEX "quran_juz_signoffs_juz_number_signed_at_idx" ON "quran_juz_signoffs"("juz_number", "signed_at");

-- CreateIndex
CREATE UNIQUE INDEX "quran_recitation_files_recitation_id_chapter_id_key" ON "quran_recitation_files"("recitation_id", "chapter_id");

-- CreateIndex
CREATE INDEX "quran_recitation_timings_recitation_id_chapter_id_idx" ON "quran_recitation_timings"("recitation_id", "chapter_id");

-- CreateIndex
CREATE UNIQUE INDEX "quran_recitation_timings_recitation_id_verse_key_key" ON "quran_recitation_timings"("recitation_id", "verse_key");

-- CreateIndex
CREATE UNIQUE INDEX "quran_reciters_qf_recitation_id_key" ON "quran_reciters"("qf_recitation_id");

-- CreateIndex
CREATE UNIQUE INDEX "quran_audio_pieces_storage_object_key_key" ON "quran_audio_pieces"("storage_object_key");

-- CreateIndex
CREATE UNIQUE INDEX "quran_audio_pieces_reciter_id_chapter_id_ordinal_key" ON "quran_audio_pieces"("reciter_id", "chapter_id", "ordinal");

-- CreateIndex
CREATE INDEX "quran_study_positions_profile_id_updated_at_idx" ON "quran_study_positions"("profile_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "quran_study_positions_profile_id_reciter_id_chapter_id_key" ON "quran_study_positions"("profile_id", "reciter_id", "chapter_id");

-- AddForeignKey
ALTER TABLE "quran_juz_signoffs" ADD CONSTRAINT "quran_juz_signoffs_signed_by_id_fkey" FOREIGN KEY ("signed_by_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quran_reciters" ADD CONSTRAINT "quran_reciters_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quran_audio_pieces" ADD CONSTRAINT "quran_audio_pieces_reciter_id_fkey" FOREIGN KEY ("reciter_id") REFERENCES "quran_reciters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quran_audio_pieces" ADD CONSTRAINT "quran_audio_pieces_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quran_study_positions" ADD CONSTRAINT "quran_study_positions_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quran_study_positions" ADD CONSTRAINT "quran_study_positions_reciter_id_fkey" FOREIGN KEY ("reciter_id") REFERENCES "quran_reciters"("id") ON DELETE CASCADE ON UPDATE CASCADE;



ALTER TABLE public.quran_chapters
  ADD CONSTRAINT quran_chapter_number CHECK (id BETWEEN 1 AND 114);
ALTER TABLE public.quran_mushaf_pages
  ADD CONSTRAINT quran_mushaf_page_number CHECK (page_number BETWEEN 1 AND 604);
ALTER TABLE public.quran_mushaf_words
  ADD CONSTRAINT quran_mushaf_word_page CHECK (page_number BETWEEN 1 AND 604),
  ADD CONSTRAINT quran_mushaf_word_line CHECK (line_number BETWEEN 1 AND 15);
ALTER TABLE public.quran_page_assets
  ADD CONSTRAINT quran_page_asset_number CHECK (page_number BETWEEN 1 AND 604),
  ADD CONSTRAINT quran_page_asset_juz CHECK (juz_first IS NULL OR (juz_first BETWEEN 1 AND 30 AND juz_last BETWEEN juz_first AND 30)),
  ADD CONSTRAINT quran_page_asset_font_size CHECK (font_byte_size IS NULL OR (font_byte_size > 0 AND font_byte_size <= 2097152));
ALTER TABLE public.quran_juz_signoffs
  ADD CONSTRAINT quran_juz_signoff_number CHECK (juz_number BETWEEN 1 AND 30),
  ADD CONSTRAINT quran_juz_signoff_note_length CHECK (note IS NULL OR char_length(note) <= 500);
-- At most one sign-off in force per juz.
CREATE UNIQUE INDEX quran_juz_signoffs_one_active ON public.quran_juz_signoffs (juz_number) WHERE revoked_at IS NULL;
ALTER TABLE public.quran_reciters
  ADD CONSTRAINT quran_reciter_name_length CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  ADD CONSTRAINT quran_reciter_note_length CHECK (char_length(btrim(permission_note)) BETWEEN 1 AND 1000),
  ADD CONSTRAINT quran_reciter_source CHECK (
    (source = 'UPLOAD' AND qf_recitation_id IS NULL) OR (source = 'QURAN_FOUNDATION' AND qf_recitation_id IS NOT NULL));
ALTER TABLE public.quran_audio_pieces
  ADD CONSTRAINT quran_piece_chapter CHECK (chapter_id BETWEEN 1 AND 114),
  ADD CONSTRAINT quran_piece_ordinal CHECK (ordinal >= 1),
  ADD CONSTRAINT quran_piece_words CHECK (start_verse >= 1 AND start_word >= 1 AND end_verse >= 1 AND end_word >= 1
    AND (end_verse > start_verse OR (end_verse = start_verse AND end_word >= start_word))),
  ADD CONSTRAINT quran_piece_text_length CHECK (char_length(btrim(text)) BETWEEN 1 AND 4000),
  ADD CONSTRAINT quran_piece_window CHECK ((start_ms IS NULL AND end_ms IS NULL) OR (start_ms >= 0 AND end_ms > start_ms)),
  ADD CONSTRAINT quran_piece_mime CHECK (mime_type IS NULL OR mime_type IN ('audio/mpeg', 'audio/mp4')),
  ADD CONSTRAINT quran_piece_byte_size CHECK (byte_size IS NULL OR (byte_size > 0 AND byte_size <= 2097152));
ALTER TABLE public.quran_study_positions
  ADD CONSTRAINT quran_position_chapter CHECK (chapter_id BETWEEN 1 AND 114),
  ADD CONSTRAINT quran_position_ordinal CHECK (ordinal >= 1);

-- Server-only (A128): no Data API access at all.
ALTER TABLE public.quran_sync_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_chapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_verses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_words ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_mushaf_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_mushaf_words ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_page_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_juz_signoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_recitation_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_recitation_timings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_reciters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_audio_pieces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quran_study_positions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quran_sync_states, public.quran_chapters, public.quran_verses, public.quran_words,
  public.quran_mushaf_pages, public.quran_mushaf_words, public.quran_page_assets, public.quran_juz_signoffs,
  public.quran_recitation_files, public.quran_recitation_timings, public.quran_reciters,
  public.quran_audio_pieces, public.quran_study_positions FROM anon, authenticated;
