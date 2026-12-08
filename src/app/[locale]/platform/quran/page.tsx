import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { QuranReciterForm } from "@/components/quran-reciter-form";
import { QuranSyncButton } from "@/components/quran-sync-button";
import { isQuranFoundationConfigured } from "@/env";
import { format } from "@/i18n/dictionaries";
import { getDictionary, getLocale } from "@/i18n/server";
import { revokeJuzSignoffAction, setReciterActiveAction, signOffJuzAction } from "@/server/actions/quran";
import { canManageQuran } from "@/server/authz/quran";
import { getCurrentActor } from "@/server/auth";
import { getDb } from "@/server/db";
import { createQuranFoundationClient, type QfReciter } from "@/server/quran/qf-client";
import { listJuzReviews } from "@/server/services/quran";
import { listRecitersForAdmin } from "@/server/services/quran-recitation";
import { quranSyncStatus } from "@/server/services/quran-sync";

// The "Sync now" action runs inside this page's function: allow the first (long) sync.
export const maxDuration = 300;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getDictionary()).quranAdmin.title, robots: { index: false } };
}

export default async function QuranAdminPage() {
  const dict = await getDictionary();
  return (
    <>
      <h1>{dict.quranAdmin.title}</h1>
      <Suspense fallback={<p aria-busy="true">{dict.common.loading}</p>}>
        <QuranAdminBody />
      </Suspense>
    </>
  );
}

/** Super Admin: the sync, the juz sign-off against the printed Mus-haf, reciters (stage Q1). */
async function QuranAdminBody() {
  const locale = await getLocale();
  const dict = await getDictionary();
  const a = dict.quranAdmin;
  const current = await getCurrentActor();
  if (current.state === "not-configured") return <p>{dict.common.notConfigured}</p>;
  if (current.state !== "signed-in") redirect(`/${locale}/sign-in?next=/${locale}/platform/quran`);
  if (!canManageQuran(current.actor)) return <p role="alert">{dict.platform.notAllowed}</p>;
  const db = getDb();
  const configured = isQuranFoundationConfigured();
  const [status, juz, reciters, chapters] = await Promise.all([
    quranSyncStatus(db, current.actor),
    listJuzReviews(db, current.actor),
    listRecitersForAdmin(db, current.actor),
    db.quranChapter.findMany({ orderBy: { id: "asc" }, select: { id: true, nameSimple: true, nameArabic: true } }),
  ]);
  let qfReciters: QfReciter[] | null = null;
  if (configured) {
    try {
      const taken = new Set(reciters.map((r) => r.qfRecitationId));
      qfReciters = (await createQuranFoundationClient().chapterReciters()).filter((r) => !taken.has(r.id));
    } catch {
      qfReciters = null;
    }
  }
  const date = (d: Date) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(d);
  const resourceName = (r: string) => a.sync.resource[r] ?? (r.startsWith("chapter_recitations:") ? format(a.sync.recitation, { id: reciters.find((x) => `chapter_recitations:${x.qfRecitationId}` === r)?.name ?? r }) : r);
  const stateLabel = { open: a.juz.open, changed: a.juz.changed, unsigned: a.juz.unsigned, incomplete: a.juz.incomplete } as const;
  const stateBadge = { open: "badge-success", changed: "badge-danger", unsigned: "badge-warning", incomplete: "badge-muted" } as const;

  return (
    <div className="quran-admin">
      <p>
        <a href={`/${locale}/platform`}>← {dict.platform.title}</a>
      </p>

      <section className="card" aria-labelledby="qa-sync">
        <h2 id="qa-sync" className="card-title">
          {a.sync.heading}
        </h2>
        <p className="muted">{a.sync.intro}</p>
        {!configured ? <p className="callout callout-warning">{a.notConfigured}</p> : null}
        <p>{status.lastSuccessAt ? format(a.sync.last, { date: date(status.lastSuccessAt) }) : a.sync.never}</p>
        {status.overdue && status.lastSuccessAt ? <p className="callout callout-warning">{a.sync.overdue}</p> : null}
        <p className="muted">{format(a.sync.counts, status.counts)}</p>
        <ul className="list-reset quran-resources">
          {status.resources.map((r) => (
            <li key={r.resource}>
              <strong>{resourceName(r.resource)}</strong> — {r.lastSuccessAt ? format(a.sync.resourceOk, { date: date(r.lastSuccessAt) }) : a.sync.resourcePending}
              {r.lastError ? <span className="badge badge-danger">{format(a.sync.resourceError, { code: r.lastError })}</span> : null}
            </li>
          ))}
        </ul>
        {configured ? <QuranSyncButton strings={a.sync} /> : null}
      </section>

      <section className="card" aria-labelledby="qa-juz">
        <h2 id="qa-juz" className="card-title">
          {a.juz.heading}
        </h2>
        <p className="muted">{a.juz.intro}</p>
        <ul className="list-reset quran-juz-review">
          {juz.map((j) => (
            <li key={j.juz} className="quran-juz-row">
              <div>
                <strong>{format(dict.quran.juzLabel, { n: j.juz })}</strong> <span className={`badge ${stateBadge[j.state]}`}>{stateLabel[j.state]}</span>
                {j.signedAt ? <div className="muted">{format(a.juz.signedBy, { name: j.signedByName ?? "—", date: date(j.signedAt) })}</div> : null}
              </div>
              <div className="quran-juz-actions">
                {j.firstPage ? (
                  <a className="button button-secondary button-sm" href={`/${locale}/quran/page/${j.firstPage}`}>
                    {a.juz.check}
                  </a>
                ) : null}
                {j.state === "unsigned" || j.state === "changed" ? (
                  <ActionForm action={signOffJuzAction} submitLabel={a.juz.signOff} pendingLabel={a.juz.signing} messages={dict.results} inline>
                    <input type="hidden" name="juz" value={j.juz} />
                    <label className="visually-hidden" htmlFor={`note-${j.juz}`}>
                      {a.juz.note}
                    </label>
                    <input id={`note-${j.juz}`} name="note" maxLength={500} placeholder={a.juz.note} />
                  </ActionForm>
                ) : null}
                {j.state === "open" || j.state === "changed" ? (
                  <ActionForm action={revokeJuzSignoffAction} submitLabel={a.juz.revoke} pendingLabel={a.juz.revoking} messages={dict.results} variant="secondary" inline>
                    <input type="hidden" name="juz" value={j.juz} />
                  </ActionForm>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="card" aria-labelledby="qa-reciters">
        <h2 id="qa-reciters" className="card-title">
          {a.reciters.heading}
        </h2>
        <p className="muted">{a.reciters.intro}</p>
        {reciters.length === 0 ? <p className="empty-state">{a.reciters.none}</p> : null}
        <ul className="list-reset quran-reciters">
          {reciters.map((r) => (
            <li key={r.id} className="quran-reciter-row">
              <div>
                <strong>{r.name}</strong> <span className="badge badge-outline">{r.source === "UPLOAD" ? a.reciters.kindUpload : a.reciters.kindQf}</span>{" "}
                <span className={`badge ${r.active ? "badge-success" : "badge-muted"}`}>{r.active ? a.reciters.active : a.reciters.inactive}</span>
                <div className="muted">
                  {format(a.reciters.surahsWithPieces, { count: r.surahsWithPieces })}
                  {!r.synced ? ` · ${a.reciters.waitingSync}` : null}
                </div>
              </div>
              <div className="quran-juz-actions">
                <form method="get" action={`/${locale}/platform/quran/reciters/${r.id}`} className="form-inline">
                  <label>
                    <span className="visually-hidden">{a.reciters.chooseSurah}</span>
                    <select name="surah" defaultValue="1">
                      {chapters.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.id}. {c.nameSimple}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="submit" className="button button-secondary button-sm">
                    {a.reciters.editPieces}
                  </button>
                </form>
                <ActionForm action={setReciterActiveAction} submitLabel={r.active ? a.reciters.hide : a.reciters.show} pendingLabel="…" messages={dict.results} variant="secondary" inline>
                  <input type="hidden" name="reciterId" value={r.id} />
                  <input type="hidden" name="active" value={r.active ? "false" : "true"} />
                </ActionForm>
              </div>
            </li>
          ))}
        </ul>
        <details className="inline-details">
          <summary>{a.reciters.add}</summary>
          <QuranReciterForm strings={a.reciters} results={dict.results} qfReciters={qfReciters} />
        </details>
      </section>
    </div>
  );
}
