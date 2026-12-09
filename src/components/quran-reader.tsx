"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Dictionary } from "@/i18n/dictionaries";
import type { Locale } from "@/i18n/config";
import { inPiece, MUSHAF_PAGES, type WordRef } from "@/lib/quran-layout";
import { quranPageAction, recordStudyPositionAction, studyChapterAction } from "@/server/actions/quran";
import type { QuranPageResult, StudyPiece, StudySession } from "@/lib/quran-types";
import { MushafPage } from "./mushaf-page";

type Strings = Dictionary["quran"];
type Surah = { id: number; nameSimple: string; nameArabic: string };
type Reciter = { id: string; name: string };

const fill = (t: string, v: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

/**
 * The Mus-haf reader with self-study (stage Q1). Pages are fetched through a server action (which
 * applies the juz sign-off gate), so the audio keeps playing while the page turns. A piece plays
 * once, then waits: "Repeat" plays it again, "Next" moves on (A165) — unless "play on" is set, when
 * the pieces follow each other. While studying, a tap on an ayah jumps to its piece, the piece
 * playing is highlighted on the page and kept in view, and the controls are one row of icons.
 */
export function QuranReader({
  locale,
  strings,
  initial,
  surahs,
  reciters,
  initialSurah,
  initialReciter,
  admin,
}: {
  locale: Locale;
  strings: Strings;
  initial: QuranPageResult;
  surahs: Surah[];
  reciters: Reciter[];
  initialSurah: number | null;
  initialReciter: string | null;
  admin: boolean;
}) {
  const r = strings.reader;
  const s = strings.study;
  const [result, setResult] = useState<QuranPageResult>(initial);
  const [pageNo, setPageNo] = useState(initial.status === "ok" ? initial.view.page : initial.page);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [reciterId, setReciterId] = useState(initialReciter && reciters.some((x) => x.id === initialReciter) ? initialReciter : (reciters[0]?.id ?? ""));
  const [surahId, setSurahId] = useState<number>(initialSurah ?? defaultSurah(initial) ?? 1);
  const [session, setSession] = useState<StudySession | null>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const stopAt = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const loadSeq = useRef(0);
  /** Where to start once the surah file's metadata arrives. */
  const seekTo = useRef<number | null>(null);
  const [continuous, setContinuous] = useState(false);
  // The frame loop and the audio callbacks outlive a render: they read these.
  const sessionRef = useRef<StudySession | null>(null);
  const indexRef = useRef(0);
  const pageRef = useRef(pageNo);
  const continuousRef = useRef(false);
  useEffect(() => {
    sessionRef.current = session;
    indexRef.current = index;
    pageRef.current = pageNo;
    continuousRef.current = continuous;
  });

  const piece: StudyPiece | null = session ? (session.pieces[index] ?? null) : null;

  const loadPage = useCallback(
    async (n: number) => {
      if (n < 1 || n > MUSHAF_PAGES) return;
      const seq = ++loadSeq.current;
      setLoading(true);
      setFailed(false);
      setPageNo(n);
      const res = await quranPageAction(n).catch(() => null);
      if (seq !== loadSeq.current) return;
      setLoading(false);
      if (!res || res.status !== "ok" || !res.data) {
        setFailed(true);
        return;
      }
      setResult(res.data);
      const url = new URL(window.location.href);
      url.pathname = `/${locale}/quran/page/${n}`;
      window.history.replaceState(null, "", url);
    },
    [locale],
  );

  // Keyboard: arrows turn pages (the Mus-haf reads right to left: ← is the next page).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "ArrowLeft") void loadPage(pageNo + 1);
      if (e.key === "ArrowRight") void loadPage(pageNo - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [loadPage, pageNo]);

  const stopWatch = () => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
  };

  /** Stops exactly at the piece's end (polled every frame: timeupdate is too coarse). */
  const watch = () => {
    stopWatch();
    const tick = () => {
      const a = audio.current;
      if (!a) return;
      if (stopAt.current !== null && a.currentTime >= stopAt.current) {
        stopAt.current = null;
        if (pieceEnded()) return;
        a.pause();
        setPlaying(false);
        setNote(s.waiting);
        return;
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };

  useEffect(() => () => stopWatch(), []);

  /** A piece finished: with "play on", go to the next one (true), or stop at the surah's end. */
  const pieceEnded = (): boolean => {
    const sess = sessionRef.current;
    if (!continuousRef.current || !sess) return false;
    const next = indexRef.current + 1;
    if (next >= sess.pieces.length) {
      audio.current?.pause();
      setPlaying(false);
      setNote(s.ended);
      return true;
    }
    playPiece(sess, next);
    return true;
  };

  /** Plays piece `i`. Called from a tap, so play() starts inside the user's gesture. */
  const playPiece = (sess: StudySession, i: number) => {
    const p = sess.pieces[i];
    const a = audio.current;
    if (!p || !a) return;
    setIndex(i);
    indexRef.current = i;
    setNote(null);
    if (p.page !== null && p.page !== pageRef.current) void loadPage(p.page);
    if (!p.open) {
      a.pause();
      setPlaying(false);
      setNote(s.pieceClosed);
      return;
    }
    if (!p.audio) {
      a.pause();
      setPlaying(false);
      setNote(s.noAudio);
      return;
    }
    void recordStudyPositionAction({ reciterId: sess.reciter.id, chapter: sess.chapter.id, ordinal: p.ordinal });
    const src = new URL(p.audio.url, window.location.origin).href;
    if (p.audio.kind === "qf") {
      const start = p.audio.startMs / 1000;
      stopAt.current = p.audio.endMs / 1000;
      // Playing on into the piece that starts where this one ended: no seek, no gap.
      if (a.src === src && !a.paused && Math.abs(a.currentTime - start) < 0.25) {
        setPlaying(true);
        watch();
        return;
      }
      if (a.src !== src) {
        setNote(s.loading);
        seekTo.current = start;
        a.src = src;
        a.addEventListener(
          "loadedmetadata",
          () => {
            // The latest piece asked for while the file was loading, not the first one.
            if (seekTo.current !== null) a.currentTime = seekTo.current;
            seekTo.current = null;
          },
          { once: true },
        );
      } else if (a.readyState < HTMLMediaElement.HAVE_METADATA) seekTo.current = start;
      else a.currentTime = start;
    } else {
      stopAt.current = null;
      a.src = src;
    }
    a.play().then(
      () => {
        setPlaying(true);
        setNote(null);
        watch();
      },
      () => {
        setPlaying(false);
        setNote(s.audioFailed);
      },
    );
  };

  /** Opens a surah for study and plays from its saved place, or from the piece holding `at`. */
  const start = async (chapter: number = surahId, at?: WordRef) => {
    if (!reciterId) return;
    // Unlock audio inside the tap, before the network round trip.
    const a = audio.current;
    if (a && !a.src) {
      a.muted = true;
      void a.play().catch(() => undefined);
      a.pause();
      a.muted = false;
    }
    setNote(s.loading);
    const res = await studyChapterAction({ reciterId, chapter }).catch(() => null);
    if (!res || res.status !== "ok" || !res.data) {
      setNote(s.audioFailed);
      return;
    }
    const sess = res.data;
    setSession(sess);
    sessionRef.current = sess;
    setSurahId(chapter);
    if (sess.pieces.length === 0) {
      setNote(s.noPieces);
      return;
    }
    const tapped = at ? sess.pieces.findIndex((p) => inPiece(at, p.start, p.end)) : -1;
    const i = tapped >= 0 ? tapped : Math.max(0, Math.min(sess.pieces.length - 1, sess.resume - 1));
    setIndex(i);
    setNote(null);
    playPiece(sess, i);
  };

  const togglePause = () => {
    const a = audio.current;
    if (!a || !session) return;
    if (playing) {
      a.pause();
      stopWatch();
      setPlaying(false);
    } else if (a.src && (stopAt.current === null || a.currentTime < stopAt.current)) {
      void a.play().then(() => {
        setPlaying(true);
        watch();
      });
    } else playPiece(session, index);
  };

  /** A tap on a word while studying: play the piece that holds it (another surah opens first). */
  const jumpTo = (chapter: number, ref: WordRef) => {
    if (!session) return;
    if (chapter !== session.chapter.id) {
      void start(chapter, ref);
      return;
    }
    const i = session.pieces.findIndex((p) => inPiece(ref, p.start, p.end));
    if (i >= 0) playPiece(session, i);
  };

  // Keep the piece playing in view: scroll its first word to the middle when it is off screen.
  useEffect(() => {
    if (!session) return;
    const id = requestAnimationFrame(() => {
      const w = document.querySelector(".quran-reader .mushaf-word.is-current");
      if (!w) return;
      const r = w.getBoundingClientRect();
      const bar = document.querySelector(".quran-player")?.getBoundingClientRect().top ?? window.innerHeight;
      if (r.top < 80 || r.bottom > bar - 8) w.scrollIntoView({ block: "center", behavior: "smooth" });
    });
    return () => cancelAnimationFrame(id);
  }, [session, index, result]);

  const close = () => {
    audio.current?.pause();
    stopWatch();
    setSession(null);
    setPlaying(false);
    setNote(null);
  };

  const view = result.status === "ok" ? result.view : null;

  return (
    <div className="quran-reader">
      <div className="quran-toolbar">
        <button type="button" className="button button-secondary button-sm" onClick={() => void loadPage(pageNo - 1)} disabled={pageNo <= 1 || loading}>
          {locale === "ar" ? "›" : "‹"} {r.prev}
        </button>
        <form
          className="quran-goto"
          onSubmit={(e) => {
            e.preventDefault();
            const n = Number(new FormData(e.currentTarget).get("page"));
            if (Number.isInteger(n)) void loadPage(n);
          }}
        >
          <label>
            <span className="visually-hidden">{r.goTo}</span>
            <input name="page" type="number" min={1} max={MUSHAF_PAGES} defaultValue={pageNo} key={pageNo} inputMode="numeric" />
          </label>
          <span className="muted">/ {MUSHAF_PAGES}</span>
        </form>
        <button type="button" className="button button-secondary button-sm" onClick={() => void loadPage(pageNo + 1)} disabled={pageNo >= MUSHAF_PAGES || loading}>
          {r.next} {locale === "ar" ? "‹" : "›"}
        </button>
        <span className="quran-zoom">
          <button type="button" className="button button-secondary button-sm" aria-label={r.zoomOut} onClick={() => setZoom((z) => Math.max(1, Math.round((z - 0.25) * 100) / 100))} disabled={zoom <= 1}>
            −
          </button>
          <button type="button" className="button button-secondary button-sm" aria-label={r.zoomIn} onClick={() => setZoom((z) => Math.min(3, Math.round((z + 0.25) * 100) / 100))} disabled={zoom >= 3}>
            ＋
          </button>
        </span>
      </div>

      {view ? (
        <p className="quran-meta muted">
          {fill(strings.pageLabel, { page: view.page })} · {view.juzFirst === view.juzLast ? fill(strings.juzLabel, { n: view.juzFirst }) : `${fill(strings.juzLabel, { n: view.juzFirst })}–${view.juzLast}`}
        </p>
      ) : null}
      {view && !view.verified && admin ? <p className="callout callout-warning">{r.adminBanner}</p> : null}
      {loading ? <p className="muted" aria-busy="true">{r.loading}</p> : null}
      {failed ? <p className="message message-error">{r.failed}</p> : null}
      {result.status === "closed" ? <p className="callout">{r.closed}</p> : null}
      {result.status === "missing" ? <p className="callout">{r.missing}</p> : null}

      {view ? (
        <div className={`quran-scroll${loading ? " is-loading" : ""}`}>
          <MushafPage
            data={view}
            zoom={zoom}
            surahHeading={r.surahHeading}
            piece={piece && session ? { chapter: session.chapter.id, start: piece.start, end: piece.end } : null}
            onWordClick={session ? (w) => jumpTo(w.chapter, w.ref) : undefined}
          />
        </div>
      ) : null}
      {session ? <p className="quran-credit muted">{fill(strings.creditReciter, { name: session.reciter.name })}</p> : null}

      {session ? (
        <section className="quran-player" aria-label={s.heading}>
          {note ? (
            <p role="status" aria-live="polite" className="quran-player-note">
              {note}
            </p>
          ) : null}
          <div className="quran-player-row">
            <IconButton label={s.previous} icon="prev" onClick={() => playPiece(session, index - 1)} disabled={index <= 0} />
            <IconButton label={playing ? s.pause : s.play} icon={playing ? "pause" : "play"} onClick={togglePause} primary />
            <IconButton
              label={s.next}
              icon="next"
              disabled={index + 1 >= session.pieces.length}
              onClick={() => playPiece(session, index + 1)}
            />
            <IconButton label={s.repeat} icon="repeat" onClick={() => playPiece(session, index)} />
            <IconButton label={s.continuous} icon="continuous" pressed={continuous} onClick={() => setContinuous((c) => !c)} />
            <span className="quran-player-pos" aria-label={fill(s.piece, { n: index + 1, total: session.pieces.length })}>
              {session.pieces.length ? `${index + 1}/${session.pieces.length}` : "–"}
            </span>
            <IconButton label={s.close} icon="close" onClick={close} />
          </div>
        </section>
      ) : (
        <section className="quran-study card" aria-labelledby="quran-study-heading">
          <h2 id="quran-study-heading" className="card-title">
            {s.heading}
          </h2>
          {reciters.length === 0 ? (
            <p className="muted">{s.noReciters}</p>
          ) : (
            <>
              <div className="quran-study-pick">
                <label>
                  {s.surah}
                  <select value={surahId} onChange={(e) => setSurahId(Number(e.target.value))}>
                    {surahs.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.id}. {x.nameSimple} — {x.nameArabic}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {s.reciter}
                  <select value={reciterId} onChange={(e) => setReciterId(e.target.value)}>
                    {reciters.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className="button button-primary" onClick={() => void start()}>
                  {s.start}
                </button>
              </div>
              <p className="muted">{s.tapHint}</p>
            </>
          )}
          {note ? (
            <p role="status" aria-live="polite" className="message">
              {note}
            </p>
          ) : null}
        </section>
      )}
      <audio ref={audio} preload="none" onEnded={() => (pieceEnded() ? undefined : setPlaying(false))} onError={() => session && setNote(s.audioFailed)} />
    </div>
  );
}

function defaultSurah(r: QuranPageResult): number | null {
  if (r.status !== "ok") return null;
  const first = r.view.lines.find((l) => l.kind === "words");
  if (!first || first.kind !== "words") return null;
  return Number(first.words[0]?.verseKey.split(":")[0]) || null;
}

type IconName = "prev" | "play" | "pause" | "next" | "repeat" | "continuous" | "close";

/** Media controls draw the same in both directions (they are not mirrored for Arabic). */
const ICONS: Record<IconName, React.ReactNode> = {
  prev: <path d="M6 5v14M19 5l-10 7 10 7z" />,
  play: <path d="M7 4.5v15l13-7.5z" />,
  pause: <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />,
  next: <path d="M18 5v14M5 5l10 7-10 7z" />,
  repeat: <path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3" />,
  continuous: <path d="M4 6h11M4 12h7M4 18h7M15 11l6 4-6 4z" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
};

function IconButton({ label, icon, onClick, disabled, primary, pressed }: { label: string; icon: IconName; onClick: () => void; disabled?: boolean; primary?: boolean; pressed?: boolean }) {
  return (
    <button type="button" className={`quran-icon-button${primary ? " is-primary" : ""}`} aria-label={label} title={label} aria-pressed={pressed} onClick={onClick} disabled={disabled}>
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" className={icon === "repeat" || icon === "close" ? undefined : "is-filled"}>
        {ICONS[icon]}
      </svg>
    </button>
  );
}
