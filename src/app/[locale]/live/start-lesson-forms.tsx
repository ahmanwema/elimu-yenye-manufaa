import { ActionForm } from "@/components/action-form";
import { StartLessonDialog } from "@/components/start-lesson-dialog";
import type { Dictionary } from "@/i18n/dictionaries";
import type { Locale } from "@/i18n/config";
import { createSessionAction, startAdHocSessionAction } from "@/server/actions/live-class";

/**
 * One class as a button that opens the "start a lesson" window (owner request 2026-11-29):
 * "Start now" goes straight into the class (the action starts the lesson, joins this browser and
 * redirects to the live page); below it, plan a lesson for a day and time. Used on the Live page
 * and the class list. Showing it is convenience only: both actions re-authorize.
 */
export function StartLessonButton({
  locale,
  dict,
  classId,
  className,
  sublabel,
  timezoneSet,
  today,
  buttonClass,
  label,
  tenantId,
  materialId,
  cover,
  title,
  note,
}: {
  locale: Locale;
  dict: Dictionary;
  classId: string;
  className: string;
  sublabel?: string | null;
  timezoneSet: boolean;
  today: string;
  buttonClass?: string;
  /** The button text; the class name by default. */
  label?: string;
  /** For the link to the class's preparation (books, notes). */
  tenantId?: string;
  /** A164: the book the lesson is about; its board opens on it where the class stopped. */
  materialId?: string;
  cover?: string | null;
  /** The window's heading; the class name by default. */
  title?: string;
  /** A line under the heading (e.g. the page the board opens on). */
  note?: string | null;
}) {
  const l = dict.live;
  const h = l.hub;
  const id = (materialId ?? classId).slice(0, 8);
  const book = materialId ? <input type="hidden" name="materialId" value={materialId} /> : null;
  return (
    <StartLessonDialog label={label ?? className} sublabel={sublabel} title={title ?? className} closeLabel={h.close} className={buttonClass} cover={cover}>
      {note ? <p className="muted">{note}</p> : null}
      <ActionForm action={startAdHocSessionAction} submitLabel={h.startNow} pendingLabel={dict.common.loading} messages={dict.results}>
        <input type="hidden" name="classId" value={classId} />
        <input type="hidden" name="locale" value={locale} />
        {book}
      </ActionForm>
      {tenantId ? (
        <p>
          <a href={`/${locale}/markaz/${tenantId}/classes/${classId}/materials`}>{dict.materials.link}</a>
        </p>
      ) : null}
      <h3 className="start-lesson-or">{h.orPlan}</h3>
      {timezoneSet ? (
        <ActionForm action={createSessionAction} submitLabel={h.plan} pendingLabel={dict.common.loading} messages={dict.results} variant="secondary">
          <input type="hidden" name="classId" value={classId} />
          {book}
          <label htmlFor={`d-${id}`}>{l.date}</label>
          <input id={`d-${id}`} name="date" type="date" min={today} defaultValue={today} required />
          <label htmlFor={`t-${id}`}>{l.startTime}</label>
          <input id={`t-${id}`} name="startTime" type="time" required />
          <label htmlFor={`m-${id}`}>{l.duration}</label>
          <input id={`m-${id}`} name="durationMinutes" type="number" min={1} max={1440} defaultValue={60} required />
          <label htmlFor={`n-${id}`}>{l.sessionTitle}</label>
          <input id={`n-${id}`} name="title" maxLength={200} />
        </ActionForm>
      ) : (
        <p className="muted">{l.timezoneRequired}</p>
      )}
    </StartLessonDialog>
  );
}
