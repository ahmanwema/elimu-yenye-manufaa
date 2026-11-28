-- Recording audio chunks (media plan M6, A160). ADDITIVE.
--
-- A live session's audio is recorded in the recording teacher's browser and uploaded in pieces
-- of about a minute, each its own playable file, so a closed browser loses at most the last
-- piece. Server-only like every other media table: rows are written after authorization, objects
-- live in the PRIVATE recordings bucket under server-generated keys, and a piece counts only once
-- the server has checked what was stored (finalized_at).

-- CreateTable
CREATE TABLE "recording_audio_chunks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "recording_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "start_offset_ms" INTEGER NOT NULL,
    "duration_ms" INTEGER,
    "mime_type" TEXT NOT NULL,
    "storage_object_key" TEXT NOT NULL,
    "byte_size" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finalized_at" TIMESTAMPTZ(6),

    CONSTRAINT "recording_audio_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "recording_audio_chunks_storage_object_key_key" ON "recording_audio_chunks"("storage_object_key");

-- CreateIndex
CREATE UNIQUE INDEX "recording_audio_chunks_recording_id_seq_key" ON "recording_audio_chunks"("recording_id", "seq");

-- AddForeignKey
ALTER TABLE "recording_audio_chunks" ADD CONSTRAINT "recording_audio_chunks_recording_id_tenant_id_fkey" FOREIGN KEY ("recording_id", "tenant_id") REFERENCES "recordings"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE public.recording_audio_chunks
  ADD CONSTRAINT recording_audio_chunk_seq_positive CHECK (seq >= 1),
  ADD CONSTRAINT recording_audio_chunk_offset_range CHECK (start_offset_ms >= 0),
  ADD CONSTRAINT recording_audio_chunk_duration_range CHECK (duration_ms IS NULL OR (duration_ms > 0 AND duration_ms <= 600000)),
  ADD CONSTRAINT recording_audio_chunk_size_range CHECK (byte_size IS NULL OR (byte_size > 0 AND byte_size <= 10485760)),
  ADD CONSTRAINT recording_audio_chunk_mime CHECK (mime_type IN ('audio/webm', 'audio/mp4', 'audio/ogg'));

ALTER TABLE public.recording_audio_chunks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.recording_audio_chunks FROM anon, authenticated;
