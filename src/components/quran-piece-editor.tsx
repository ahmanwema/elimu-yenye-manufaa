"use client";

import { useCallback, useState } from "react";
import type { Dictionary } from "@/i18n/dictionaries";
import type { PieceEditor, QuranPageResult } from "@/lib/quran-types";
import { compareRefs, type WordRef } from "@/lib/quran-layout";
import {
  addPieceAction,
  fillPiecesPerAyahAction,
  finishPieceUploadAction,
  pieceEditorAction,
  quranPageAction,
  removeLastPieceAction,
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
 * piece; Quran Foundation reciters are cut by the recitation's word timings.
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
  const isUpload = ed.reciter.source === "UPLOAD";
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
    if (res?.status === "ok" && res.data) setEd(res.data);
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

  const add = () =>
    end &&
    run(
      () => addPieceAction({ ...ids, endVerse: end.verse, endWord: end.word, text: text.trim() || undefined }) as Promise<{ status: string; code?: string }>,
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
  const validEnd = end && next && compareRefs(end, next) >= 0;

  return (
    <div className="quran-piece-editor">
      <p className="muted">{strings.intro}</p>
      {ed.reciter.source === "QURAN_FOUNDATION" && !ed.hasTimings ? <p className="callout callout-warning">{strings.noTimings}</p> : null}
      {ed.pieces.length === 0 && ed.reciter.source === "QURAN_FOUNDATION" ? <p className="callout">{strings.perAyahDefault}</p> : null}
      <p>{next ? fill(strings.nextStart, { verse: next.verse, word: next.word }) : strings.complete}</p>

      <div className="quran-editor-layout">
        <div>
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
              piece={end && next ? { chapter: ed.chapter.id, start: next, end } : null}
              onWordClick={(w) => {
                if (w.chapter !== ed.chapter.id) return;
                setEnd(w.ref);
              }}
            />
          ) : null}
        </div>

        <div className="quran-editor-side">
          {next ? (
            <div className="card form">
              <p>{end ? fill(strings.chosenEnd, { verse: end.verse, word: end.word }) : strings.chooseEnd}</p>
              <label>
                {strings.text}
                <textarea dir="rtl" lang="ar" rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} />
              </label>
              <button type="button" className="button button-primary" onClick={() => void add()} disabled={busy || !validEnd}>
                {busy ? strings.adding : strings.add}
              </button>
              {ed.reciter.source === "QURAN_FOUNDATION" ? (
                <button type="button" className="button button-secondary" onClick={() => void run(() => fillPiecesPerAyahAction(ids) as Promise<{ status: string; code?: string }>)} disabled={busy || !ed.hasTimings}>
                  {strings.fill}
                </button>
              ) : null}
            </div>
          ) : null}
          {message ? (
            <p role="status" aria-live="polite" className={message.error ? "message message-error" : "message"}>
              {message.text}
            </p>
          ) : null}

          <h2 className="mini-heading">{strings.list}</h2>
          {ed.pieces.length === 0 ? <p className="muted">{strings.none}</p> : null}
          <ol className="list-reset quran-piece-list">
            {ed.pieces.map((p) => (
              <li key={p.id ?? p.ordinal} className="card">
                <button type="button" className="quran-piece-range" onClick={() => p.page && void loadPage(p.page)}>
                  {fill(strings.range, { n: p.ordinal, sv: p.start.verse, sw: p.start.word, ev: p.end.verse, ew: p.end.word })}
                </button>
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
            ))}
          </ol>
          {ed.pieces.length > 0 ? (
            <button type="button" className="button button-secondary" onClick={() => void run(() => removeLastPieceAction(ids) as Promise<{ status: string; code?: string }>)} disabled={busy}>
              {strings.removeLast}
            </button>
          ) : null}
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
