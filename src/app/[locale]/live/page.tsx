import { ClassBooks } from "./class-books";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { LiveRefresh } from "@/components/live-refresh";
import { format } from "@/i18n/dictionaries";
import { getDictionary, getLocale } from "@/i18n/server";
import { getCurrentActor } from "@/server/auth";
import { getDb } from "@/server/db";
import { getLiveHub } from "@/server/services/live-hub";
import { listClassBooks } from "@/server/services/lesson-materials";
import type { Dictionary } from "@/i18n/dictionaries";
import type { Locale } from "@/i18n/config";
import { QuranIndexTabs } from "@/components/quran-index-tabs";
import { courseTitle, subjectLabel } from "@/lib/subjects";
import { myHalaqas } from "@/server/services/quran-halaqa";
import { StartLessonButton } from "./start-lesson-forms";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getDictionary()).live.hub.title, robots: { index: false } };
}

export default async function LiveHubPage({ searchParams }: PageProps<"/[locale]/live">) {
  const dict = await getDictionary();
  return (
    <Suspense fallback={<p aria-busy="true">{dict.common.loading}</p>}>
      <LiveHubBody searchParams={searchParams} />
    </Suspense>
  );
}

/**
 * "Live" in the navigation (owner request 2026-11-29): a student finds every lesson going on now
 * here and enters with one tap; a teacher also gets their classes as buttons that open the
 * "start now / plan a lesson" window. Refreshes itself so a lesson appears when it starts.
 */
async function LiveHubBody({ searchParams }: { searchParams: PageProps<"/[locale]/live">["searchParams"] }) {
  const locale = await getLocale();
  const dict = await getDictionary();
  const h = dict.live.hub;
  const current = await getCurrentActor();
  if (current.state === "not-configured") return <p>{dict.common.notConfigured}</p>;
  if (current.state !== "signed-in") redirect(`/${locale}/sign-in?next=/${locale}/live`);

  const now = new Date();
  const db = getDb();
  const { live, startable } = await getLiveHub(db, current.actor, now);
  const halaqas = await myHalaqas(db, current.actor, now);
  // A164: "?class=" opens that class's books (only a class this person may start a lesson in).
  const wanted = (await searchParams).class;
  const chosen = typeof wanted === "string" ? (startable.find((c) => c.classId === wanted) ?? null) : null;
  const several = new Set([...live.map((s) => s.tenantId), ...startable.map((c) => c.tenantId)]).size > 1;
  const todayIn = (tz: string | null) => new Intl.DateTimeFormat("en-CA", { timeZone: tz ?? "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

  const subjects = dict.live.subjects;
  // The Qur'an halaqas have their own tab; a Markaz Administrator who does not teach still finds
  // a teacher's halaqa on its course page.
  const courseList = startable.filter((c) => c.kind !== "QURAN");
  const courses =
    courseList.length > 0 ? (
      <section aria-labelledby="start-lesson">
        <h2 id="start-lesson">{h.startHeading}</h2>
        <p className="muted">{h.startNote}</p>
        <div className="start-lesson-grid">
          {courseList.map((c) => (
            <a key={c.classId} className="start-lesson-button" href={`/${locale}/live?class=${c.classId}`}>
              <span className="start-lesson-name">{c.className}</span>
              {subjectLabel(c.subject, subjects) || several ? (
                <span className="start-lesson-sub">{[subjectLabel(c.subject, subjects), several ? c.tenantName : null].filter(Boolean).join(" · ")}</span>
              ) : null}
            </a>
          ))}
        </div>
      </section>
    ) : null;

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
                    <span className="badge badge-danger">● {dict.dashboard.liveNow}</span> {courseTitle({ name: s.className, subject: s.subject }, dict.live.subjects)}
                  </h3>
                  {s.book ? (
                    <p className="live-hub-book">
                      {s.book.pageNo ? format(h.bookNow, { title: s.book.title, page: String(s.book.pageNo) }) : format(h.bookNowNoPage, { title: s.book.title })}
                    </p>
                  ) : null}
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

      {chosen ? (
        <ClassBooks locale={locale} dict={dict} cls={chosen} today={todayIn(chosen.timezone)} books={await listClassBooks(db, current.actor, chosen.classId)} />
      ) : halaqas.length > 0 ? (
        // A172: every teacher has a Qur'an halaqa tab beside their courses.
        <QuranIndexTabs
          label={h.startHeading}
          panels={[
            { id: "quran", label: h.tabQuran, content: <HalaqaPanel locale={locale} dict={dict} halaqas={halaqas} several={several} todayIn={todayIn} /> },
            { id: "courses", label: h.tabCourses, content: courses },
          ]}
        />
      ) : (
        courses
      )}
    </div>
  );
}

/** A172: the teacher's own Qur'an halaqa, one per Markaz where they teach. */
function HalaqaPanel({
  locale,
  dict,
  halaqas,
  several,
  todayIn,
}: {
  locale: Locale;
  dict: Dictionary;
  halaqas: Awaited<ReturnType<typeof myHalaqas>>;
  several: boolean;
  todayIn: (tz: string | null) => string;
}) {
  const h = dict.live.hub;
  return (
    <section aria-labelledby="quran-halaqa">
      <h2 id="quran-halaqa">{h.quranHeading}</h2>
      <p className="muted">{h.quranNote}</p>
      <ul className="live-hub-list list-reset">
        {halaqas.map((q) => (
          <li key={q.classId} className="card live-hub-item">
            <div>
              <h3 className="card-title">📖 {h.tabQuran}{several ? ` · ${q.tenantName}` : ""}</h3>
              <p className="card-meta">{q.students > 0 ? format(h.quranStudents, { count: String(q.students) }) : h.quranNoStudents}</p>
            </div>
            {q.liveSessionId ? (
              <a className="button button-primary" href={`/${locale}/live/${q.liveSessionId}`}>
                {h.quranLive}
              </a>
            ) : (
              <StartLessonButton
                locale={locale}
                dict={dict}
                classId={q.classId}
                className={h.tabQuran}
                label={h.quranStart}
                title={h.quranHeading}
                note={dict.live.halaqa.startNote}
                timezoneSet={q.timezone !== null}
                today={todayIn(q.timezone)}
                buttonClass="button button-primary"
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
