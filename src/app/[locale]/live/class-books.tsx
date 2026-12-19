import type { Locale } from "@/i18n/config";
import { format, type Dictionary } from "@/i18n/dictionaries";
import type { ClassBook } from "@/server/services/lesson-materials";
import type { StartableClass } from "@/server/services/live-hub";
import { StartLessonButton } from "./start-lesson-forms";
import styles from "./class-books.module.css";

type Props = {
  locale: Locale;
  dict: Dictionary;
  cls: Pick<StartableClass, "classId" | "className" | "tenantId" | "timezone">;
  books: ClassBook[];
  today: string;
  inCourse?: boolean;
};

// Only teaching staff receive these covers. The image route checks access again.
export function ClassBooks({ locale, dict, cls, books, today, inCourse = false }: Props) {
  const order = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const sorted = [...books].sort((a,b) => order.compare(a.title,b.title));
  const h = dict.live.hub;
  const common = { locale, dict, classId: cls.classId, tenantId: cls.tenantId, className: cls.className, timezoneSet: cls.timezone !== null, today };
  return (
    <section className={styles.shelf} aria-labelledby="class-books">
      {!inCourse ? <p>
        <a href={`/${locale}/live`}>{h.allClasses}</a>
      </p> : null}
      <h2 id="class-books">{format(h.chooseBook, { class: cls.className })}</h2>
      {books.length === 0 ? <p className="muted">{h.noBooks}</p> : null}
      <div className={styles.books}>
        {sorted.map((b) => (
          <StartLessonButton
            key={b.id}
            {...common}
            materialId={b.id}
            cover={b.coverPageId ? `/api/lesson-pages/${b.coverPageId}` : null}
            label={b.title}
            sublabel={b.lastPage ? format(h.bookAt, { page: String(b.lastPage), total: String(b.pageCount) }) : format(h.bookNew, { total: String(b.pageCount) })}
            title={`${cls.className} · ${b.title}`}
            note={format(h.opensAt, { page: String(b.lastPage ?? 1) })}
            buttonClass="start-lesson-button book-card"
          />
        ))}
        <a className={`start-lesson-button ${styles.upload}`} href={`/${locale}/markaz/${cls.tenantId}/classes/${cls.classId}/materials`}>
          <span className={styles.plus} aria-hidden="true">＋</span>
          <span className="start-lesson-name">{h.uploadBook}</span>
          <span className="start-lesson-sub">{h.uploadBookSub}</span>
        </a>
        <StartLessonButton {...common} label={h.blankBoard} sublabel={h.blankBoardSub} title={`${cls.className} · ${h.blankBoard}`} buttonClass="start-lesson-button book-card book-card-plain" />
      </div>
    </section>
  );
}
