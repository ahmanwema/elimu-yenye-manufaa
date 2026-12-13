import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { format } from "@/i18n/dictionaries";
import { getDictionary, getLocale } from "@/i18n/server";
import { QuranIndexTabs } from "@/components/quran-index-tabs";
import { canReadQuran } from "@/server/authz/quran";
import { getCurrentActor } from "@/server/auth";
import { getDb } from "@/server/db";
import { quranIndex } from "@/server/services/quran";
import { myRecentStudy } from "@/server/services/quran-recitation";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getDictionary()).quran.title, robots: { index: false } };
}

export default async function QuranIndexPage() {
  const dict = await getDictionary();
  return (
    <Suspense fallback={<p aria-busy="true">{dict.common.loading}</p>}>
      <QuranIndexBody />
    </Suspense>
  );
}

/**
 * "Qur'an" in the navigation (stage Q1, A165): the surahs, the juz and the 604 pages of the Madina
 * tajwid Mus-haf, in three tabs, and where this person stopped in self-study. A part not yet checked against the
 * printed Mus-haf (A169 B) is listed but cannot be opened.
 */
async function QuranIndexBody() {
  const locale = await getLocale();
  const dict = await getDictionary();
  const q = dict.quran;
  const current = await getCurrentActor();
  if (current.state === "not-configured") return <p>{dict.common.notConfigured}</p>;
  if (current.state !== "signed-in") redirect(`/${locale}/sign-in?next=/${locale}/quran`);
  if (!canReadQuran(current.actor)) return <p role="alert">{dict.results.forbidden}</p>;
  const db = getDb();
  const [{ surahs, juz, pages }, recent] = await Promise.all([quranIndex(db, current.actor), myRecentStudy(db, current.actor)]);
  const pageHref = (page: number, extra = "") => `/${locale}/quran/page/${page}${extra}`;

  return (
    <div className="quran-index">
      <h1 className="page-title">{q.title}</h1>
      <p className="muted">{q.intro}</p>

      {surahs.length === 0 ? (
        <p className="empty-state">{q.unavailable}</p>
      ) : (
        <>
          {recent.length > 0 ? (
            <section aria-labelledby="quran-continue">
              <h2 id="quran-continue">{q.continueHeading}</h2>
              <ul className="list-reset quran-continue">
                {recent.map((r) => {
                  const s = surahs.find((x) => x.id === r.chapter);
                  return s?.firstPage ? (
                    <li key={`${r.reciterId}-${r.chapter}`}>
                      <a className="card card-interactive" href={pageHref(s.firstPage, `?surah=${r.chapter}&reciter=${r.reciterId}`)}>
                        {format(q.continueItem, { surah: `${r.nameSimple} — ${r.nameArabic}`, reciter: r.reciterName, n: r.ordinal })}
                      </a>
                    </li>
                  ) : null;
                })}
              </ul>
            </section>
          ) : null}

          <QuranIndexTabs
            label={q.tabsLabel}
            panels={[
              {
                id: "surahs",
                label: q.tabSurahs,
                content: (
                  <ul className="list-reset quran-surah-grid">
                    {surahs.map((s) => (
                      <li key={s.id}>
                        {s.open && s.firstPage ? (
                          <a className="quran-surah card card-interactive" href={pageHref(s.firstPage, `?surah=${s.id}`)}>
                            <span className="quran-surah-no">{s.id}</span>
                            <span className="quran-surah-names">
                              <span>{s.nameSimple}</span>
                              <span className="muted">{format(q.surahVerses, { count: s.versesCount })}</span>
                            </span>
                            <span className="quran-surah-ar" lang="ar" dir="rtl">
                              {s.nameArabic}
                            </span>
                          </a>
                        ) : (
                          <div className="quran-surah card is-closed" title={q.notChecked_hint}>
                            <span className="quran-surah-no">{s.id}</span>
                            <span className="quran-surah-names">
                              <span>{s.nameSimple}</span>
                              <span className="badge badge-muted">{q.notChecked}</span>
                            </span>
                            <span className="quran-surah-ar" lang="ar" dir="rtl">
                              {s.nameArabic}
                            </span>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                ),
              },
              {
                id: "juz",
                label: q.tabJuz,
                content: (
                  <ul className="list-reset quran-juz-grid">
                    {juz.map((j) => (
                      <li key={j.juz}>
                        {j.open && j.firstPage ? (
                          <a className="quran-juz card card-interactive" href={pageHref(j.firstPage)}>
                            {format(q.juzLabel, { n: j.juz })}
                          </a>
                        ) : (
                          <span className="quran-juz card is-closed" title={q.notChecked_hint}>
                            {format(q.juzLabel, { n: j.juz })}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                ),
              },
              {
                id: "pages",
                label: q.tabPages,
                content: (
                  <div className="quran-page-groups">
                    {juz.map((j) => {
                      const inJuz = pages.filter((p) => p.juz === j.juz);
                      if (inJuz.length === 0) return null;
                      return (
                        <section key={j.juz} aria-labelledby={`quran-pages-juz-${j.juz}`}>
                          <h3 id={`quran-pages-juz-${j.juz}`}>{format(q.juzLabel, { n: j.juz })}</h3>
                          <ul className="list-reset quran-page-grid">
                            {inJuz.map((p) => (
                              <li key={p.page}>
                                {p.open ? (
                                  <a className="quran-page-no" href={pageHref(p.page)} aria-label={format(q.pageLabel, { page: p.page })}>
                                    {p.page}
                                  </a>
                                ) : (
                                  <span className="quran-page-no is-closed" title={q.notChecked_hint} aria-label={`${format(q.pageLabel, { page: p.page })} — ${q.notChecked}`}>
                                    {p.page}
                                  </span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </section>
                      );
                    })}
                  </div>
                ),
              },
            ]}
          />
        </>
      )}
      <p className="quran-credit muted">
        {q.credit}{" "}
        <a href="https://quran.foundation/" rel="noopener noreferrer" target="_blank">
          Quran Foundation
        </a>
        .
      </p>
    </div>
  );
}
