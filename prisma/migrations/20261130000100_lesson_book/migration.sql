-- A164: the book or notes a lesson is about (optional), chosen when the lesson is started or
-- planned. ADDITIVE: one nullable column, its index, and a composite foreign key that keeps the
-- book inside the lesson's class (and Markaz). live_sessions stays server-only (RLS unchanged).

-- AlterTable
ALTER TABLE "live_sessions" ADD COLUMN     "material_id" UUID;

-- CreateIndex
CREATE INDEX "live_sessions_material_id_idx" ON "live_sessions"("material_id");

-- AddForeignKey
ALTER TABLE "live_sessions" ADD CONSTRAINT "live_sessions_material_id_class_id_tenant_id_fkey" FOREIGN KEY ("material_id", "class_id", "tenant_id") REFERENCES "lesson_materials"("id", "class_id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

