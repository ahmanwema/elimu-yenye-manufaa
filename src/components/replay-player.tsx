"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isInk, pageAfter, pageBindings, type BoardTool } from "@/lib/board-pages";
import { tracePath } from "@/lib/smooth-stroke";

/**
 * Lesson replay (media plan M6b, A160): the board redraws itself in time with the lesson audio,
 * like a video, but built from the stored strokes and the audio pieces, so it stays light on a
 * phone. Without audio (lesson not recorded) the board still replays on its own clock.
 */

type Tool = BoardTool;
export type ReplayStroke = { seq: number; page: number; tool: Tool; color: string | null; width: number | null; points: [number, number][]; atMs: number; drawMs: number; materialPageId: string | null };
export type ReplayMaterialPage = { id: string; pageNo: number; width: number; height: number; title: string; pageCount: number };
export type ReplayPiece = { seq: number; startMs: number; durationMs: number; url: string; mimeType: string };
export type ReplayLabels = { play: string; pause: string; page: string; prevPage: string; nextPage: string; noAudio: string; empty: string };

// A stroke is drawn over the time it took to write (drawMs), finishing when the server received
// it, so the writing keeps pace with the voice. Older strokes without that time take 0.4 s.
const DRAW_MS = 400;
const drawTime = (s: ReplayStroke) => (s.drawMs > 0 ? s.drawMs : DRAW_MS);
const COLOR = "#13203a";

function fmt(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export function ReplayPlayer({
  sessionId,
  materialPages,
  pieces,
  strokes,
  durationMs,
  hasAudio,
  labels,
}: {
  sessionId: string;
  /** Pages of prepared books or notes the lesson showed (A163); drawn under the ink. */
  materialPages: ReplayMaterialPage[];
  pieces: ReplayPiece[];
  strokes: ReplayStroke[];
  durationMs: number;
  hasAudio: boolean;
  labels: ReplayLabels;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // One audio element per piece, created ahead of time so the next piece is already loaded when
  // the current one ends (a piece is a separate file; loading it on demand paused the replay).
  const audios = useRef(new Map<number, HTMLAudioElement>());
  const endedRef = useRef<() => void>(() => {});
  const audioFor = useCallback(
    (i: number) => {
      if (!pieces[i]) return null;
      let a = audios.current.get(i);
      if (!a) {
        a = new Audio();
        a.preload = "auto";
        a.src = pieces[i].url;
        a.onended = () => endedRef.current();
        audios.current.set(i, a);
      }
      return a;
    },
    [pieces],
  );
  useEffect(() => {
    audioFor(0); // the first piece loads while the page is shown
    const all = audios.current;
    return () => {
      all.forEach((a) => {
        a.pause();
        a.src = "";
      });
      all.clear();
    };
  }, [audioFor]);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const tRef = useRef(0);
  const piece = useRef(-1);
  const clock = useRef({ wall: 0, t: 0 });
  const raf = useRef<number | null>(null);
  // The animation loop schedules itself through this ref (always the latest tick).
  const tickRef = useRef<() => void>(() => {});
  const loop = () => {
    raf.current = requestAnimationFrame(() => tickRef.current());
  };

  // Page changes in time: [when, page shown from then on]. A PAGE row (the teacher tapped "+" or
  // an earlier page) or an old CLEAR moves the board; the first entry is the start.
  const pageChanges: [number, number][] = [[0, 1]];
  for (const s of strokes) {
    const next = pageAfter(s);
    if (next !== pageChanges[pageChanges.length - 1][1]) pageChanges.push([s.tool === "CLEAR" ? s.atMs + 1 : s.atMs, next]);
  }
  const bindings = pageBindings(strokes);
  const materials = new Map(materialPages.map((m) => [m.id, m]));
  const changeAt = (ms: number) => pageChanges.filter(([at]) => at <= ms).length - 1;

  const draw = useCallback(
    (ms: number) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      const W = canvas.width;
      const H = canvas.height;
      ctx.clearRect(0, 0, W, H);
      // The page shown at this moment, and the ink on it so far.
      let shown = 1;
      for (const s of strokes) {
        if (!isInk(s) && s.atMs <= ms) shown = pageAfter(s);
      }
      for (const s of strokes) {
        const d = drawTime(s);
        if (s.atMs - d > ms) continue;
        if (!isInk(s) || s.page !== shown || s.points.length === 0) continue;
        const share = Math.min(1, Math.max(0, (ms - (s.atMs - d)) / d));
        const pts = s.points.slice(0, Math.max(1, Math.ceil(s.points.length * share)));
        ctx.save();
        ctx.globalCompositeOperation = s.tool === "ERASER" ? "destination-out" : "source-over";
        ctx.strokeStyle = s.color ?? COLOR;
        ctx.fillStyle = s.color ?? COLOR;
        ctx.lineWidth = Math.max(1, (s.width ?? 0.004) * W);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        if (pts.length === 1) {
          ctx.arc(pts[0][0] * W, pts[0][1] * H, ctx.lineWidth / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          tracePath(ctx, pts, W, H); // smoothed (A170): the stored points are unchanged
          ctx.stroke();
        }
        ctx.restore();
      }
    },
    [strokes],
  );

  useEffect(() => {
    const sheet = sheetRef.current;
    const canvas = canvasRef.current;
    if (!sheet || !canvas) return;
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(sheet.clientWidth * dpr));
      canvas.height = Math.max(1, Math.round(sheet.clientHeight * dpr));
      draw(tRef.current);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(sheet);
    resize();
    return () => observer.disconnect();
  }, [draw]);

  const pieceAt = useCallback((ms: number) => pieces.findIndex((p) => ms >= p.startMs && ms < p.startMs + Math.max(1, p.durationMs)), [pieces]);

  const show = useCallback(
    (ms: number) => {
      tRef.current = ms;
      setT(ms);
      draw(ms);
    },
    [draw],
  );

  const stopAudio = () => {
    if (piece.current >= 0) audios.current.get(piece.current)?.pause();
    piece.current = -1;
  };

  const tick = useCallback(() => {
    raf.current = null;
    const a = piece.current >= 0 ? audios.current.get(piece.current) : undefined;
    let now: number;
    if (a && !a.paused) now = pieces[piece.current].startMs + a.currentTime * 1000;
    else now = clock.current.t + (performance.now() - clock.current.wall);
    const idx = pieceAt(now);
    if (idx >= 0 && idx !== piece.current) {
      a?.pause();
      const next = audioFor(idx);
      if (next) {
        piece.current = idx;
        next.currentTime = Math.max(0, (now - pieces[idx].startMs) / 1000);
        void next.play().catch(() => setPlaying(false));
        audioFor(idx + 1); // start loading the piece after this one
      }
    }
    if (now >= durationMs) {
      stopAudio();
      show(durationMs);
      setPlaying(false);
      return;
    }
    show(now);
    loop();
  }, [audioFor, durationMs, pieceAt, pieces, show]);
  useEffect(() => {
    tickRef.current = tick;
  }, [tick]);

  const play = () => {
    const from = tRef.current >= durationMs ? 0 : tRef.current;
    clock.current = { wall: performance.now(), t: from };
    piece.current = -1;
    setPlaying(true);
    if (raf.current === null) loop();
  };
  const pause = () => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
    stopAudio();
    setPlaying(false);
  };
  const seek = (ms: number) => {
    const wasPlaying = playing;
    pause();
    show(Math.min(durationMs, Math.max(0, ms)));
    if (wasPlaying) play();
  };

  // A piece ended: keep the clock running from its end (a gap, then the next piece).
  useEffect(() => {
    endedRef.current = () => {
      const p = pieces[piece.current];
      if (p) clock.current = { wall: performance.now(), t: p.startMs + p.durationMs };
      piece.current = -1;
    };
  }, [pieces]);

  useEffect(() => () => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
  }, []);

  if (strokes.length === 0 && !hasAudio) return <p className="empty-state">{labels.empty}</p>;
  const change = changeAt(t);
  const page = pageChanges[change][1];
  const shownMaterial = bindings.get(page) ? (materials.get(bindings.get(page)!) ?? null) : null;
  const aspect = shownMaterial ? shownMaterial.width / shownMaterial.height : 16 / 9;

  return (
    <div className="live-board replay">
      <div ref={wrapRef} className={shownMaterial ? "board-canvas-wrap board-scroll" : "board-canvas-wrap"}>
        <div ref={sheetRef} className="board-sheet" style={{ aspectRatio: String(aspect) }}>
          {shownMaterial ? (
            // A private page picture, authorized on every load: the image optimizer must not fetch or cache it.
            // eslint-disable-next-line @next/next/no-img-element
            <img className="board-sheet-picture" src={`/api/lesson-pages/${shownMaterial.id}?s=${sessionId}`} alt={`${shownMaterial.title} ${shownMaterial.pageNo}`} draggable={false} />
          ) : null}
          <canvas ref={canvasRef} className={shownMaterial ? "board-canvas can-scroll" : "board-canvas"} />
        </div>
      </div>
      <div className="board-toolbar row">
        <button type="button" className="button button-primary button-sm" onClick={playing ? pause : play}>
          {playing ? labels.pause : labels.play}
        </button>
        <span className="muted">
          {fmt(t)} / {fmt(durationMs)}
        </span>
        <button type="button" className="button button-secondary button-sm" disabled={change <= 0} onClick={() => seek(pageChanges[change - 1]?.[0] ?? 0)}>
          {labels.prevPage}
        </button>
        <span className="muted">
          {labels.page.replace("{page}", String(page))}
          {shownMaterial ? ` · ${shownMaterial.title} ${shownMaterial.pageNo}/${shownMaterial.pageCount}` : ""}
        </span>
        <button type="button" className="button button-secondary button-sm" disabled={change >= pageChanges.length - 1} onClick={() => seek(pageChanges[change + 1]?.[0] ?? durationMs)}>
          {labels.nextPage}
        </button>
      </div>
      <input type="range" className="replay-scrub" min={0} max={Math.max(1, durationMs)} step={250} value={t} onChange={(e) => seek(Number(e.target.value))} aria-label={labels.play} />
      {!hasAudio ? <p className="muted">{labels.noAudio}</p> : null}
    </div>
  );
}
