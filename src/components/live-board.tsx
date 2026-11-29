"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { boardPages, isInk, type BoardTool } from "@/lib/board-pages";
import { serverNow, syncServerClock } from "@/lib/server-clock";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";
import { whiteboardStoreAction, whiteboardStrokesAction } from "@/server/actions/live-class";

/**
 * The live teaching board (media plan M3; A118, A154).
 *
 * - Drawing: pointer events (mouse, finger, pen), coordinates normalised to 0..1 of a 16:9 board
 *   so every screen shows the same picture.
 * - Live: while a stroke is drawn its points go out in numbered chunks on the PRIVATE Realtime
 *   channel "wb:<session>" (Realtime Authorization: app.live_whiteboard_access). Chunks are drawn in
 *   chunk order, so out-of-order delivery (seen in the pilot) cannot scramble a line.
 * - Stored: each finished stroke is stored by the server, which gives it its board position (seq)
 *   and page, and refuses it from a device that may not write. A late or reconnecting participant
 *   loads the stored board; every participant re-syncs regularly, and falls back to polling if
 *   Realtime is unavailable.
 * - Live strokes from anyone not in `writers` (e.g. a student whose permission was withdrawn)
 *   are ignored.
 * - Pages (owner request 2026-11-29): the big board on one side, a strip of every page beside it.
 *   A teacher opens a fresh page with "+" (the full one stays as it was) or taps an earlier page to
 *   bring it back; the whole class follows. A page move is a PAGE row in board order.
 */

type Pt = [number, number];
type Tool = BoardTool;
type Stroke = {
  strokeId: string;
  author: string;
  tool: Tool;
  /** The page it is on (for PAGE: the page it moves the board to). */
  page: number;
  color: string | null;
  width: number | null;
  chunks: Map<number, Pt[]>;
  seq?: number;
  arrival: number;
};
type StoredStroke = { seq: number; page: number; strokeId: string; authorProfileId: string; tool: Tool; color: string | null; width: number | null; points: Pt[] };
type Msg =
  | { k: "pt"; id: string; a: string; t: Tool; c: string | null; w: number | null; i: number; p: Pt[]; g?: number }
  | { k: "stored"; id: string; seq: number; g?: number };

export type BoardLabels = { pen: string; eraser: string; newPage: string; pages: string; page: string; offline: string; fullscreen: string };

const COLORS = ["#13203a", "#1d4ed8", "#b91c1c", "#047857"];
const WIDTH = 0.004;
const ERASER_WIDTH = 0.03;
const CHUNK_MS = 60;
const MIN_STEP = 0.0015;
const MAX_POINTS = 1900;
const RESYNC_MS = 15_000;
const POLL_MS = 3_000;
const THUMB_MS = 400; // the strip follows a line being drawn a few times a second, not every frame
const THUMB_W = 160;
const THUMB_H = 90;

/** Board order: stored strokes by seq, then strokes still in flight by arrival. */
function ordered(strokes: Iterable<Stroke>) {
  return [...strokes].sort((a, b) => {
    if (a.seq !== undefined && b.seq !== undefined) return a.seq - b.seq;
    if (a.seq !== undefined) return -1;
    if (b.seq !== undefined) return 1;
    return a.arrival - b.arrival;
  });
}

function drawInk(ctx: CanvasRenderingContext2D, W: number, H: number, list: Stroke[]) {
  ctx.clearRect(0, 0, W, H);
  for (const s of list) {
    const pts = [...s.chunks.entries()].sort((a, b) => a[0] - b[0]).flatMap(([, p]) => p);
    if (pts.length === 0) continue;
    ctx.save();
    ctx.globalCompositeOperation = s.tool === "ERASER" ? "destination-out" : "source-over";
    ctx.strokeStyle = s.color ?? COLORS[0];
    ctx.fillStyle = s.color ?? COLORS[0];
    ctx.lineWidth = Math.max(1, (s.width ?? WIDTH) * W);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    if (pts.length === 1) {
      ctx.arc(pts[0][0] * W, pts[0][1] * H, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(pts[0][0] * W, pts[0][1] * H);
      for (const [x, y] of pts.slice(1)) ctx.lineTo(x * W, y * H);
      ctx.stroke();
    }
    ctx.restore();
  }
}

export function LiveBoard({
  sessionId,
  connectionId,
  myProfileId,
  canWrite,
  canTurnPages,
  writers,
  labels,
}: {
  sessionId: string;
  connectionId: string | null;
  myProfileId: string;
  canWrite: boolean;
  /** Teaching roles: "+" and tapping a page move the whole class. */
  canTurnPages: boolean;
  writers: string[];
  labels: BoardLabels;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const thumbs = useRef(new Map<number, HTMLCanvasElement>());
  const thumbAt = useRef(0);
  const thumbsAll = useRef(true);
  const strokes = useRef(new Map<string, Stroke>());
  const arrivals = useRef(0);
  const lastSeq = useRef(0);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const writersRef = useRef(new Set(writers));
  const drawing = useRef<{ id: string; points: Pt[]; sent: number; chunk: number; timer: ReturnType<typeof setInterval> | null; began: number } | null>(null);
  const frame = useRef<number | null>(null);
  const [tool, setTool] = useState<"PEN" | "ERASER">("PEN");
  const [color, setColor] = useState(COLORS[0]);
  const [online, setOnline] = useState(true);
  const [rtStatus, setRtStatus] = useState("connecting");
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const pageRef = useRef({ current: 1, count: 1 });
  const toolRef = useRef({ tool, color });
  const renderRef = useRef<() => void>(() => {});

  useEffect(() => {
    writersRef.current = new Set(writers);
  }, [writers]);
  useEffect(() => {
    toolRef.current = { tool, color };
  }, [tool, color]);

  // --- Rendering -----------------------------------------------------------------------------
  const render = useCallback(() => {
    frame.current = null;
    const all = ordered(strokes.current.values());
    const { current, count } = boardPages(all);
    pageRef.current = { current, count };
    setPage(current);
    setPageCount(count);
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) drawInk(ctx, canvas.width, canvas.height, all.filter((s) => isInk(s) && s.page === current));
    // The page strip: every page when something besides the line being drawn changed; while a
    // line is being drawn, only its page, a few times a second.
    const now = performance.now();
    const every = thumbsAll.current;
    if (!every && now - thumbAt.current < THUMB_MS) {
      if (frame.current === null) frame.current = requestAnimationFrame(() => renderRef.current());
      return;
    }
    thumbAt.current = now;
    thumbsAll.current = false;
    for (const [n, thumb] of thumbs.current) {
      if (!every && n !== current) continue;
      const tctx = thumb.getContext("2d");
      if (tctx) drawInk(tctx, thumb.width, thumb.height, all.filter((s) => isInk(s) && s.page === n));
    }
  }, []);
  useEffect(() => {
    renderRef.current = render;
  }, [render]);

  const schedule = useCallback(
    (allPages = false) => {
      if (allPages) thumbsAll.current = true;
      if (frame.current === null) frame.current = requestAnimationFrame(render);
    },
    [render],
  );

  // --- Merging stored and live strokes --------------------------------------------------------
  const mergeStored = useCallback(
    (rows: StoredStroke[]) => {
      for (const r of rows) {
        const existing = strokes.current.get(r.strokeId);
        strokes.current.set(r.strokeId, {
          strokeId: r.strokeId,
          author: r.authorProfileId,
          tool: r.tool,
          page: r.page,
          color: r.color,
          width: r.width,
          chunks: new Map([[0, r.points]]),
          seq: r.seq,
          arrival: existing?.arrival ?? arrivals.current++,
        });
        if (r.seq > lastSeq.current) lastSeq.current = r.seq;
      }
      schedule(true);
    },
    [schedule],
  );

  const catchUp = useCallback(
    async (initial = false) => {
      const result = await whiteboardStrokesAction(sessionId, initial ? undefined : lastSeq.current);
      if (result.status === "ok" && result.data) mergeStored(result.data as StoredStroke[]);
    },
    [mergeStored, sessionId],
  );

  const onMessage = useCallback(
    (msg: Msg) => {
      if (msg.k === "pt") {
        if (!writersRef.current.has(msg.a)) return; // no longer allowed to write: ignore
        let s = strokes.current.get(msg.id);
        if (!s) {
          s = { strokeId: msg.id, author: msg.a, tool: msg.t, page: msg.g ?? pageRef.current.current, color: msg.c, width: msg.w, chunks: new Map(), arrival: arrivals.current++ };
          strokes.current.set(msg.id, s);
        }
        if (s.seq === undefined) s.chunks.set(msg.i, msg.p);
        schedule(msg.t === "PAGE");
      } else if (msg.k === "stored") {
        const s = strokes.current.get(msg.id);
        // A position we have not seen everything before: fetch what is missing from the server.
        if (msg.seq > lastSeq.current + 1 || !s) void catchUp();
        else {
          s.seq = msg.seq;
          if (msg.g !== undefined) s.page = msg.g;
          lastSeq.current = Math.max(lastSeq.current, msg.seq);
          schedule(true);
        }
      }
    },
    [catchUp, schedule],
  );

  // A writer measures the server clock up front, so its first stroke already has a good time.
  useEffect(() => {
    if (canWrite) void syncServerClock();
  }, [canWrite]);

  // --- Channel, initial load, re-sync ---------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    let poll: ReturnType<typeof setInterval> | null = null;
    const supabase = createSupabaseBrowserClient();
    void (async () => {
      await catchUp(true);
      if (cancelled) return;
      // A private channel is authorized with the person's own access token (Realtime
      // Authorization); hand it over explicitly rather than relying on the client to find it.
      const { data } = await supabase.auth.getSession();
      await supabase.realtime.setAuth(data.session?.access_token ?? null);
      const channel = supabase.channel(`wb:${sessionId}`, { config: { private: true, broadcast: { self: false, ack: false } } });
      channel.on("broadcast", { event: "wb" }, ({ payload }) => onMessage(payload as Msg));
      channel.subscribe((status) => {
        setRtStatus(status);
        if (status === "SUBSCRIBED") {
          setOnline(true);
          if (poll) clearInterval(poll);
          poll = null;
          void catchUp(); // anything drawn while we were away
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          setOnline(false);
          // Without Realtime the board still follows the teacher, a little later.
          if (!poll) poll = setInterval(() => void catchUp(), POLL_MS);
        }
      });
      channelRef.current = channel;
    })();
    const resync = setInterval(() => void catchUp(), RESYNC_MS);
    return () => {
      cancelled = true;
      clearInterval(resync);
      if (poll) clearInterval(poll);
      if (channelRef.current) void supabase.removeChannel(channelRef.current);
      channelRef.current = null;
    };
  }, [catchUp, onMessage, sessionId]);

  // --- Size -----------------------------------------------------------------------------------
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = wrap.clientWidth;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(((w * 9) / 16) * dpr);
      canvas.style.height = `${(w * 9) / 16}px`;
      schedule();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(wrap);
    resize();
    return () => observer.disconnect();
  }, [schedule]);

  // --- Drawing --------------------------------------------------------------------------------
  const send = useCallback((msg: Msg) => {
    void channelRef.current?.send({ type: "broadcast", event: "wb", payload: msg });
  }, []);

  const flush = useCallback(() => {
    const d = drawing.current;
    if (!d || d.sent >= d.points.length) return;
    const s = strokes.current.get(d.id);
    if (!s) return;
    const part = d.points.slice(d.sent);
    d.sent = d.points.length;
    send({ k: "pt", id: d.id, a: myProfileId, t: s.tool, c: s.color, w: s.width, i: d.chunk++, p: part, g: s.page });
  }, [myProfileId, send]);

  const store = useCallback(
    async (s: Stroke, points: Pt[], drawnMs = 0, finishedAt?: number) => {
      if (!connectionId) return;
      const result = await whiteboardStoreAction(
        s.tool === "PAGE"
          ? { connectionId, strokeId: s.strokeId, tool: "PAGE", page: s.page, points: [] }
          : { connectionId, strokeId: s.strokeId, tool: s.tool, color: s.color ?? undefined, width: s.width ?? undefined, points, drawnMs: Math.min(120_000, Math.max(0, Math.round(drawnMs))), finishedAt },
      );
      if (result.status === "ok" && result.data) {
        s.seq = result.data.seq;
        s.page = result.data.page; // the server decides the page
        if (result.data.seq > lastSeq.current + 1) void catchUp();
        lastSeq.current = Math.max(lastSeq.current, result.data.seq);
        send({ k: "stored", id: s.strokeId, seq: result.data.seq, g: result.data.page });
        schedule(true);
      } else {
        // Refused (e.g. permission withdrawn): the stroke does not stay on the board.
        strokes.current.delete(s.strokeId);
        schedule(true);
      }
    },
    [catchUp, connectionId, schedule, send],
  );

  const finish = useCallback(() => {
    const d = drawing.current;
    if (!d) return;
    if (d.timer) clearInterval(d.timer);
    flush();
    drawing.current = null;
    const s = strokes.current.get(d.id);
    if (s) void store(s, d.points, performance.now() - d.began, serverNow());
  }, [flush, store]);

  const point = (e: React.PointerEvent<HTMLCanvasElement>): Pt => {
    const r = e.currentTarget.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };

  const begin = (start: Pt) => {
    const id = crypto.randomUUID();
    const { tool: t, color: c } = toolRef.current;
    const s: Stroke = {
      strokeId: id,
      author: myProfileId,
      tool: t,
      page: pageRef.current.current,
      color: t === "PEN" ? c : null,
      width: t === "PEN" ? WIDTH : ERASER_WIDTH,
      chunks: new Map(),
      arrival: arrivals.current++,
    };
    strokes.current.set(id, s);
    drawing.current = { id, points: [start], sent: 0, chunk: 0, timer: setInterval(flush, CHUNK_MS), began: performance.now() };
    s.chunks.set(0, drawing.current.points);
    schedule();
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!canWrite || e.button > 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    begin(point(e));
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drawing.current;
    if (!d) return;
    const p = point(e);
    const last = d.points[d.points.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < MIN_STEP) return;
    d.points.push(p);
    schedule();
    if (d.points.length >= MAX_POINTS) {
      // Very long line: store it and carry on with a new stroke from the same point.
      finish();
      begin(p);
    }
  };
  const onUp = () => finish();

  // Move the whole class to page n: an earlier one, or count + 1 for a fresh page ("+").
  const goToPage = (n: number) => {
    if (!canTurnPages || drawing.current || n === pageRef.current.current) return;
    const id = crypto.randomUUID();
    const s: Stroke = { strokeId: id, author: myProfileId, tool: "PAGE", page: n, color: null, width: null, chunks: new Map(), arrival: arrivals.current++ };
    strokes.current.set(id, s);
    send({ k: "pt", id, a: myProfileId, t: "PAGE", c: null, w: null, i: 0, p: [], g: n });
    schedule(true);
    void store(s, []);
  };

  // A new thumbnail needs its first picture; keep the page being shown in view in the strip.
  useEffect(() => {
    schedule(true);
  }, [pageCount, schedule]);
  useEffect(() => {
    thumbs.current.get(page)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [page]);

  const fullscreen = () => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.();
  };

  const setThumb = (n: number) => (el: HTMLCanvasElement | null) => {
    if (!el) {
      thumbs.current.delete(n);
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    if (el.width !== Math.round(THUMB_W * dpr)) {
      el.width = Math.round(THUMB_W * dpr);
      el.height = Math.round(THUMB_H * dpr);
    }
    thumbs.current.set(n, el);
  };
  const pageNumbers = Array.from({ length: pageCount }, (_, i) => i + 1);

  return (
    <div ref={rootRef} className="live-board" data-realtime={rtStatus} data-page={page}>
      <div className="board-toolbar row">
        {canWrite ? (
          <>
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className="board-swatch"
                style={{ background: c }}
                aria-label={labels.pen}
                aria-pressed={tool === "PEN" && color === c}
                onClick={() => {
                  setTool("PEN");
                  setColor(c);
                }}
              />
            ))}
            <button type="button" className="button button-secondary button-sm" aria-pressed={tool === "ERASER"} onClick={() => setTool("ERASER")}>
              {labels.eraser}
            </button>
          </>
        ) : null}
        <span className="muted board-page">{labels.page.replace("{page}", String(page))}</span>
        {!online ? <span className="chip chip-warning">{labels.offline}</span> : null}
        <button type="button" className="button button-secondary button-sm" onClick={fullscreen}>
          {labels.fullscreen}
        </button>
      </div>
      <div className="board-layout">
        <div ref={wrapRef} className="board-canvas-wrap">
          <canvas
            ref={canvasRef}
            className={canWrite ? "board-canvas can-write" : "board-canvas"}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          />
        </div>
        <nav className="board-pages" aria-label={labels.pages}>
          <ol>
            {pageNumbers.map((n) => {
              const name = labels.page.replace("{page}", String(n));
              const inner = (
                <>
                  <canvas ref={setThumb(n)} className="board-thumb-canvas" aria-hidden="true" />
                  <span className="board-thumb-number">{n}</span>
                </>
              );
              return (
                <li key={n}>
                  {canTurnPages ? (
                    <button type="button" className="board-thumb" aria-current={n === page ? "page" : undefined} aria-label={name} onClick={() => goToPage(n)}>
                      {inner}
                    </button>
                  ) : (
                    <div className="board-thumb" aria-current={n === page ? "page" : undefined} aria-label={name}>
                      {inner}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {canTurnPages ? (
            <button type="button" className="button button-primary board-new-page" onClick={() => goToPage(pageCount + 1)}>
              {labels.newPage}
            </button>
          ) : null}
        </nav>
      </div>
    </div>
  );
}
