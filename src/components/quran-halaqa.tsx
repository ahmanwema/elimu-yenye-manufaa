"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Dictionary } from "@/i18n/dictionaries";
import type { Locale } from "@/i18n/config";
import type { ActionResult } from "@/lib/action-result";
import { markFromDrag, markTopic, repeatRecommended, type HalaqaMark, type HalaqaStudent, type HalaqaView } from "@/lib/quran-halaqa";
import { MUSHAF_PAGES } from "@/lib/quran-layout";
import type { QuranPageResult } from "@/lib/quran-types";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";
import {
  halaqaAttendAction,
  halaqaReleaseAction,
  halaqaSetPageAction,
  halaqaTurnPageAction,
  quranMarkAddAction,
  quranMarkRemoveAction,
  quranMarksAction,
} from "@/server/actions/live-class";
import { quranPageAction, quranSurahsAction } from "@/server/actions/quran";
import { MushafPage } from "./mushaf-page";

/**
 * The live Qur'an halaqa (A171). The teacher sees one card per student (the page they have open,
 * their name, present or not, a raised hand) and clicks a card to attend to that student: their
 * microphone opens (everyone hears them), their page grows, and the teacher marks mistakes on it.
 * A student reads their own page, sees their own marks as they are made, and nothing of anyone else.
 *
 * The server is the authority: this screen asks /api/live/<session>/halaqa every few seconds, and a
 * private Realtime message ("qm:<session>:<student>", only that student and the teachers) makes the
 * student ask again at once when the teacher marks or turns their page.
 */

type Strings = Dictionary["live"]["halaqa"];
type Surah = { id: number; nameSimple: string; nameArabic: string; firstPage: number | null; open: boolean };

const TEACHER_POLL_MS = 2_000;
const STUDENT_POLL_MS = 5_000;
const fill = (t: string, v: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

// --- Pages: each Mus-haf page is fetched once per browser (the action applies the juz gate) -------
const pageCache = new Map<number, Promise<QuranPageResult | null>>();
function loadPage(n: number): Promise<QuranPageResult | null> {
  let p = pageCache.get(n);
  if (!p) {
    p = quranPageAction(n).then(
      (r) => (r.status === "ok" && r.data ? r.data : null),
      () => null,
    );
    p.then((r) => {
      if (!r) pageCache.delete(n);
    });
    pageCache.set(n, p);
  }
  return p;
}

function usePage(n: number | null): QuranPageResult | null | "loading" {
  const [state, setState] = useState<{ n: number | null; r: QuranPageResult | null | "loading" }>({ n: null, r: null });
  useEffect(() => {
    if (n === null) return;
    let alive = true;
    void loadPage(n).then((r) => alive && setState({ n, r }));
    return () => {
      alive = false;
    };
  }, [n]);
  if (n === null) return null;
  return state.n === n ? state.r : "loading";
}

// --- The private channel of one student ----------------------------------------------------------
function useStudentChannel(topic: string | null, onNudge: () => void) {
  const channelRef = useRef<RealtimeChannel | null>(null);
  const nudgeRef = useRef(onNudge);
  useEffect(() => {
    nudgeRef.current = onNudge;
  });
  useEffect(() => {
    if (!topic) return;
    let cancelled = false;
    const supabase = createSupabaseBrowserClient();
    void (async () => {
      const { data } = await supabase.auth.getSession();
      await supabase.realtime.setAuth(data.session?.access_token ?? null);
      if (cancelled) return;
      const channel = supabase.channel(topic, { config: { private: true, broadcast: { self: false, ack: false } } });
      channel.on("broadcast", { event: "qm" }, () => nudgeRef.current());
      channel.subscribe();
      channelRef.current = channel;
    })();
    return () => {
      cancelled = true;
      if (channelRef.current) void supabase.removeChannel(channelRef.current);
      channelRef.current = null;
    };
  }, [topic]);
  return useCallback(() => {
    void channelRef.current?.send({ type: "broadcast", event: "qm", payload: {} });
  }, []);
}

// --- The halaqa state, polled ----------------------------------------------------------------------
function useHalaqa(sessionId: string, pollMs: number) {
  const [view, setViewState] = useState<HalaqaView | null>(null);
  const [offline, setOffline] = useState(false);
  // The latest request wins: an answer that left before a newer request (or a change made here)
  // is dropped, so a slow poll never puts back the page the student just left.
  const gen = useRef(0);
  const inFlight = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++gen.current;
    inFlight.current++;
    try {
      const res = await fetch(`/api/live/${sessionId}/halaqa`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const next = (await res.json()) as HalaqaView;
      if (mine !== gen.current) return;
      setViewState(next);
      setOffline(false);
    } catch {
      if (mine === gen.current) setOffline(true);
    } finally {
      inFlight.current--;
    }
  }, [sessionId]);
  const setView = useCallback((v: HalaqaView) => {
    gen.current++;
    setViewState(v);
  }, []);
  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    // A timed poll waits for the previous answer (a slow connection is not flooded); a refresh
    // asked for after a change always goes.
    const timer = setInterval(() => {
      if (!document.hidden && inFlight.current === 0) void refresh();
    }, pollMs);
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, pollMs]);
  return { view, setView, refresh, offline };
}

export function QuranHalaqa({
  sessionId,
  myProfileId,
  teacher,
  locale,
  labels,
  surahHeading,
}: {
  sessionId: string;
  myProfileId: string;
  teacher: boolean;
  locale: Locale;
  labels: Strings;
  surahHeading: string;
}) {
  const { view, setView, refresh, offline } = useHalaqa(sessionId, teacher ? TEACHER_POLL_MS : STUDENT_POLL_MS);
  return (
    <div className="halaqa">
      {offline ? <p className="muted">{labels.offline}</p> : null}
      {!view ? (
        <p className="muted" aria-busy="true">
          {labels.loading}
        </p>
      ) : view.role === "teacher" ? (
        <TeacherHalaqa sessionId={sessionId} view={view} refresh={refresh} locale={locale} labels={labels} surahHeading={surahHeading} />
      ) : (
        <StudentHalaqa sessionId={sessionId} myProfileId={myProfileId} view={view} setView={setView} refresh={refresh} locale={locale} labels={labels} surahHeading={surahHeading} />
      )}
    </div>
  );
}

// --- Teacher --------------------------------------------------------------------------------------

function TeacherHalaqa({
  sessionId,
  view,
  refresh,
  locale,
  labels,
  surahHeading,
}: {
  sessionId: string;
  view: Extract<HalaqaView, { role: "teacher" }>;
  refresh: () => Promise<void>;
  locale: Locale;
  labels: Strings;
  surahHeading: string;
}) {
  const [focusId, setFocusId] = useState<string | null>(() => view.students.find((s) => s.micGranted)?.participantId ?? null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const focused = view.students.find((s) => s.participantId === focusId) ?? null;

  // grantMic hands off the previous mic in the same transaction. Keep the old
  // reader on screen if the new one cannot be admitted.
  const changeReader = async (s: HalaqaStudent, release = false) => {
    if (locked.current) return;
    setNote(null);
    if (!release && (!view.live || s.micGranted)) {
      setFocusId(s.participantId);
      return;
    }
    if (!release && (!s.present || !s.admitted)) {
      setNote(labels.micFailed);
      return;
    }
    locked.current = true;
    setBusy(true);
    try {
      const result = await (release ? halaqaReleaseAction(s.participantId) : halaqaAttendAction(s.participantId));
      if (result.status === "ok") setFocusId(release ? null : s.participantId);
      else setNote(release ? labels.failed : labels.micFailed);
    } catch {
      setNote(labels.failed);
    } finally {
      await refresh();
      locked.current = false;
      setBusy(false);
    }
  };

  return (
    <div className={focused ? "halaqa-workspace" : undefined}>
      {focused ? (
        <FocusView
          key={focused.participantId}
          sessionId={sessionId}
          student={focused}
          canMark={view.canMark && view.live && !busy}
          locale={locale}
          labels={labels}
          surahHeading={surahHeading}
          busy={busy}
          onBack={() => setFocusId(null)}
          refresh={refresh}
          onRelease={() => changeReader(focused, true)}
        />
      ) : null}
      <aside className="halaqa-roster" aria-label={labels.studentsLabel} aria-busy={busy}>
        <strong>{labels.studentsLabel} · {view.students.length}</strong>
        {busy ? <p role="status">{labels.loading}</p> : !focused ? <p className="muted">{labels.teacherHint}</p> : null}
        {note ? <p role="alert" className="message message-error">{note}</p> : null}
        {view.students.length === 0 ? (
          <p className="muted">{labels.noStudents}</p>
        ) : (
          <ul className="halaqa-grid" aria-label={labels.studentsLabel}>
            {view.students.map((s) => (
              <li key={s.participantId}>
                <StudentCard student={s} labels={labels} surahHeading={surahHeading} selected={focused === s} busy={busy} onOpen={() => void changeReader(s)} />
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}

function StudentCard({ student: s, labels, surahHeading, selected, busy, onOpen }: { selected: boolean; busy: boolean; student: HalaqaStudent; labels: Strings; surahHeading: string; onOpen: () => void }) {
  const page = usePage(s.page);
  const name = s.name ?? labels.unnamed;
  return (
    <button type="button" className={`halaqa-card${s.micGranted ? " is-listening" : ""}${s.present ? "" : " is-away"}`} aria-pressed={selected} disabled={busy} onClick={onOpen} aria-label={fill(labels.attend, { name })}>
      <span className="halaqa-thumb" aria-hidden="true">
        {page && page !== "loading" && page.status === "ok" ? (
          <MushafPage data={page.view} surahHeading={surahHeading} />
        ) : (
          <span className="halaqa-thumb-empty">{s.page === null ? labels.noPage : page === "loading" ? "…" : fill(labels.pageOf, { page: s.page })}</span>
        )}
      </span>
      <span className="halaqa-caption">
        <span className={`halaqa-dot${s.present ? " is-on" : ""}`} title={s.present ? labels.present : labels.away} />
        <span className="halaqa-name">{name}</span>
        {s.handRaised ? (
          <span className="halaqa-hand" title={labels.handRaised} aria-label={labels.handRaised}>
            ✋
          </span>
        ) : null}
      </span>
      <span className="halaqa-meta">
        {s.page !== null ? fill(labels.pageOf, { page: s.page }) : labels.noPage}
        {s.mistakes > 0 ? <span className={`badge ${repeatRecommended(s.mistakes) ? "badge-danger" : "badge-warning"}`}>{fill(labels.mistakesShort, { count: s.mistakes })}</span> : null}
        {s.micGranted ? <span className="badge badge-success">{labels.listening}</span> : null}
        <span className="visually-hidden">{s.present ? labels.present : labels.away}</span>
      </span>
    </button>
  );
}

type Tool = "LINE" | "CIRCLE" | "REMOVE";

function FocusView({
  sessionId,
  student,
  canMark,
  locale,
  labels,
  surahHeading,
  busy,
  onBack,
  refresh,
  onRelease,
}: {
  sessionId: string;
  student: HalaqaStudent;
  canMark: boolean;
  locale: Locale;
  labels: Strings;
  surahHeading: string;
  busy: boolean;
  onBack: () => void;
  refresh: () => Promise<void>;
  onRelease: () => Promise<void>;
}) {
  const [tool, setTool] = useState<Tool>("LINE");
  // Marks are kept with the student and page they belong to: another page never shows them.
  const key = student.page === null ? null : `${student.profileId}:${student.page}`;
  const [store, setStore] = useState<{ key: string | null; list: HalaqaMark[] }>({ key: null, list: [] });
  const marks = store.key === key ? store.list : [];
  const setMarks = (f: (m: HalaqaMark[]) => HalaqaMark[]) => setStore((s) => ({ key, list: f(s.key === key ? s.list : []) }));
  const [error, setError] = useState<string | null>(null);
  const page = usePage(student.page);
  const nudge = useStudentChannel(canMark ? markTopic(sessionId, student.profileId) : null, () => undefined);

  const loadMarks = useCallback(async () => {
    if (student.page === null) return;
    const k = `${student.profileId}:${student.page}`;
    const r = await quranMarksAction({ sessionId, studentProfileId: student.profileId, page: student.page });
    if (r.status === "ok" && r.data) setStore({ key: k, list: r.data });
  }, [sessionId, student.profileId, student.page]);
  useEffect(() => {
    const t = setTimeout(() => void loadMarks(), 0);
    return () => clearTimeout(t);
  }, [loadMarks]);
  // Another teacher of the lesson marked too: the count on the card moved.
  const shown = useRef(0);
  useEffect(() => {
    shown.current = marks.length;
  });
  useEffect(() => {
    if (student.mistakes === shown.current) return;
    const t = setTimeout(() => void loadMarks(), 0);
    return () => clearTimeout(t);
  }, [student.mistakes, loadMarks]);

  const add = async (shape: "LINE" | "CIRCLE", points: HalaqaMark["points"]) => {
    if (student.page === null) return;
    const temp: HalaqaMark = { id: `tmp-${Date.now()}`, page: student.page, shape, points };
    setMarks((m) => [...m, temp]);
    const r = await quranMarkAddAction({ sessionId, studentProfileId: student.profileId, page: student.page, shape, points });
    if (r.status === "ok" && r.data) {
      const saved = r.data;
      setMarks((m) => m.map((x) => (x.id === temp.id ? saved : x)));
      setError(null);
      nudge();
    } else {
      setMarks((m) => m.filter((x) => x.id !== temp.id));
      setError(labels.failed);
    }
    void refresh();
  };

  const remove = async (id: string) => {
    if (id.startsWith("tmp-")) return;
    const before = marks;
    setMarks((m) => m.filter((x) => x.id !== id));
    const r = await quranMarkRemoveAction({ markId: id });
    if (r.status === "error") {
      setMarks(() => before);
      setError(labels.failed);
    } else nudge();
    void refresh();
  };

  const turn = async (n: number) => {
    if (n < 1 || n > MUSHAF_PAGES) return;
    const r = await halaqaTurnPageAction({ participantId: student.participantId, page: n });
    if (r.status === "error") setError(r.code === "invalid_state" ? labels.closedPage : labels.failed);
    else {
      setError(null);
      nudge();
    }
    void refresh();
  };

  const name = student.name ?? labels.unnamed;
  const count = marks.length;
  return (
    <section className="halaqa-focus" aria-label={fill(labels.attend, { name })}>
      <div className="halaqa-focus-head">
        <button type="button" className="button button-secondary button-sm classic-only" disabled={busy} onClick={onBack}>{labels.back}</button>

        <strong aria-live="polite">{name}</strong>
        <span className={`halaqa-dot${student.present ? " is-on" : ""}`} title={student.present ? labels.present : labels.away} />
        {student.micGranted ? (
          <>
            <span className="badge badge-success">{labels.listening}</span>
            <button type="button" className="button button-secondary button-sm" disabled={busy} onClick={() => void onRelease()}>
              {labels.stopListening}
            </button>
          </>
        ) : !student.present ? (
          <span className="muted">{labels.away}</span>
        ) : null}
      </div>


      {student.page !== null ? (
        <div className="halaqa-toolbar">
          <button type="button" className="button button-secondary button-sm" onClick={() => void turn(student.page! - 1)} disabled={student.page <= 1}>
            {locale === "ar" ? "›" : "‹"} {labels.prev}
          </button>
          <span>{fill(labels.pageOf, { page: student.page })}</span>
          <button type="button" className="button button-secondary button-sm" onClick={() => void turn(student.page! + 1)} disabled={student.page >= MUSHAF_PAGES}>
            {labels.next} {locale === "ar" ? "‹" : "›"}
          </button>
          {canMark ? (
            <span className="halaqa-tools" role="group" aria-label={labels.toolsLabel}>
              {(["LINE", "CIRCLE", "REMOVE"] as const).map((t) => (
                <button key={t} type="button" className="button button-secondary button-sm" aria-pressed={tool === t} onClick={() => setTool(t)}>
                  {t === "LINE" ? labels.line : t === "CIRCLE" ? labels.circle : labels.removeMark}
                </button>
              ))}
            </span>
          ) : null}
        </div>
      ) : null}

      <p className={repeatRecommended(count) ? "callout callout-warning" : "muted"} role="status">
        {fill(labels.mistakes, { count })}
        {repeatRecommended(count) ? ` — ${labels.repeat}` : ""}
      </p>
      {error ? <p className="message message-error">{error}</p> : null}

      {student.page === null ? (
        <p className="callout">{labels.noPage}</p>
      ) : page === "loading" || page === null ? (
        <p className="muted" aria-busy="true">
          {labels.loading}
        </p>
      ) : page.status !== "ok" ? (
        <p className="callout">{labels.closedPage}</p>
      ) : (
        <div className="halaqa-page">
          <MushafPage data={page.view} surahHeading={surahHeading}>
            <MarkLayer marks={marks} tool={canMark ? tool : null} onAdd={add} onRemove={remove} labels={labels} />
          </MushafPage>
        </div>
      )}
    </section>
  );
}

// --- Marks over the page ---------------------------------------------------------------------------

function MarkLayer({
  marks,
  tool,
  onAdd,
  onRemove,
  labels,
}: {
  marks: HalaqaMark[];
  /** null: read only. */
  tool: Tool | null;
  onAdd?: (shape: "LINE" | "CIRCLE", points: HalaqaMark["points"]) => void;
  onRemove?: (id: string) => void;
  labels: Strings;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ a: [number, number]; b: [number, number] } | null>(null);
  const drawing = tool === "LINE" || tool === "CIRCLE";

  const at = (e: React.PointerEvent): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };

  return (
    <svg
      ref={svgRef}
      className={`halaqa-marks${drawing ? " is-drawing" : ""}${tool === "REMOVE" ? " is-removing" : ""}`}
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      role={tool ? "application" : "img"}
      aria-label={fill(labels.mistakes, { count: marks.length })}
      onPointerDown={(e) => {
        if (!drawing) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const p = at(e);
        setDrag({ a: p, b: p });
      }}
      onPointerMove={(e) => {
        if (drag) setDrag({ a: drag.a, b: at(e) });
      }}
      onPointerUp={(e) => {
        if (!drag || !drawing) return;
        const points = markFromDrag(tool, drag.a, at(e));
        setDrag(null);
        if (points) onAdd?.(tool, points);
      }}
      onPointerCancel={() => setDrag(null)}
    >
      {marks.map((m) => (
        <MarkShape key={m.id} mark={m} onClick={tool === "REMOVE" && onRemove ? () => onRemove(m.id) : undefined} />
      ))}
      {drag && drawing ? <MarkShape mark={{ id: "drag", page: 0, shape: tool, points: [drag.a, drag.b] }} ghost /> : null}
    </svg>
  );
}

function MarkShape({ mark, ghost, onClick }: { mark: HalaqaMark; ghost?: boolean; onClick?: () => void }) {
  const [[x1, y1], [x2, y2]] = mark.points;
  const cls = `halaqa-mark${ghost ? " is-ghost" : ""}${onClick ? " is-removable" : ""}`;
  const common = { className: cls, vectorEffect: "non-scaling-stroke" as const, onPointerDown: onClick ? (e: React.PointerEvent) => (e.stopPropagation(), onClick()) : undefined };
  return mark.shape === "LINE" ? (
    <line x1={x1} y1={y1} x2={x2} y2={y2} {...common} />
  ) : (
    <ellipse cx={(x1 + x2) / 2} cy={(y1 + y2) / 2} rx={Math.abs(x2 - x1) / 2} ry={Math.abs(y2 - y1) / 2} {...common} />
  );
}

// --- Student --------------------------------------------------------------------------------------

function StudentHalaqa({
  sessionId,
  myProfileId,
  view,
  setView,
  refresh,
  locale,
  labels,
  surahHeading,
}: {
  sessionId: string;
  myProfileId: string;
  view: Extract<HalaqaView, { role: "student" }>;
  setView: (v: HalaqaView) => void;
  refresh: () => Promise<void>;
  locale: Locale;
  labels: Strings;
  surahHeading: string;
}) {
  const [surahs, setSurahs] = useState<Surah[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const page = usePage(view.page);
  // The teacher marked or turned my page: ask again now (the poll is the fallback).
  useStudentChannel(view.live ? markTopic(sessionId, myProfileId) : null, () => void refresh());

  useEffect(() => {
    void quranSurahsAction().then((r: ActionResult<Surah[]>) => {
      if (r.status === "ok" && r.data) setSurahs(r.data);
    });
  }, []);

  const open = async (n: number) => {
    if (!Number.isInteger(n) || n < 1 || n > MUSHAF_PAGES || busy) return;
    setBusy(true);
    const r = await halaqaSetPageAction({ sessionId, page: n });
    setBusy(false);
    if (r.status === "error") {
      setError(r.code === "invalid_state" ? labels.closedPage : labels.failed);
      return;
    }
    setError(null);
    setView({ ...view, page: n, marks: [] });
    void refresh();
  };

  const count = view.marks.length;
  return (
    <section className={view.page === null ? "halaqa-student" : "halaqa-student has-page"}>
      {view.micGranted ? (
        <p className="callout halaqa-listening" role="status">
          🎙️ {labels.teacherListening}
        </p>
      ) : null}
      <div className="halaqa-toolbar">
        <button type="button" className="button button-secondary button-sm" onClick={() => void open((view.page ?? 1) - 1)} disabled={busy || view.page === null || view.page <= 1}>
          {locale === "ar" ? "›" : "‹"} {labels.prev}
        </button>
        <form
          className="quran-goto"
          onSubmit={(e) => {
            e.preventDefault();
            void open(Number(new FormData(e.currentTarget).get("page")));
          }}
        >
          <label>
            <span className="visually-hidden">{labels.goTo}</span>
            <input name="page" type="number" min={1} max={MUSHAF_PAGES} defaultValue={view.page ?? ""} key={view.page ?? 0} inputMode="numeric" />
          </label>
          <span className="muted">/ {MUSHAF_PAGES}</span>
        </form>
        <button type="button" className="button button-secondary button-sm" onClick={() => void open((view.page ?? 0) + 1)} disabled={busy || (view.page ?? 0) >= MUSHAF_PAGES}>
          {labels.next} {locale === "ar" ? "‹" : "›"}
        </button>
        {surahs.length > 0 ? (
          <label className="halaqa-surah">
            <span className="visually-hidden">{labels.surah}</span>
            <select
              value=""
              onChange={(e) => {
                const s = surahs.find((x) => x.id === Number(e.target.value));
                if (s?.firstPage) void open(s.firstPage);
              }}
            >
              <option value="">{labels.surah}</option>
              {surahs.map((s) => (
                <option key={s.id} value={s.id} disabled={!s.open || s.firstPage === null}>
                  {s.id}. {s.nameSimple} — {s.nameArabic}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {error ? <p className="message message-error">{error}</p> : null}

      {view.page === null ? (
        <p className="callout">{labels.choosePage}</p>
      ) : (
        <>
          <p className={repeatRecommended(count) ? "callout callout-warning" : "muted"} role="status" aria-live="polite">
            {fill(labels.mistakes, { count })}
            {repeatRecommended(count) ? ` — ${labels.repeat}` : ""}
          </p>
          {page === "loading" || page === null ? (
            <p className="muted" aria-busy="true">
              {labels.loading}
            </p>
          ) : page.status !== "ok" ? (
            <p className="callout">{labels.closedPage}</p>
          ) : (
            <div className="halaqa-page">
              <MushafPage data={page.view} surahHeading={surahHeading}>
                <MarkLayer marks={view.marks} tool={null} labels={labels} />
              </MushafPage>
            </div>
          )}
        </>
      )}
    </section>
  );
}
