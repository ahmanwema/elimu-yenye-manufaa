-- Live Qur'an halaqa in a Markaz class (A171). ADDITIVE.
--
-- 1. classes.kind: GENERAL (every class so far) or QURAN. A QURAN class's lessons open as a
--    halaqa: each student opens their own Mus-haf page, the teacher sees one card per student and
--    attends to one at a time (the existing one-student mic grant), and marks mistakes.
-- 2. live_session_participants.quran_page: the page a student has open in that lesson.
-- 3. quran_marks: one row = one mistake on a student's page. Private to that student, the class's
--    teachers, the Markaz Admin and the student's guardian (enforced by the services). Server-only.
-- 4. A QURAN lesson is never recorded (A165's exception to A160): triggers refuse a
--    recording-enabled QURAN session and a recording of one.
-- 5. app.live_quran_access(topic, write): the private Realtime channel "qm:<session>:<student>"
--    that tells one student "your marks or your page changed". Receive: that student (admitted)
--    and the lesson's teaching roles. Send: the teaching roles. The message only says "look
--    again"; the services stay the authority.

-- CreateEnum
CREATE TYPE "ClassKind" AS ENUM ('GENERAL', 'QURAN');

-- CreateEnum
CREATE TYPE "QuranMarkShape" AS ENUM ('LINE', 'CIRCLE');

-- AlterTable
ALTER TABLE "classes" ADD COLUMN     "kind" "ClassKind" NOT NULL DEFAULT 'GENERAL';

-- AlterTable
ALTER TABLE "live_session_participants" ADD COLUMN     "quran_page" INTEGER,
ADD COLUMN     "quran_page_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "quran_marks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "class_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "student_profile_id" UUID NOT NULL,
    "page" INTEGER NOT NULL,
    "shape" "QuranMarkShape" NOT NULL,
    "points" JSONB NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" UUID,

    CONSTRAINT "quran_marks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "quran_marks_session_id_student_profile_id_page_idx" ON "quran_marks"("session_id", "student_profile_id", "page");

-- CreateIndex
CREATE INDEX "quran_marks_student_profile_id_page_idx" ON "quran_marks"("student_profile_id", "page");

-- AddForeignKey
ALTER TABLE "quran_marks" ADD CONSTRAINT "quran_marks_session_id_class_id_tenant_id_fkey" FOREIGN KEY ("session_id", "class_id", "tenant_id") REFERENCES "live_sessions"("id", "class_id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quran_marks" ADD CONSTRAINT "quran_marks_student_profile_id_fkey" FOREIGN KEY ("student_profile_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quran_marks" ADD CONSTRAINT "quran_marks_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quran_marks" ADD CONSTRAINT "quran_marks_deleted_by_id_fkey" FOREIGN KEY ("deleted_by_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Shape guards (the services validate too).
ALTER TABLE public.live_session_participants
  ADD CONSTRAINT live_session_participants_quran_page_range CHECK (quran_page IS NULL OR (quran_page BETWEEN 1 AND 604));
ALTER TABLE public.quran_marks
  ADD CONSTRAINT quran_marks_page_range CHECK (page BETWEEN 1 AND 604),
  ADD CONSTRAINT quran_marks_points_pair CHECK (jsonb_typeof(points) = 'array' AND jsonb_array_length(points) = 2),
  ADD CONSTRAINT quran_marks_deleted_pair CHECK ((deleted_at IS NULL) = (deleted_by_id IS NULL));

-- Server-only (A128): no Data API access at all.
ALTER TABLE public.quran_marks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quran_marks FROM anon, authenticated;

-- 3. A mark belongs to a QURAN lesson and to a student taking part in it.
CREATE OR REPLACE FUNCTION app.quran_mark_guard()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.classes c WHERE c.id = NEW.class_id AND c.kind = 'QURAN') THEN
    RAISE EXCEPTION 'quran_marks: the lesson is not a Qur''an lesson' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.live_session_participants p
                  WHERE p.session_id = NEW.session_id AND p.profile_id = NEW.student_profile_id AND p.role = 'STUDENT') THEN
    RAISE EXCEPTION 'quran_marks: the student is not in this lesson' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER quran_marks_guard BEFORE INSERT OR UPDATE OF session_id, class_id, student_profile_id ON public.quran_marks
  FOR EACH ROW EXECUTE FUNCTION app.quran_mark_guard();
REVOKE ALL ON FUNCTION app.quran_mark_guard() FROM PUBLIC, anon, authenticated;

-- 4. A QURAN lesson is never recorded.
CREATE OR REPLACE FUNCTION app.quran_session_not_recorded()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.recording_enabled AND EXISTS (SELECT 1 FROM public.classes c WHERE c.id = NEW.class_id AND c.kind = 'QURAN') THEN
    RAISE EXCEPTION 'live_sessions: a Qur''an lesson is never recorded' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER live_sessions_quran_not_recorded BEFORE INSERT OR UPDATE OF recording_enabled, class_id ON public.live_sessions
  FOR EACH ROW EXECUTE FUNCTION app.quran_session_not_recorded();
REVOKE ALL ON FUNCTION app.quran_session_not_recorded() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION app.quran_recording_refused()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.live_session_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.live_sessions s JOIN public.classes c ON c.id = s.class_id
        WHERE s.id = NEW.live_session_id AND c.kind = 'QURAN') THEN
    RAISE EXCEPTION 'recordings: a Qur''an lesson is never recorded' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER recordings_quran_refused BEFORE INSERT OR UPDATE OF live_session_id ON public.recordings
  FOR EACH ROW EXECUTE FUNCTION app.quran_recording_refused();
REVOKE ALL ON FUNCTION app.quran_recording_refused() FROM PUBLIC, anon, authenticated;

-- 5. Who may receive / send on "qm:<session id>:<student profile id>".
CREATE OR REPLACE FUNCTION app.live_quran_access(topic text, want_write boolean)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  uid uuid := auth.uid();
  sid uuid;
  student uuid;
BEGIN
  IF uid IS NULL OR topic IS NULL OR topic !~ '^qm:[0-9a-fA-F-]{36}:[0-9a-fA-F-]{36}$' THEN
    RETURN false;
  END IF;
  sid := substring(topic FROM 4 FOR 36)::uuid;
  student := substring(topic FROM 41 FOR 36)::uuid;
  RETURN EXISTS (
    SELECT 1
      FROM public.live_sessions s
      JOIN public.classes c ON c.id = s.class_id AND c.kind = 'QURAN'
      JOIN public.live_session_participants p ON p.session_id = s.id AND p.profile_id = uid
     WHERE s.id = sid
       AND s.status = 'LIVE'
       AND p.removed_at IS NULL
       AND EXISTS (SELECT 1 FROM public.memberships m
                    WHERE m.tenant_id = s.tenant_id AND m.profile_id = uid AND m.status = 'ACTIVE')
       AND EXISTS (SELECT 1 FROM public.live_session_connections cn
                    WHERE cn.participant_id = p.id AND cn.disconnected_at IS NULL)
       AND (p.role IN ('PRIMARY_TEACHER', 'CO_TEACHER', 'SUBSTITUTE_TEACHER')
            OR (NOT want_write AND p.role = 'STUDENT' AND p.admission = 'ADMITTED' AND uid = student))
  );
END;
$$;
REVOKE ALL ON FUNCTION app.live_quran_access(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app.live_quran_access(text, boolean) TO authenticated;

DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NOT NULL THEN
    EXECUTE $p$
      CREATE POLICY live_quran_receive ON realtime.messages
        FOR SELECT TO authenticated
        USING (realtime.messages.extension = 'broadcast'
               AND app.live_quran_access((SELECT realtime.topic()), false))
    $p$;
    EXECUTE $p$
      CREATE POLICY live_quran_send ON realtime.messages
        FOR INSERT TO authenticated
        WITH CHECK (realtime.messages.extension = 'broadcast'
                    AND app.live_quran_access((SELECT realtime.topic()), true))
    $p$;
  END IF;
END
$$;
