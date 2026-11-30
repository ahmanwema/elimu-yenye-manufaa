import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ReplayPlayer } from "@/components/replay-player";
import { getDictionary, getLocale } from "@/i18n/server";
import { getCurrentActor } from "@/server/auth";
import { AuthorizationError } from "@/server/authz/policy";
import { getDb } from "@/server/db";
import { DomainError } from "@/server/services/errors";
import { getSessionReplay } from "@/server/services/session-replay";
import { createSupabaseObjectStorage } from "@/server/storage/supabase-storage";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getDictionary()).live.replay.heading, robots: { index: false } };
}

export default async function ReplayPage({ params }: PageProps<"/[locale]/live/[sessionId]/replay">) {
  const dict = await getDictionary();
  return (
    <Suspense fallback={<p aria-busy="true">{dict.common.loading}</p>}>
      <ReplayBody params={params} />
    </Suspense>
  );
}

// Lesson replay (media plan M6b, A160). The service authorizes (class readers only) and signs
// short-lived links to the audio pieces; nothing here is reachable without that check.
async function ReplayBody({ params }: { params: PageProps<"/[locale]/live/[sessionId]/replay">["params"] }) {
  const locale = await getLocale();
  const dict = await getDictionary();
  const r = dict.live.replay;
  const { sessionId } = await params;
  const current = await getCurrentActor();
  if (current.state === "not-configured") return <p>{dict.common.notConfigured}</p>;
  if (current.state !== "signed-in") redirect(`/${locale}/sign-in?next=/${locale}/live/${sessionId}/replay`);

  let replay;
  try {
    replay = await getSessionReplay(getDb(), createSupabaseObjectStorage(), current.actor, sessionId);
  } catch (error) {
    if (error instanceof DomainError) return <p role="alert">{error.code === "invalid_state" ? r.notYet : dict.results[error.code]}</p>;
    if (error instanceof AuthorizationError) return <p role="alert">{dict.markaz.notAllowed}</p>;
    throw error;
  }
  const { session } = replay;
  const date = session.startedAt
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(session.startedAt)
    : "";

  return (
    <div className="classroom">
      <div className="classroom-head">
        <a href={`/${locale}/markaz/${session.tenantId}/classes/${session.classId}`}>{dict.live.backToClass}</a>
        <h1 className="page-title">
          {r.heading}: {session.className}
        </h1>
        <p className="muted">
          {session.title ? `${session.title} · ` : ""}
          {date}
        </p>
      </div>
      <section className="card board" aria-label={r.heading}>
        <ReplayPlayer sessionId={replay.session.id} materialPages={replay.materialPages} pieces={replay.pieces} strokes={replay.strokes} durationMs={replay.durationMs} hasAudio={replay.hasAudio} labels={r} />
      </section>
    </div>
  );
}
