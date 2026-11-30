"use client";

import { useRef, type ReactNode } from "react";

/**
 * A class button that opens a modal window (owner request 2026-11-29): the teacher taps the class
 * ("lugha", "Mazoezi") and chooses "Start now" — straight into the lesson — or plans a lesson for
 * a day and time. The forms inside are rendered by the server and passed in as children. A native
 * <dialog> opened with showModal(): focus moves into it (the first button, "Start now"), the page
 * behind is inert, and Esc closes it.
 */
export function StartLessonDialog({
  label,
  sublabel,
  title,
  closeLabel,
  className = "start-lesson-button",
  cover,
  children,
}: {
  label: string;
  sublabel?: string | null;
  /** A book's first page, shown on its card (teaching staff only, A164). */
  cover?: string | null;
  title: string;
  closeLabel: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => {
          const d = ref.current;
          if (!d) return;
          d.showModal();
          // Focus "Start now" (the first submit button), the common case.
          d.querySelector<HTMLButtonElement>("button[type=submit]")?.focus();
        }}
      >
        {cover ? (
          // A private page picture, authorized on every load: the image optimizer must not fetch or cache it.
          // eslint-disable-next-line @next/next/no-img-element
          <img className="start-lesson-cover" src={cover} alt="" loading="lazy" draggable={false} />
        ) : null}
        <span className="start-lesson-name">{label}</span>
        {sublabel ? <span className="start-lesson-sub">{sublabel}</span> : null}
      </button>
      <dialog
        ref={ref}
        className="start-lesson-dialog"
        aria-label={title}
        onClick={(e) => {
          // A tap on the dimmed backdrop (outside the window) closes it.
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
      >
        <div className="start-lesson-panel">
          <div className="start-lesson-head">
            <h2>{title}</h2>
            <button type="button" className="button button-secondary button-sm" onClick={() => ref.current?.close()} aria-label={closeLabel}>
              ✕
            </button>
          </div>
          {children}
        </div>
      </dialog>
    </>
  );
}
