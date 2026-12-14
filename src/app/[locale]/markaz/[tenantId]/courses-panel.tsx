import { ActionForm } from "@/components/action-form";
import { format, type Dictionary } from "@/i18n/dictionaries";
import type { Locale } from "@/i18n/config";
import { courseTitle } from "@/lib/subjects";
import { assignTeacherAction, endEnrollmentAction, enrollStudentsAction } from "@/server/actions/live-class";
import type { CourseEnrollee } from "@/server/services/classes";

type Course = {
  id: string;
  name: string;
  subject: string | null;
  kind: "GENERAL" | "QURAN";
  teachers: { role: string; teacherProfileId: string; teacher: { displayName: string | null } }[];
};
type Person = { profileId: string; displayName: string | null };

/**
 * A172 (owner, 2026-12-14): the Markaz page's two first sections.
 * - Qur'an halaqa: every teacher, each with their Qur'an students — add several at once, remove one.
 * - Courses: subject · book, its teacher (the administrator changes it here) and its students.
 * Every form is a server action that re-authorizes; what is shown here is convenience only.
 */
export function CoursesPanel({
  locale,
  dict,
  tenantId,
  courses,
  enrollees,
  students,
  teachers,
  administer,
}: {
  locale: Locale;
  dict: Dictionary;
  tenantId: string;
  courses: Course[];
  enrollees: Record<string, CourseEnrollee[]>;
  /** The Markaz's students (null: this person may not list them). */
  students: Person[] | null;
  /** The Markaz's active teachers (administrator only). */
  teachers: Person[] | null;
  administer: boolean;
}) {
  const a = dict.adminDashboard;
  const name = (n: string | null | undefined) => n ?? dict.markaz.unnamed;
  const primaryOf = (c: Course) => c.teachers.find((t) => t.role === "PRIMARY");
  const halaqas = courses.filter((c) => c.kind === "QURAN").sort((x, y) => name(primaryOf(x)?.teacher.displayName).localeCompare(name(primaryOf(y)?.teacher.displayName)));
  const others = courses.filter((c) => c.kind !== "QURAN");

  const studentsOf = (c: Course) => (
    <StudentsCell
      course={c}
      enrolled={enrollees[c.id] ?? []}
      students={students}
      dict={dict}
    />
  );

  return (
    <>
      <section className="card" aria-labelledby="quran-halaqas">
        <h2 id="quran-halaqas">📖 {a.halaqasHeading}</h2>
        <p className="muted">{a.halaqasNote}</p>
        {halaqas.length === 0 ? (
          <p className="muted">{a.noTeachers}</p>
        ) : (
          <ul className="list-reset course-list">
            {halaqas.map((c) => (
              <li key={c.id} className="course-row">
                <div className="course-main">
                  <a className="course-title" href={`/${locale}/markaz/${tenantId}/classes/${c.id}`}>
                    {name(primaryOf(c)?.teacher.displayName)}
                  </a>
                  <span className="muted">{format(a.courseStudents, { count: String((enrollees[c.id] ?? []).length) })}</span>
                </div>
                {studentsOf(c)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card" aria-labelledby="courses">
        <div className="row courses-head">
          <h2 id="courses">{a.coursesHeading}</h2>
          {administer ? (
            <a className="button button-primary button-sm" href={`/${locale}/markaz/${tenantId}/classes#new-class`}>
              {a.newCourse}
            </a>
          ) : null}
        </div>
        <p className="muted">{a.coursesNote}</p>
        {others.length === 0 ? (
          <p className="muted">{a.noCourses}</p>
        ) : (
          <ul className="list-reset course-list">
            {others.map((c) => {
              const primary = primaryOf(c);
              const href = `/${locale}/markaz/${tenantId}/classes/${c.id}`;
              return (
                <li key={c.id} className="course-row">
                  <div className="course-main">
                    <a className="course-title" href={href}>
                      {courseTitle(c, dict.live.subjects)}
                    </a>
                    {administer && teachers && teachers.length > 0 ? (
                      <ActionForm action={assignTeacherAction} submitLabel={a.changeTeacher} pendingLabel={dict.common.loading} messages={dict.results} variant="secondary" inline>
                        <input type="hidden" name="classId" value={c.id} />
                        <input type="hidden" name="role" value="PRIMARY" />
                        <label htmlFor={`t-${c.id}`}>{a.teacherLabel}</label>
                        <select id={`t-${c.id}`} name="teacherProfileId" defaultValue={primary?.teacherProfileId}>
                          {teachers.map((t) => (
                            <option key={t.profileId} value={t.profileId}>
                              {name(t.displayName)}
                            </option>
                          ))}
                        </select>
                      </ActionForm>
                    ) : (
                      <span className="muted">
                        {a.teacherLabel}: {name(primary?.teacher.displayName)}
                      </span>
                    )}
                    <span className="course-links">
                      <a href={`${href}/materials`}>{a.uploadBook}</a>
                      <a href={href}>{a.openCourse}</a>
                    </span>
                  </div>
                  {studentsOf(c)}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

/** The students of one course: each with ✕ to remove, and a form to add several at once. */
function StudentsCell({ course, enrolled, students, dict }: { course: Course; enrolled: CourseEnrollee[]; students: Person[] | null; dict: Dictionary }) {
  const a = dict.adminDashboard;
  const name = (n: string | null | undefined) => n ?? dict.markaz.unnamed;
  const inside = new Set(enrolled.map((e) => e.studentProfileId));
  const free = (students ?? []).filter((s) => !inside.has(s.profileId));
  return (
    <div className="course-students">
      {enrolled.length === 0 ? (
        <p className="muted">{a.noStudentsYet}</p>
      ) : (
        <ul className="list-reset student-chips" aria-label={dict.live.studentsHeading}>
          {enrolled.map((e) => (
            <li key={e.enrollmentId} className="student-chip">
              <span>{name(e.name)}</span>
              <ActionForm action={endEnrollmentAction} submitLabel="✕" pendingLabel="…" messages={dict.results} variant="secondary" inline>
                <input type="hidden" name="enrollmentId" value={e.enrollmentId} />
                <span className="visually-hidden">{format(a.removeStudent, { name: name(e.name) })}</span>
              </ActionForm>
            </li>
          ))}
        </ul>
      )}
      {students ? (
        <details className="course-assign">
          <summary className="button button-primary button-sm">{a.assignStudents}</summary>
          {free.length === 0 ? (
            <p className="muted">{a.allAssigned}</p>
          ) : (
            <ActionForm action={enrollStudentsAction} submitLabel={a.assign} pendingLabel={dict.common.loading} messages={dict.results}>
              <input type="hidden" name="classId" value={course.id} />
              <fieldset className="pick-list">
                <legend className="visually-hidden">{a.assignStudents}</legend>
                {free.map((s) => (
                  <label key={s.profileId}>
                    <input type="checkbox" name="studentProfileId" value={s.profileId} /> {name(s.displayName)}
                  </label>
                ))}
              </fieldset>
            </ActionForm>
          )}
        </details>
      ) : null}
    </div>
  );
}
