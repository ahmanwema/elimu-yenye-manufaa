import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { QuranReader } from "@/components/quran-reader";
import { format } from "@/i18n/dictionaries";
import { getDictionary, getLocale } from "@/i18n/server";
import { isMushafPage } from "@/lib/quran-layout";
import { canManageQuran, canReadQuran } from "@/server/authz/quran";
import { getCurrentActor } from "@/server/auth";
import { getDb } from "@/server/db";
import { getQuranPage } from "@/server/services/quran";
import { listStudyReciters } from "@/server/services/quran-recitation";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getDictionary()).quran.title, robots: { index: false } };
}

export default async function QuranPage({ params, searchParams }: PageProps<"/[locale]/quran/page/[n]">) {
  const dict = await getDictionary();
  return (
    <Suspense fallback={<p aria-busy="true">{dict.common.loading}</p>}>
      <QuranPageBody params={params} searchParams={searchParams} />
    </Suspense>
  );
}

/** One Mus-haf page and self-study (stage Q1). The page itself is behind the juz sign-off gate. */
async function QuranPageBody({ params, searchParams }: PageProps<"/[locale]/quran/page/[n]">) {
  const locale = await getLocale();
  const dict = await getDictionary();
  const { n } = await params;
  const sp = await searchParams;
  const current = await getCurrentActor();
  if (current.state === "not-configured") return <p>{dict.common.notConfigured}</p>;
  if (current.state !== "signed-in") redirect(`/${locale}/sign-in?next=/${locale}/quran/page/${encodeURIComponent(n)}`);
  if (!canReadQuran(current.actor)) return <p role="alert">{dict.results.forbidden}</p>;
  const page = Number(n);
  if (!isMushafPage(page)) redirect(`/${locale}/quran`);
  const db = getDb();
  const [initial, reciters, surahs] = await Promise.all([
    getQuranPage(db, current.actor, page),
    listStudyReciters(db, current.actor),
    db.quranChapter.findMany({ orderBy: { id: "asc" }, select: { id: true, nameSimple: true, nameArabic: true } }),
  ]);
  const surah = typeof sp.surah === "string" && /^\d{1,3}$/.test(sp.surah) ? Number(sp.surah) : null;
  const reciter = typeof sp.reciter === "string" ? sp.reciter : null;

  return (
    <div className="quran-page">
      <p>
        <a href={`/${locale}/quran`}>← {dict.quran.title}</a>
      </p>
      <h1 className="visually-hidden">{format(dict.quran.pageLabel, { page })}</h1>
      <QuranReader
        locale={locale}
        strings={dict.quran}
        initial={initial}
        surahs={surahs}
        reciters={reciters.map((r) => ({ id: r.id, name: r.name }))}
        initialSurah={surah && surah >= 1 && surah <= 114 ? surah : null}
        initialReciter={reciter}
        admin={canManageQuran(current.actor)}
      />
      <p className="quran-credit muted">
        {dict.quran.credit}{" "}
        <a href="https://quran.foundation/" rel="noopener noreferrer" target="_blank">
          Quran Foundation
        </a>
        .
      </p>
    </div>
  );
}
