import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { LiveRefresh } from "@/components/live-refresh";
import { format } from "@/i18n/dictionaries";
import { getDictionary, getLocale } from "@/i18n/server";
import { getCurrentActor } from "@/server/auth";
import { getDb } from "@/server/db";
import { getLiveHub } from "@/server/services/live-hub";
import { StartLessonButton } from "./start-lesson-forms";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getDictionary()).live.hub.title, robots: { index: false } };
}

export default async function LiveHubPage() {
  const dict = await getDictionary();
  return (
    <Suspense fallback={<p aria-busy="true">{dict.common.loading}</p>}>
      <LiveHubBody />
    </Suspense>
  );
}

/**
 * "Live" in the navigation (owner request 2026-11-29): a student finds every lesson going on now
 * here and enters with one tap; a teacher also gets their classes as buttons that open the
 * "start now / plan a lesson" window. Refreshes itself so a lesson appears when it starts.
 */
async function LiveHubBody() {
  const locale = await getLocale();
  const dict = await getDictionary();
  const h = dict.live.hub;
  const current = await getCurrentActor();
  if (current.state === "not-configured") return <p>{dict.common.notConfigured}</p>;
  if (current.state !== "signed-in") redirect(`/${locale}/sign-in?next=/${locale}/live`);

  const now = new Date();
  const { live, startable } = await getLiveHub(getDb(), current.actor, now);
  const several = new Set([...live.map((s) => s.tenantId), ...startable.map((c) => c.tenantId)]).size > 1;
  const todayIn = (tz: string | null) => new Intl.DateTimeFormat("en-CA", { timeZone: tz ?? "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

  return (
    <div className="live-hub">
      <LiveRefresh intervalMs={8000} />
      <h1 className="page-title">{h.title}</h1>

      <section aria-labelledby="live-now">
        <h2 id="live-now">{h.liveHeading}</h2>
        {live.length === 0 ? (
          <p className="empty-state">{h.none}</p>
        ) : (
          <ul className="live-hub-list list-reset">
            {live.map((s) => (
              <li key={s.sessionId} className="card live-hub-item">
                <div>
                  <h3 className="card-title">
                    <span className="badge badge-danger">● {dict.dashboard.liveNow}</span> {s.className}
                  </h3>
                  <p className="card-meta">
                    {s.title ? <span>{s.title}</span> : null}
                    {s.startedAt ? <span>{format(h.startedAt, { time: new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: s.timezone ?? "UTC" }).format(s.startedAt) })}</span> : null}
                    {several ? <span>{s.tenantName}</span> : null}
                    {s.recording ? <span>{h.recorded}</span> : null}
                  </p>
                </div>
                <a className="button button-primary" href={`/${locale}/live/${s.sessionId}`}>
                  {h.enter}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      {startable.length > 0 ? (
        <section aria-labelledby="start-lesson">
          <h2 id="start-lesson">{h.startHeading}</h2>
          <p className="muted">{h.startNote}</p>
          <div className="start-lesson-grid">
            {startable.map((c) => (
              <StartLessonButton
                key={c.classId}
                locale={locale}
                dict={dict}
                classId={c.classId}
                tenantId={c.tenantId}
                className={c.className}
                sublabel={several ? c.tenantName : c.subject}
                timezoneSet={c.timezone !== null}
                today={todayIn(c.timezone)}
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
