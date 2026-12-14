/**
 * The subjects a course belongs to (owner decision 2026-12-14, A172): a course is one subject and
 * one book, e.g. "Arabic · Durus al-Lugha 1". The subject is chosen from this list, so every Markaz
 * names it the same way and it reads in sw / en / ar. "other" lets an administrator type a subject
 * that is not in the list; that text is stored as it is. Qur'an is not offered here: every teacher
 * already has their own Qur'an halaqa (A172).
 */
export const SUBJECT_KEYS = ["tajwid", "hifdh", "arabic", "nahw", "sarf", "balagha", "arudh", "adab", "fiqh", "aqidah", "hadith", "tafsir", "sirah", "akhlaq"] as const;
export type SubjectKey = (typeof SUBJECT_KEYS)[number] | "quran";

const KNOWN: readonly string[] = [...SUBJECT_KEYS, "quran"];
export const isSubjectKey = (s: string | null | undefined): s is SubjectKey => !!s && KNOWN.includes(s);

/** A subject for display: a list key in the reader's language, or the typed text as it is. */
export function subjectLabel(subject: string | null | undefined, labels: Record<SubjectKey, string>): string | null {
  if (!subject) return null;
  return isSubjectKey(subject) ? labels[subject] : subject;
}

/** "Subject · Book", or just the book when the course has no subject. */
export function courseTitle(c: { name: string; subject: string | null | undefined }, labels: Record<SubjectKey, string>): string {
  const s = subjectLabel(c.subject, labels);
  return s ? `${s} · ${c.name}` : c.name;
}
