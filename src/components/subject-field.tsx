import type { Dictionary } from "@/i18n/dictionaries";
import { isSubjectKey, SUBJECT_KEYS } from "@/lib/subjects";

/**
 * The subject of a course, chosen from the list (A172). "Another subject" shows a text field
 * (CSS only: it appears while that option is chosen). A course saved before the list keeps its
 * typed subject: it is shown as "another subject" with that text.
 */
export function SubjectField({ id, labels, value }: { id: string; labels: Dictionary["live"]; value?: string | null }) {
  const known = isSubjectKey(value) && value !== "quran";
  const selected = !value ? "" : known ? value : "other";
  return (
    <div className="subject-field">
      <label htmlFor={id}>{labels.subject}</label>
      <select id={id} name="subject" defaultValue={selected} required>
        <option value="" disabled>
          —
        </option>
        {SUBJECT_KEYS.map((k) => (
          <option key={k} value={k}>
            {labels.subjects[k]}
          </option>
        ))}
        <option value="other">{labels.subjectOther}</option>
      </select>
      <span className="subject-other">
        <label htmlFor={`${id}-other`}>{labels.subjectOtherLabel}</label>
        <input id={`${id}-other`} name="subjectOther" maxLength={200} defaultValue={known ? "" : (value ?? "")} />
      </span>
    </div>
  );
}
