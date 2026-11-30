-- Lesson materials (A163). ADDITIVE, plus one loosened CHECK.
--
-- A teacher prepares a book (PDF) or notes (pictures) for a class before the lesson. The
-- teacher's browser turns every page into one picture and uploads it to the PRIVATE
-- lesson-materials bucket under a server-generated key; the server checks what was stored before
-- a page counts, and a material is usable once every page arrived (ready_at). In a lesson a
-- teaching role shows a page on the board: the PAGE row carries material_page_id, so the board,
-- the replay and "where we stopped" all come from the board rows. The composite foreign keys keep
-- a material, its pages and the boards that show them inside one class of one Markaz.
--
-- The pen colour check now also accepts #RRGGBBAA (the see-through highlighter).

-- AlterTable
ALTER TABLE "live_whiteboard_strokes" ADD COLUMN     "material_page_id" UUID;

-- CreateTable
CREATE TABLE "lesson_materials" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "class_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "source_kind" TEXT NOT NULL,
    "page_count" INTEGER NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ready_at" TIMESTAMPTZ(6),
    "archived_at" TIMESTAMPTZ(6),

    CONSTRAINT "lesson_materials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lesson_material_pages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "class_id" UUID NOT NULL,
    "material_id" UUID NOT NULL,
    "page_no" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "mime_type" TEXT NOT NULL,
    "storage_object_key" TEXT NOT NULL,
    "byte_size" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finalized_at" TIMESTAMPTZ(6),

    CONSTRAINT "lesson_material_pages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lesson_materials_class_id_idx" ON "lesson_materials"("class_id");

-- CreateIndex
CREATE UNIQUE INDEX "lesson_materials_id_class_id_tenant_id_key" ON "lesson_materials"("id", "class_id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "lesson_material_pages_storage_object_key_key" ON "lesson_material_pages"("storage_object_key");

-- CreateIndex
CREATE UNIQUE INDEX "lesson_material_pages_material_id_page_no_key" ON "lesson_material_pages"("material_id", "page_no");

-- CreateIndex
CREATE UNIQUE INDEX "lesson_material_pages_id_class_id_tenant_id_key" ON "lesson_material_pages"("id", "class_id", "tenant_id");

-- CreateIndex
CREATE INDEX "live_whiteboard_strokes_material_page_id_idx" ON "live_whiteboard_strokes"("material_page_id");

-- AddForeignKey
ALTER TABLE "live_whiteboard_strokes" ADD CONSTRAINT "live_whiteboard_strokes_material_page_id_class_id_tenant_i_fkey" FOREIGN KEY ("material_page_id", "class_id", "tenant_id") REFERENCES "lesson_material_pages"("id", "class_id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_materials" ADD CONSTRAINT "lesson_materials_class_id_tenant_id_fkey" FOREIGN KEY ("class_id", "tenant_id") REFERENCES "classes"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_materials" ADD CONSTRAINT "lesson_materials_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_material_pages" ADD CONSTRAINT "lesson_material_pages_material_id_class_id_tenant_id_fkey" FOREIGN KEY ("material_id", "class_id", "tenant_id") REFERENCES "lesson_materials"("id", "class_id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE public.lesson_materials
  ADD CONSTRAINT lesson_material_title_length CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  ADD CONSTRAINT lesson_material_source_kind CHECK (source_kind IN ('PDF', 'IMAGES')),
  ADD CONSTRAINT lesson_material_page_count_range CHECK (page_count BETWEEN 1 AND 300);

ALTER TABLE public.lesson_material_pages
  ADD CONSTRAINT lesson_material_page_no_range CHECK (page_no BETWEEN 1 AND 300),
  ADD CONSTRAINT lesson_material_page_size_px CHECK (width BETWEEN 1 AND 4096 AND height BETWEEN 1 AND 8192),
  ADD CONSTRAINT lesson_material_page_byte_size CHECK (byte_size IS NULL OR (byte_size > 0 AND byte_size <= 3145728)),
  ADD CONSTRAINT lesson_material_page_mime CHECK (mime_type IN ('image/webp', 'image/jpeg', 'image/png'));

-- Only a page move can point at a prepared page.
ALTER TABLE public.live_whiteboard_strokes
  ADD CONSTRAINT live_whiteboard_material_page_only_on_page CHECK (material_page_id IS NULL OR tool = 'PAGE'),
  DROP CONSTRAINT live_whiteboard_color_format,
  ADD CONSTRAINT live_whiteboard_color_format CHECK (color IS NULL OR color ~ '^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$');

-- Server-only (A128): no Data API access at all.
ALTER TABLE public.lesson_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_material_pages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lesson_materials FROM anon, authenticated;
REVOKE ALL ON public.lesson_material_pages FROM anon, authenticated;
