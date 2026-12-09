import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { QuranPieceEditor } from "@/components/quran-piece-editor";
import { format } from "@/i18n/dictionaries";
import { getDictionary, getLocale } from "@/i18n/server";
import { canManageQuran } from "@/server/authz/quran";
import { getCurrentActor } from "@/server/auth";
import { getDb } from "@/server/db";
import { getQuranPage } from "@/server/services/quran";
import { pieceEditor } from "@/server/services/quran-recitation";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getDictionary()).quranAdmin.title, robots: { index: false } };
}

export default async function PieceEditorPage({ params, searchParams }: PageProps<"/[locale]/platform/quran/reciters/[reciterId]">) {
  const dict = await getDictionary();
  return (
    <Suspense fallback={<p aria-busy="true">{dict.common.loading}</p>}>
      <PieceEditorBody params={params} searchParams={searchParams} />
    </Suspense>
  );
}

/** Super Admin: the pieces of one surah for one reciter (stage Q1). */
async function PieceEditorBody({ params, searchParams }: PageProps<"/[locale]/platform/quran/reciters/[reciterId]">) {
  const locale = await getLocale();
  const dict = await getDictionary();
  const p = dict.quranAdmin.pieces;
  const { reciterId } = await params;
  const sp = await searchParams;
  const current = await getCurrentActor();
  if (current.state === "not-configured") return <p>{dict.common.notConfigured}</p>;
  if (current.state !== "signed-in") redirect(`/${locale}/sign-in?next=/${locale}/platform/quran`);
  if (!canManageQuran(current.actor)) return <p role="alert">{dict.platform.notAllowed}</p>;
  const surah = typeof sp.surah === "string" && /^\d{1,3}$/.test(sp.surah) ? Number(sp.surah) : 1;
  const db = getDb();
  let editor;
  try {
    editor = await pieceEditor(db, current.actor, { reciterId, chapter: surah });
  } catch {
    return <p role="alert">{dict.results.not_found}</p>;
  }
  const startPage = editor.nextStartPage ?? editor.firstPage;
  const initialPage = startPage ? await getQuranPage(db, current.actor, startPage) : null;

  return (
    <div className="quran-admin quran-admin-editor">
      <p>
        <a href={`/${locale}/platform/quran`}>{p.back}</a>
      </p>
      <h1>{format(p.title, { reciter: editor.reciter.name, surah: `${editor.chapter.nameSimple} — ${editor.chapter.nameArabic}` })}</h1>
      <QuranPieceEditor key={`${reciterId}-${surah}`} strings={p} results={dict.results} surahHeading={dict.quran.reader.surahHeading} initial={editor} initialPage={initialPage} />
    </div>
  );
}
