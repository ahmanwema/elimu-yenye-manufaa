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
}) {
  const l = dict.live;
  const h = l.hub;
  const id = classId.slice(0, 8);
  return (
    <StartLessonDialog label={label ?? className} sublabel={label ? null : sublabel} title={className} closeLabel={h.close} className={buttonClass}>
      <ActionForm action={startAdHocSessionAction} submitLabel={h.startNow} pendingLabel={dict.common.loading} messages={dict.results}>
        <input type="hidden" name="classId" value={classId} />
        <input type="hidden" name="locale" value={locale} />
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
