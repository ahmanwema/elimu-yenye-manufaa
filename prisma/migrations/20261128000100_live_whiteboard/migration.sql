-- Live whiteboard (media plan M3; A118, A154). ADDITIVE.
--
-- 1. live_whiteboard_strokes: the stored board, server-only like every other Live Class table.
-- 2. app.live_whiteboard_access(topic, write): who may RECEIVE and SEND on the private Realtime
--    channel "wb:<session id>". Receive: an admitted, not-removed participant with an open
--    connection, in a LIVE session, with an ACTIVE membership of that Markaz. Send: additionally a
--    teaching role (Primary, Co-Teacher, Substitute) or a student given whiteboard permission. A
--    Markaz Admin may watch but not write (A115).
-- 3. Realtime Authorization policies on realtime.messages that call it (Supabase only).
--
-- Realtime checks these policies when a client joins the channel, not on every message, so the
-- application also refuses to STORE a stroke from a device without whiteboard capability, and
-- clients ignore live strokes from authors who may no longer write. The stored board is the truth.

-- CreateEnum
CREATE TYPE "WhiteboardTool" AS ENUM ('PEN', 'ERASER', 'CLEAR');

-- CreateTable
CREATE TABLE "live_whiteboard_strokes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "class_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "page" INTEGER NOT NULL,
    "stroke_id" UUID NOT NULL,
    "author_profile_id" UUID NOT NULL,
    "tool" "WhiteboardTool" NOT NULL,
    "color" TEXT,
    "width" DOUBLE PRECISION,
    "points" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_whiteboard_strokes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "live_whiteboard_strokes_session_id_seq_key" ON "live_whiteboard_strokes"("session_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "live_whiteboard_strokes_session_id_stroke_id_key" ON "live_whiteboard_strokes"("session_id", "stroke_id");

-- AddForeignKey
ALTER TABLE "live_whiteboard_strokes" ADD CONSTRAINT "live_whiteboard_strokes_session_id_class_id_tenant_id_fkey" FOREIGN KEY ("session_id", "class_id", "tenant_id") REFERENCES "live_sessions"("id", "class_id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_whiteboard_strokes" ADD CONSTRAINT "live_whiteboard_strokes_author_profile_id_fkey" FOREIGN KEY ("author_profile_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Shape guards (the service validates too).
ALTER TABLE public.live_whiteboard_strokes
  ADD CONSTRAINT live_whiteboard_seq_positive CHECK (seq >= 1),
  ADD CONSTRAINT live_whiteboard_page_positive CHECK (page >= 1),
  ADD CONSTRAINT live_whiteboard_points_array CHECK (jsonb_typeof(points) = 'array'),
  ADD CONSTRAINT live_whiteboard_width_range CHECK (width IS NULL OR (width > 0 AND width <= 0.2)),
  ADD CONSTRAINT live_whiteboard_color_format CHECK (color IS NULL OR color ~ '^#[0-9a-fA-F]{6}$');

-- Server-only (A128): no Data API access at all.
ALTER TABLE public.live_whiteboard_strokes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_whiteboard_strokes FROM anon, authenticated;

-- 2. Who may receive / send on "wb:<session id>".
CREATE OR REPLACE FUNCTION app.live_whiteboard_access(topic text, want_write boolean)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  uid uuid := auth.uid();
  sid uuid;
BEGIN
  IF uid IS NULL OR topic IS NULL OR topic !~ '^wb:[0-9a-fA-F-]{36}$' THEN
    RETURN false;
  END IF;
  sid := substring(topic FROM 4)::uuid;
  RETURN EXISTS (
    SELECT 1
      FROM public.live_sessions s
      JOIN public.live_session_participants p ON p.session_id = s.id AND p.profile_id = uid
     WHERE s.id = sid
       AND s.status = 'LIVE'
       AND p.removed_at IS NULL
       AND (p.role <> 'STUDENT' OR p.admission = 'ADMITTED')
       AND EXISTS (SELECT 1 FROM public.memberships m
                    WHERE m.tenant_id = s.tenant_id AND m.profile_id = uid AND m.status = 'ACTIVE')
       AND EXISTS (SELECT 1 FROM public.live_session_connections c
                    WHERE c.participant_id = p.id AND c.disconnected_at IS NULL)
       AND (NOT want_write
            OR p.role IN ('PRIMARY_TEACHER', 'CO_TEACHER', 'SUBSTITUTE_TEACHER')
            OR (p.role = 'STUDENT' AND p.whiteboard_granted_at IS NOT NULL))
  );
END;
$$;
REVOKE ALL ON FUNCTION app.live_whiteboard_access(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app.live_whiteboard_access(text, boolean) TO authenticated;

-- 3. Realtime Authorization (private channels). Only where Supabase Realtime exists; the local
--    test database has no realtime schema and tests the function above directly.
DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NOT NULL THEN
    EXECUTE $p$
      CREATE POLICY live_whiteboard_receive ON realtime.messages
        FOR SELECT TO authenticated
        USING (realtime.messages.extension = 'broadcast'
               AND app.live_whiteboard_access((SELECT realtime.topic()), false))
    $p$;
    EXECUTE $p$
      CREATE POLICY live_whiteboard_send ON realtime.messages
        FOR INSERT TO authenticated
        WITH CHECK (realtime.messages.extension = 'broadcast'
                    AND app.live_whiteboard_access((SELECT realtime.topic()), true))
    $p$;
  END IF;
END
$$;
