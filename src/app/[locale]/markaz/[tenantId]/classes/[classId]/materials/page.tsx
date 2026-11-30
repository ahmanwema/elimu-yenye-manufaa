import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { MaterialUploader } from "@/components/material-uploader";
import { format } from "@/i18n/dictionaries";
import { getDictionary, getLocale } from "@/i18n/server";
import { archiveLessonMaterialAction } from "@/server/actions/lesson-materials";
import { getCurrentActor } from "@/server/auth";
import { AuthorizationError } from "@/server/authz/policy";
import { getDb } from "@/server/db";
import { loadClassContext } from "@/server/services/class-context";
import { DomainError } from "@/server/services/errors";
import { listClassMaterials } from "@/server/services/lesson-materials";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getDictionary()).materials.title, robots: { index: false } };
}

export default async function MaterialsPage({ params }: PageProps<"/[locale]/markaz/[tenantId]/classes/[classId]/materials">) {
  const dict = await getDictionary();
  return (
    <Suspense fallback={<p aria-busy="true">{dict.common.loading}</p>}>
      <MaterialsBody params={params} />
    </Suspense>
  );
}

/**
 * Lesson preparation (A163): a class's books and notes, uploaded before the lesson, with where the
 * class stopped in each. Only the class's teachers and its Markaz Admin (listClassMaterials checks).
 */
async function MaterialsBody({ params }: { params: PageProps<"/[locale]/markaz/[tenantId]/classes/[classId]/materials">["params"] }) {
  const locale = await getLocale();
  const dict = await getDictionary();
  const m = dict.materials;
  const { tenantId, classId } = await params;
  const current = await getCurrentActor();
  if (current.state === "not-configured") return <p>{dict.common.notConfigured}</p>;
  if (current.state !== "signed-in") redirect(`/${locale}/sign-in?next=/${locale}/markaz/${tenantId}/classes/${classId}/materials`);
  const db = getDb();

  let materials;
  let cls;
  try {
    cls = await loadClassContext(db, classId);
    if (cls.tenantId !== tenantId) throw new AuthorizationError();
    materials = await listClassMaterials(db, current.actor, classId);
  } catch (error) {
    if (error instanceof AuthorizationError || error instanceof DomainError) return <p role="alert">{dict.markaz.notAllowed}</p>;
    throw error;
  }
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: cls.tenant.timezone ?? "UTC" });

  return (
    <>
      <p>
        <a href={`/${locale}/markaz/${tenantId}/classes/${classId}`}>← {cls.name}</a>
      </p>
      <h1 className="page-title">{m.title}</h1>
      <p className="muted">{m.intro}</p>

      {cls.status === "ACTIVE" ? (
        <section className="card">
          <MaterialUploader classId={classId} labels={m.uploader} />
        </section>
      ) : null}

      <section aria-labelledby="materials-list">
        <h2 id="materials-list">{m.listHeading}</h2>
        {materials.length === 0 ? (
          <p className="empty-state">{m.none}</p>
        ) : (
          <ul className="list-reset stack material-list">
            {materials.map((x) => (
              <li key={x.id} className="card material-item">
                <div className="row material-head">
                  <span aria-hidden="true">{x.sourceKind === "PDF" ? "📖" : "🗒️"}</span>
                  <h3 className="card-title">{x.title}</h3>
                  {x.ready ? (
                    <span className="badge">{format(m.pages, { count: x.pageCount })}</span>
                  ) : (
                    <span className="badge badge-warning">{format(m.incomplete, { done: x.pagesUploaded, total: x.pageCount })}</span>
                  )}
                </div>
                {x.progress.lastPage !== null && x.progress.lastShownAt ? (
                  <p className="material-stop">
                    🔖 {format(m.stoppedAt, { page: x.progress.lastPage, date: date.format(x.progress.lastShownAt) })}
                  </p>
                ) : x.ready ? (
                  <p className="muted">{m.notUsed}</p>
                ) : null}
                {x.progress.sessions.length > 0 ? (
                  <details>
                    <summary>{m.history}</summary>
                    <ul className="list-reset material-history">
                      {x.progress.sessions.slice(0, 20).map((s) => (
                        <li key={s.sessionId}>
                          <span>{date.format(s.at)}</span>{" "}
                          <span className="muted">
                            {s.firstPage === s.lastPage ? format(m.historyOne, { page: s.lastPage }) : format(m.historyRange, { first: s.firstPage, last: s.lastPage })}
                            {" · "}
                            {format(m.historyPages, { count: s.pages })}
                          </span>{" "}
                          <a href={`/${locale}/live/${s.sessionId}/replay`}>{dict.live.replay.link}</a>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
                <ActionForm action={archiveLessonMaterialAction} submitLabel={m.remove} pendingLabel={dict.common.loading} messages={dict.results} variant="secondary" inline>
                  <input type="hidden" name="materialId" value={x.id} />
                </ActionForm>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
