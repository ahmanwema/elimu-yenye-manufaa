"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Dictionary } from "@/i18n/dictionaries";
import type { PieceEditor, QuranPageResult } from "@/lib/quran-types";
import { compareRefs, pieceGaps, pieceWindow, type WordRef } from "@/lib/quran-layout";
import {
  addPieceAction,
  copyPiecesAction,
  fillPiecesPerAyahAction,
  finishPieceUploadAction,
  pieceEditorAction,
  quranPageAction,
  removePieceAction,
  reservePieceUploadAction,
  updatePieceTextAction,
} from "@/server/actions/quran";
import { MushafPage } from "./mushaf-page";

type Strings = Dictionary["quranAdmin"]["pieces"];
const fill = (t: string, v: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));
const MIME: Record<string, "audio/mpeg" | "audio/mp4"> = { "audio/mpeg": "audio/mpeg", "audio/mp3": "audio/mpeg", "audio/mp4": "audio/mp4", "audio/x-m4a": "audio/mp4", "audio/m4a": "audio/mp4" };

/**
 * The Super Admin's piece editor for one reciter and surah (stage Q1, A165, A166): tap the last
 * word of the next piece on the page, check the text, add. Upload reciters get one audio file per
 * piece; Quran Foundation reciters are cut by the recitation's word timings, and every piece (and
 * the one being chosen, before it is saved) can be heard from the relayed surah file.
 */
export function QuranPieceEditor({
  strings,
  results,
  surahHeading,
  initial,
  initialPage,
}: {
  strings: Strings;
  results: Dictionary["results"];
  surahHeading: string;
  initial: PieceEditor;
  initialPage: QuranPageResult | null;
}) {
  const [ed, setEd] = useState(initial);
  const [page, setPage] = useState(initialPage);
  const [pageNo, setPageNo] = useState(initialPage?.status === "ok" ? initialPage.view.page : (initial.nextStartPage ?? initial.firstPage ?? 1));
  const [end, setEnd] = useState<WordRef | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [fillBefore, setFillBefore] = useState(true);
  const [copyFrom, setCopyFrom] = useState(initial.others[0]?.id ?? "");
  const isUpload = ed.reciter.source === "UPLOAD";

  // One player for the page: plays [startMs, endMs] of a (relayed) surah file, then stops.
  const audioRef = useRef<HTMLAudioElement>(null);
  const stopAt = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  /** The first play of a surah waits for its file through our relay: say so. */
  const [loading, setLoading] = useState<string | null>(null);
  /** The piece last asked for: a file that finishes loading after "stop" (or another piece) stays silent. */
  const wanted = useRef<string | null>(null);
  const stop = useCallback(() => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
    wanted.current = null;
    audioRef.current?.pause();
    stopAt.current = null;
    setPlaying(null);
    setLoading(null);
  }, []);
  /** Stops exactly at the piece's end (polled every frame: timeupdate is too coarse). */
  const watch = () => {
    const tick = () => {
      const a = audioRef.current;
      if (!a || stopAt.current === null) return;
      if (a.currentTime >= stopAt.current) return stop();
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };
  const playWindow = (key: string, url: string, startMs: number, endMs: number) => {
    const a = audioRef.current;
    if (!a) return;
    if (playing === key || loading === key) return stop();
    const begin = () => {
      if (wanted.current !== key) return;
      setLoading(null);
      a.currentTime = startMs / 1000;
      stopAt.current = endMs / 1000;
      setPlaying(key);
      a.play().then(watch, () => {
        stop();
        setMessage({ text: results.error, error: true });
      });
    };
    stop();
    wanted.current = key;
    setLoading(key);
    if (a.getAttribute("src") !== url) {
      a.src = url;
      a.addEventListener("loadedmetadata", begin, { once: true });
      a.load();
    } else begin();
  };
  useEffect(() => stop, [stop]);

  // On a wide screen the editor is sized to the screen: bring it fully into view on opening.
  const layoutRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (window.matchMedia("(min-width: 960px)").matches) layoutRef.current?.scrollIntoView({ block: "start" });
  }, []);

  // The list scrolls on its own beside the frozen page: show the newest piece when one is added.
  const listRef = useRef<HTMLOListElement>(null);
  const count = useRef(initial.pieces.length);
  useEffect(() => {
    const grew = ed.pieces.length > count.current;
    count.current = ed.pieces.length;
    const l = listRef.current;
    if (grew && l && !ed.nextEnd) l.scrollTo({ top: l.scrollHeight, behavior: "smooth" });
  }, [ed.pieces.length, ed.nextEnd]);
  const ids = { reciterId: ed.reciter.id, chapter: ed.chapter.id };

  const loadPage = useCallback(async (n: number) => {
    const res = await quranPageAction(n).catch(() => null);
    if (res?.status === "ok" && res.data) {
      setPage(res.data);
      setPageNo(n);
    }
  }, []);

  const reload = async () => {
    const res = await pieceEditorAction(ids).catch(() => null);
    if (res?.status === "ok" && res.data) {
      // Show the page where the next piece goes when that moved (a piece added or removed).
      if (res.data.nextStartPage && res.data.nextStartPage !== ed.nextStartPage) void loadPage(res.data.nextStartPage);
      setEd(res.data);
    }
  };

  const run = async (fn: () => Promise<{ status: string; code?: string } | null>, after?: () => void) => {
    setBusy(true);
    setMessage(null);
    const res = await fn().catch(() => null);
    setBusy(false);
    if (!res || res.status !== "ok") {
      setMessage({ text: res && "code" in res && res.code ? results[res.code as keyof typeof results] : results.error, error: true });
      return;
    }
    after?.();
    await reload();
    setMessage({ text: results.done, error: false });
  };

  const copy = async (all: boolean) => {
    const from = copyFrom || ed.others[0]?.id;
    if (!from) return;
    stop();
    setBusy(true);
    setMessage(null);
    const res = await copyPiecesAction({ fromReciterId: from, toReciterId: ed.reciter.id, chapter: all ? undefined : ed.chapter.id }).catch(() => null);
    setBusy(false);
    if (res?.status !== "ok" || !res.data) {
      setMessage({ text: res && "code" in res && res.code ? results[res.code as keyof typeof results] : results.error, error: true });
      return;
    }
    await reload();
    setMessage({ text: fill(strings.copyResult, { copied: res.data.copied.length, skipped: res.data.skipped.length }), error: !res.data.copied.length });
  };

  const add = () =>
    end &&
    run(
      () => addPieceAction({ ...ids, endVerse: end.verse, endWord: end.word, text: text.trim() || undefined, fillBefore: spansAyahs && fillBefore }) as Promise<{ status: string; code?: string }>,
      () => {
        setEnd(null);
        setText("");
      },
    );

  const upload = async (pieceId: string, file: File) => {
    const mimeType = MIME[file.type];
    if (!mimeType || file.size > 2 * 1024 * 1024) {
      setMessage({ text: results.invalid_input, error: true });
      return;
    }
    setBusy(true);
    setMessage({ text: strings.uploading, error: false });
    try {
      const r = await reservePieceUploadAction({ pieceId, mimeType });
      if (r.status !== "ok" || !r.data) throw new Error("reserve");
      const put = await fetch(r.data.uploadUrl, { method: "PUT", headers: { "content-type": mimeType }, body: file });
      if (!put.ok) throw new Error("put");
      const f = await finishPieceUploadAction({ pieceId });
      if (f.status !== "ok") throw new Error("finish");
      await reload();
      setMessage({ text: results.done, error: false });
    } catch {
      setMessage({ text: strings.uploadFailed, error: true });
    } finally {
      setBusy(false);
    }
  };

  const next = ed.nextStart;
  const view = page?.status === "ok" ? page.view : null;
  const validEnd = end && next && compareRefs(end, next) >= 0 && (!ed.nextEnd || compareRefs(end, ed.nextEnd) <= 0);
  const wordsIn = (v: number) => ed.wordsPerVerse[v - 1] ?? 0;
  const lastWord = { verse: ed.chapter.versesCount, word: wordsIn(ed.chapter.versesCount) };
  /** Open places left by removed pieces, keyed by the ordinal of the piece that follows each. */
  const gapBefore = useMemo(() => {
    const m = new Map<number, { start: WordRef; end: WordRef }>();
    const w = (v: number) => ed.wordsPerVerse[v - 1] ?? 0;
    for (const g of pieceGaps(ed.pieces, w, ed.chapter.versesCount)) {
      const after = ed.pieces.find((p) => compareRefs(p.start, g.end) > 0);
      if (after) m.set(after.ordinal, g);
    }
    return m;
  }, [ed.pieces, ed.wordsPerVerse, ed.chapter.versesCount]);
  /** The next piece fills a gap in the middle (not the rest of the surah). */
  const fillingGap = !!(next && ed.nextEnd && compareRefs(ed.nextEnd, lastWord) < 0);
  /** The chosen word is in a later ayah than where the next piece starts. */
  const spansAyahs = !!(validEnd && end && next && end.verse > next.verse);
  /** Where the piece being chosen starts: the next start, or the first word of its ayah (fillBefore). */
  const pendingStart = validEnd && end && next ? (spansAyahs && fillBefore ? { verse: end.verse, word: 1 } : next) : null;
  const timings = useMemo(() => (ed.qf ? new Map(Object.entries(ed.qf.timings).map(([k, v]) => [Number(k), v])) : null), [ed.qf]);
  const pendingWindow = timings && pendingStart && end ? pieceWindow(timings, pendingStart, end, wordsIn) : null;

  return (
    <div className="quran-piece-editor">
      <audio
        ref={audioRef}
        preload="none"
        onEnded={stop}
        onError={() => playing && (stop(), setMessage({ text: results.error, error: true }))}
      />
      <p className="muted">{strings.intro}</p>
      {ed.reciter.source === "QURAN_FOUNDATION" && !ed.hasTimings ? <p className="callout callout-warning">{strings.noTimings}</p> : null}
      {ed.pieces.length === 0 && ed.reciter.source === "QURAN_FOUNDATION" ? <p className="callout">{strings.perAyahDefault}</p> : null}
      {next ? null : <p>{strings.complete}</p>}

      {ed.others.length > 0 ? (
        <details className="card quran-copy" open={ed.pieces.length === 0}>
          <summary>{strings.copyTitle}</summary>
          <p className="muted">{strings.copyNote}</p>
          <div className="quran-add-actions">
            <label>
              {strings.copyFrom}{" "}
              <select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)} disabled={busy}>
                {ed.others.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
            {ed.pieces.length === 0 ? (
              <button type="button" className="button button-primary" onClick={() => void copy(false)} disabled={busy}>
                {strings.copyThis}
              </button>
            ) : null}
            <button type="button" className="button button-secondary" onClick={() => void copy(true)} disabled={busy}>
              {strings.copyAll}
            </button>
          </div>
        </details>
      ) : null}

      <div className="quran-editor-layout" ref={layoutRef}>
        <div className="quran-editor-main">
          <div className="quran-editor-page">
          <div className="quran-toolbar">
            <button type="button" className="button button-secondary button-sm" onClick={() => void loadPage(pageNo - 1)} disabled={pageNo <= 1}>
              {strings.prevPage}
            </button>
            <span className="muted">{pageNo}</span>
            <button type="button" className="button button-secondary button-sm" onClick={() => void loadPage(pageNo + 1)} disabled={pageNo >= 604}>
              {strings.nextPage}
            </button>
          </div>
          {view ? (
            <MushafPage
              data={view}
              surahHeading={surahHeading}
              selectable={next ? ed.chapter.id : -1}
              selected={end ? { chapter: ed.chapter.id, ref: end } : null}
              piece={end && pendingStart ? { chapter: ed.chapter.id, start: pendingStart, end } : null}
              onWordClick={(w) => {
                if (w.chapter !== ed.chapter.id) return;
                setEnd(w.ref);
              }}
            />
          ) : null}
          </div>

          {next ? (
            <div className="card form quran-add-piece">
              <p className="quran-add-next">{fill(strings.nextStart, { verse: next.verse, word: next.word })}</p>
              {fillingGap && ed.nextEnd ? <p className="callout callout-warning">{fill(strings.gapNote, { sv: next.verse, sw: next.word, ev: ed.nextEnd.verse, ew: ed.nextEnd.word })}</p> : null}
              <p>{end ? fill(strings.chosenEnd, { verse: end.verse, word: end.word }) : strings.chooseEnd}</p>
              {spansAyahs && end && next ? (
                <>
                  <label className="row">
                    <input type="checkbox" checked={fillBefore} onChange={(e) => setFillBefore(e.target.checked)} />
                    {strings.fillBefore}
                  </label>
                  {fillBefore ? <p className="muted">{fill(strings.fillBeforeNote, { from: next.verse, to: end.verse - 1, verse: end.verse })}</p> : null}
                </>
              ) : null}
              {ed.qf && pendingWindow ? (
                <button type="button" className="button button-secondary" onClick={() => playWindow("pending", ed.qf!.url, pendingWindow.startMs, pendingWindow.endMs)}>
                  {loading === "pending" ? strings.loadingAudio : playing === "pending" ? strings.stop : strings.listen}
                </button>
              ) : null}
              <label>
                {strings.text}
                <textarea dir="rtl" lang="ar" rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} />
              </label>
              <div className="quran-add-actions">
                <button type="button" className="button button-primary" onClick={() => void add()} disabled={busy || !validEnd}>
                  {busy ? strings.adding : strings.add}
                </button>
                {ed.reciter.source === "QURAN_FOUNDATION" ? (
                  <button type="button" className="button button-secondary" onClick={() => void run(() => fillPiecesPerAyahAction(ids) as Promise<{ status: string; code?: string }>)} disabled={busy || !ed.hasTimings}>
                    {strings.fill}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {message ? (
            <p role="status" aria-live="polite" className={message.error ? "message message-error" : "message"}>
              {message.text}
            </p>
          ) : null}

        </div>

        <div className="quran-editor-side">
          <h2 className="mini-heading">{strings.list}</h2>
          {ed.pieces.length === 0 ? <p className="muted">{strings.none}</p> : null}
          <ol ref={listRef} className="list-reset quran-piece-list">
            {ed.pieces.map((p) => {
              const gap = gapBefore.get(p.ordinal);
              return (
                <Fragment key={p.id ?? p.ordinal}>
                  {gap ? (
                    <li className="quran-piece-gap">
                      <button type="button" className="quran-piece-range" onClick={() => ed.nextStartPage && void loadPage(ed.nextStartPage)}>
                        {fill(strings.gap, { sv: gap.start.verse, sw: gap.start.word, ev: gap.end.verse, ew: gap.end.word })}
                      </button>
                    </li>
                  ) : null}
                  <li className="card">
                <div className="quran-piece-head">
                  <button type="button" className="quran-piece-range" onClick={() => p.page && void loadPage(p.page)}>
                    {fill(strings.range, { n: p.ordinal, sv: p.start.verse, sw: p.start.word, ev: p.end.verse, ew: p.end.word })}
                  </button>
                  {p.audio?.kind === "qf" ? (
                    <button type="button" className="button button-secondary button-sm" aria-label={fill(strings.playPiece, { n: p.ordinal })} onClick={() => p.audio?.kind === "qf" && playWindow(`p${p.ordinal}`, p.audio.url, p.audio.startMs, p.audio.endMs)}>
                      {loading === `p${p.ordinal}` ? strings.loadingAudio : playing === `p${p.ordinal}` ? strings.stop : strings.play}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="button button-secondary button-sm"
                    aria-label={fill(strings.removePiece, { n: p.ordinal })}
                    disabled={busy || !p.id}
                    onClick={() => {
                      if (!p.id || !window.confirm(fill(strings.removeConfirm, { n: p.ordinal }))) return;
                      stop();
                      void run(() => removePieceAction({ pieceId: p.id }) as Promise<{ status: string; code?: string }>);
                    }}
                  >
                    {strings.remove}
                  </button>
                </div>
                <PieceText id={p.id!} initial={p.text} label={strings.text} save={strings.saveText} disabled={busy} onSave={(t) => run(() => updatePieceTextAction({ pieceId: p.id, text: t }) as Promise<{ status: string; code?: string }>)} />
                {isUpload ? (
                  <div className="row">
                    <span className={`badge ${p.uploaded ? "badge-success" : "badge-warning"}`}>{p.uploaded ? strings.audioOk : strings.audioMissing}</span>
                    {p.audio ? <audio controls preload="none" src={p.audio.url} /> : null}
                    <label className="button button-secondary button-sm">
                      {strings.upload}
                      <input
                        type="file"
                        accept="audio/mpeg,audio/mp4,.mp3,.m4a"
                        className="visually-hidden"
                        disabled={busy}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f && p.id) void upload(p.id, f);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                ) : null}
                  </li>
                </Fragment>
              );
            })}
          </ol>
        </div>
      </div>
    </div>
  );
}

function PieceText({ id, initial, label, save, disabled, onSave }: { id: string; initial: string; label: string; save: string; disabled: boolean; onSave: (t: string) => void }) {
  const [t, setT] = useState(initial);
  return (
    <div className="form-inline">
      <label className="visually-hidden" htmlFor={`pt-${id}`}>
        {label}
      </label>
      <textarea id={`pt-${id}`} dir="rtl" lang="ar" rows={2} value={t} onChange={(e) => setT(e.target.value)} maxLength={4000} />
      {t.trim() && t !== initial ? (
        <button type="button" className="button button-secondary button-sm" onClick={() => onSave(t.trim())} disabled={disabled}>
          {save}
        </button>
      ) : null}
    </div>
  );
}
