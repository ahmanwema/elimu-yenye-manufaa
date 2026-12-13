"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { boardPages, isInk, pageBindings, type BoardTool } from "@/lib/board-pages";
import { PEN_GAP_MS, eraserKey, penEraseButton, penInks, penTouching } from "@/lib/pen-contact";
import { serverNow, syncServerClock } from "@/lib/server-clock";
import { tracePath } from "@/lib/smooth-stroke";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";
import { boardMaterialPagesAction, sessionMaterialsAction } from "@/server/actions/lesson-materials";
import { whiteboardStoreAction, whiteboardStrokesAction } from "@/server/actions/live-class";

/**
 * The live teaching board (media plan M3; A118, A154).
 *
 * - Drawing: pointer events (mouse, finger, pen), coordinates normalised to 0..1 of the page, so
 *   every screen shows the same picture. A blank page is 16:9; a page of a prepared book or notes
 *   (A163) has the shape of its picture, which lies UNDER the ink (the eraser only takes ink).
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
 *   A teacher opens a fresh page with "+" or a page of a prepared book ("📖"), or taps an earlier
 *   page to bring it back; the whole class follows. A page move is a PAGE row in board order.
 * - A tall book page scrolls. The teacher's position goes out on the channel ("view"); a phone
 *   follows it until the student scrolls on their own, then offers "back to the teacher".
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
  /** PAGE only: the prepared page the board page shows. */
  materialPageId?: string | null;
};
type StoredStroke = { seq: number; page: number; strokeId: string; authorProfileId: string; tool: Tool; color: string | null; width: number | null; points: Pt[]; materialPageId: string | null };
type Msg =
  | { k: "pt"; id: string; a: string; t: Tool; c: string | null; w: number | null; i: number; p: Pt[]; g?: number; m?: string | null }
  | { k: "stored"; id: string; seq: number; g?: number }
  | { k: "view"; a: string; g: number; c: number };

export type MaterialPage = { id: string; pageNo: number; width: number; height: number; materialId: string; title: string; pageCount: number };
type SessionMaterial = { id: string; title: string; pageCount: number; resumePage: number; pages: { id: string; pageNo: number; width: number; height: number }[] };

export type BoardLabels = {
  pen: string;
  eraser: string;
  newPage: string;
  pages: string;
  page: string;
  offline: string;
  fullscreen: string;
  highlighter: string;
  move: string;
  zoom: string;
  book: string;
  bookPage: string;
  prevBookPage: string;
  nextBookPage: string;
  backToBook: string;
  followTeacher: string;
  pickerTitle: string;
  resume: string;
  pageNumber: string;
  open: string;
  noMaterials: string;
  loadingLibrary: string;
  close: string;
};

const COLORS = ["#13203a", "#1d4ed8", "#b91c1c", "#047857"];
const HIGHLIGHT = "#facc1566";
const WIDTH = 0.004;
const HIGHLIGHT_WIDTH = 0.022;
const ERASER_WIDTH = 0.03;
const CHUNK_MS = 60;
const MIN_STEP = 0.0015;
const MAX_POINTS = 1900;
/** An eraser line starting this soon after the last one ended continues it (see eraseEnd). */
const ERASE_JOIN_MS = 150;
const RESYNC_MS = 15_000;
const POLL_MS = 3_000;
const THUMB_MS = 400; // the strip follows a line being drawn a few times a second, not every frame
const THUMB_W = 160;
const THUMB_H = 90;
const BLANK = 16 / 9;
const VIEW_MS = 200;
const VIEW_REPEAT_MS = 5_000;
const ZOOMS = [1, 1.5, 2];
const MAX_ZOOM = 3; // two fingers zoom up to here; the 🔍 button steps through ZOOMS
const MAX_CANVAS_PIXELS = 16_000_000; // phones refuse larger canvases; a very zoomed page draws ink a little softer
const PICTURE_TRIES = 6; // a refused page picture is asked for again after 0.5, 1, 2, 4, 8 and 16 s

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
      tracePath(ctx, pts, W, H); // smoothed (A170): the stored points are unchanged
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
  teachers,
  initialMaterialPages,
  initialLibrary,
  prepareHref,
  labels,
}: {
  sessionId: string;
  connectionId: string | null;
  myProfileId: string;
  canWrite: boolean;
  /** Teaching roles: "+", "📖" and tapping a page move the whole class. */
  canTurnPages: boolean;
  writers: string[];
  /** Profiles whose position on a long page the class follows (the teaching roles). */
  teachers: string[];
  /** Prepared pages this lesson's board already shows (A163), loaded with the page. */
  initialMaterialPages: MaterialPage[];
  /** Teaching roles: the class's ready books and notes, loaded with the page; else null. */
  initialLibrary: SessionMaterial[] | null;
  /** Where the class's books and notes are prepared (teaching roles), or null. */
  prepareHref: string | null;
  labels: BoardLabels;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pickerRef = useRef<HTMLDialogElement>(null);
  const thumbs = useRef(new Map<number, HTMLCanvasElement>());
  const thumbAt = useRef(0);
  const thumbsAll = useRef(true);
  const strokes = useRef(new Map<string, Stroke>());
  const arrivals = useRef(0);
  const lastSeq = useRef(0);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const writersRef = useRef(new Set(writers));
  const teachersRef = useRef(new Set(teachers));
  const drawing = useRef<{ id: string; points: Pt[]; sent: number; chunk: number; timer: ReturnType<typeof setInterval> | null; began: number } | null>(null);
  /** The writing pointer is down on the board (its line may not have started yet: see penInks). */
  const pressed = useRef(false);
  /** That pointer is a pen pressed with its side (or eraser) button: its lines erase. */
  const penErasing = useRef(false);
  /** A pen line whose pressure dipped: when the dip began, and the points held back since (A170). */
  const dip = useRef<{ since: number; points: Pt[] } | null>(null);
  /** Where and when the last eraser line ended: Windows lifts a pen whose side button is held for an
   * instant every few dozen ms, and the next eraser line joins on from here instead of leaving a gap. */
  const eraseEnd = useRef<{ at: number; p: Pt } | null>(null);
  const frame = useRef<number | null>(null);
  const [tool, setTool] = useState<"PEN" | "HIGHLIGHT" | "ERASER" | "MOVE">("PEN");
  /** The pen's side button is held: "Eraser" shows as on until it is released (A170). */
  const [penEraserHeld, setPenEraserHeld] = useState(false);
  /** The eraser key (E, sent by the tablet's side button through its driver) is held down. */
  const keyErasing = useRef(false);
  const [keyEraserHeld, setKeyEraserHeld] = useState(false);
  const [color, setColor] = useState(COLORS[0]);
  const [online, setOnline] = useState(true);
  const [rtStatus, setRtStatus] = useState("connecting");
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  // Board page → prepared page it shows ("" = blank), as a string so React only re-renders on change.
  const [bindKey, setBindKey] = useState("");
  const [materials, setMaterials] = useState<Map<string, MaterialPage>>(() => {
    const all = [...initialMaterialPages, ...(initialLibrary ?? []).flatMap((m) => m.pages.map((p) => ({ ...p, materialId: m.id, title: m.title, pageCount: m.pageCount })))];
    return new Map(all.map((p) => [p.id, p]));
  });
  // Size of a page picture whose details have not arrived yet (it is shown from its id at once).
  const [natural, setNatural] = useState<Map<string, { width: number; height: number }>>(new Map());
  // A student hears of a page turn before the server has stored it, and until then the picture is
  // refused (a student sees only pages shown in the lesson). A refused picture is asked for again,
  // a little later each time.
  const [pictureTries, setPictureTries] = useState<Map<string, number>>(new Map());
  const pictureFailed = (id: string) => {
    const n = pictureTries.get(id) ?? 0;
    if (n >= PICTURE_TRIES) return;
    setTimeout(() => setPictureTries((prev) => ((prev.get(id) ?? 0) === n ? new Map(prev).set(id, n + 1) : prev)), 500 * 2 ** n);
  };
  const materialsRef = useRef(materials);
  const [library, setLibrary] = useState<SessionMaterial[] | null>(initialLibrary);
  const [zoom, setZoom] = useState(1);
  const [following, setFollowing] = useState(true);
  const followingRef = useRef(true);
  const teacherView = useRef<{ g: number; c: number } | null>(null);
  const [hasTeacherView, setHasTeacherView] = useState(false);
  const programmatic = useRef(0);
  const pageRef = useRef({ current: 1, count: 1 });
  const bindingsRef = useRef(new Map<number, string | null>());
  const toolRef = useRef({ tool, color });
  const renderRef = useRef<() => void>(() => {});
  const fetchingMaterials = useRef(false);

  useEffect(() => {
    writersRef.current = new Set(writers);
  }, [writers]);
  useEffect(() => {
    teachersRef.current = new Set(teachers);
  }, [teachers]);
  useEffect(() => {
    toolRef.current = { tool, color };
  }, [tool, color]);
  useEffect(() => {
    materialsRef.current = materials;
  }, [materials]);
  useEffect(() => {
    followingRef.current = following;
  }, [following]);

  // --- Prepared pages ------------------------------------------------------------------------
  const addMaterials = useCallback((list: MaterialPage[]) => {
    setMaterials((prev) => {
      const next = new Map(prev);
      for (const p of list) next.set(p.id, p);
      return next;
    });
  }, []);

  const loadBoardMaterials = useCallback(async () => {
    if (fetchingMaterials.current) return;
    fetchingMaterials.current = true;
    try {
      const r = await boardMaterialPagesAction(sessionId);
      if (r.status === "ok" && r.data) addMaterials(r.data as MaterialPage[]);
    } finally {
      fetchingMaterials.current = false;
    }
  }, [addMaterials, sessionId]);

  const applyLibrary = useCallback(
    (r: Awaited<ReturnType<typeof sessionMaterialsAction>>) => {
      if (r.status !== "ok" || !r.data) return null;
      const list = r.data as SessionMaterial[];
      setLibrary(list);
      addMaterials(list.flatMap((m) => m.pages.map((p) => ({ ...p, materialId: m.id, title: m.title, pageCount: m.pageCount }))));
      return list;
    },
    [addMaterials],
  );
  const loadLibrary = useCallback(async () => applyLibrary(await sessionMaterialsAction(sessionId)), [applyLibrary, sessionId]);

  // --- Rendering -----------------------------------------------------------------------------
  const render = useCallback(() => {
    frame.current = null;
    const all = ordered(strokes.current.values());
    const { current, count } = boardPages(all);
    if (current !== pageRef.current.current) {
      // A new page starts at its top, following the teacher again.
      followingRef.current = true;
      setFollowing(true);
    }
    pageRef.current = { current, count };
    setPage(current);
    setPageCount(count);
    const bindings = pageBindings(all);
    bindingsRef.current = bindings;
    setBindKey([...bindings].map(([n, m]) => `${n}:${m ?? ""}`).join(","));
    if ([...bindings.values()].some((m) => m && !materialsRef.current.has(m))) void loadBoardMaterials();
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
    const dpr = window.devicePixelRatio || 1;
    for (const [n, thumb] of thumbs.current) {
      if (!every && n !== current) continue;
      const mp = bindings.get(n);
      const meta = mp ? materialsRef.current.get(mp) : undefined;
      const aspect = meta ? meta.width / meta.height : BLANK;
      const w = Math.round(Math.min(THUMB_W, THUMB_H * aspect) * dpr);
      const h = Math.round(Math.min(THUMB_H, THUMB_W / aspect) * dpr);
      if (thumb.width !== w || thumb.height !== h) {
        thumb.width = w;
        thumb.height = h;
      }
      const tctx = thumb.getContext("2d");
      if (tctx) drawInk(tctx, thumb.width, thumb.height, all.filter((s) => isInk(s) && s.page === n));
    }
  }, [loadBoardMaterials]);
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

  // A prepared page's size became known: thumbnails take its shape.
  useEffect(() => {
    schedule(true);
  }, [materials, schedule]);

  // --- Following the teacher on a long page --------------------------------------------------
  const applyView = useCallback(() => {
    const wrap = wrapRef.current;
    const v = teacherView.current;
    if (!wrap || !v || v.g !== pageRef.current.current || !followingRef.current) return;
    const top = v.c * wrap.scrollHeight - wrap.clientHeight / 2;
    programmatic.current = performance.now();
    wrap.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }, []);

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
          materialPageId: r.materialPageId,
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
      if (msg.k === "view") {
        if (!teachersRef.current.has(msg.a)) return;
        teacherView.current = { g: msg.g, c: Math.min(1, Math.max(0, msg.c)) };
        setHasTeacherView(true);
        applyView();
      } else if (msg.k === "pt") {
        if (!writersRef.current.has(msg.a)) return; // no longer allowed to write: ignore
        let s = strokes.current.get(msg.id);
        if (!s) {
          s = {
            strokeId: msg.id,
            author: msg.a,
            tool: msg.t,
            page: msg.g ?? pageRef.current.current,
            color: msg.c,
            width: msg.w,
            chunks: new Map(),
            arrival: arrivals.current++,
            materialPageId: msg.m ?? null,
          };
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
    [applyView, catchUp, schedule],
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

  // --- Size: the canvas covers the page sheet, whatever its shape and zoom ------------------------
  useEffect(() => {
    const sheet = sheetRef.current;
    const canvas = canvasRef.current;
    if (!sheet || !canvas) return;
    const resize = () => {
      const w = Math.max(1, sheet.clientWidth);
      const h = Math.max(1, sheet.clientHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PIXELS / (w * h)));
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      schedule();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(sheet);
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
          ? { connectionId, strokeId: s.strokeId, tool: "PAGE", page: s.page, points: [], materialPageId: s.materialPageId ?? undefined }
          : { connectionId, strokeId: s.strokeId, tool: s.tool, color: s.color ?? undefined, width: s.width ?? undefined, points, drawnMs: Math.min(120_000, Math.max(0, Math.round(drawnMs))), finishedAt },
      );
      if (result.status === "ok" && result.data) {
        s.seq = result.data.seq;
        s.page = result.data.page; // the server decides the page
        if (s.tool === "PAGE") s.materialPageId = result.data.materialPageId;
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
    dip.current = null;
    if (!d) return;
    if (d.timer) clearInterval(d.timer);
    flush();
    drawing.current = null;
    const s = strokes.current.get(d.id);
    if (s) void store(s, d.points, performance.now() - d.began, serverNow());
  }, [flush, store]);

  const toPt = (r: DOMRect, x: number, y: number): Pt => [Math.min(1, Math.max(0, (x - r.left) / r.width)), Math.min(1, Math.max(0, (y - r.top) / r.height))];
  const point = (e: React.PointerEvent<HTMLCanvasElement>): Pt => toPt(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);

  const begin = (start: Pt) => {
    const id = crypto.randomUUID();
    // The pen's side button held down erases, whatever tool is chosen (A170).
    const t = penErasing.current || keyErasing.current ? "ERASER" : toolRef.current.tool;
    const c = toolRef.current.color;
    const ink: "PEN" | "ERASER" = t === "ERASER" ? "ERASER" : "PEN";
    const s: Stroke = {
      strokeId: id,
      author: myProfileId,
      tool: ink,
      page: pageRef.current.current,
      color: t === "ERASER" ? null : t === "HIGHLIGHT" ? HIGHLIGHT : c,
      width: t === "ERASER" ? ERASER_WIDTH : t === "HIGHLIGHT" ? HIGHLIGHT_WIDTH : WIDTH,
      chunks: new Map(),
      arrival: arrivals.current++,
    };
    strokes.current.set(id, s);
    drawing.current = { id, points: [start], sent: 0, chunk: 0, timer: setInterval(flush, CHUNK_MS), began: performance.now() };
    s.chunks.set(0, drawing.current.points);
    schedule();
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const eraseButton = penEraseButton(e);
    if (!drawingTool || (e.button > 0 && !eraseButton)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pressed.current = true;
    penErasing.current = eraseButton;
    if (eraseButton) setPenEraserHeld(true);
    // A pen touching too lightly waits for real pressure (A170): no stray hairlines.
    if (!penInks(false, e, erasingNow())) return;
    const p = point(e);
    const prev = eraseEnd.current;
    if (erasingNow() && prev && e.timeStamp - prev.at < ERASE_JOIN_MS) {
      begin(prev.p);
      addPoint(p);
    } else begin(p);
  };
  const erasingNow = () => penErasing.current || keyErasing.current;
  const addPoint = (p: Pt) => {
    const d = drawing.current;
    if (!d) return;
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
  // One pen sample (A170): starts a line at real pressure; while pressure dips, holds its points back
  // for PEN_GAP_MS and joins them in if it recovers (fast writing does not break), else ends the line
  // without them (a lifted pen leaves no hairline).
  const penSample = (e: PointerEvent, p: Pt) => {
    const erasing = erasingNow();
    if (!drawing.current) {
      if (penInks(false, e, erasing)) begin(p);
      return;
    }
    if (penInks(true, e, erasing)) {
      const held = dip.current;
      dip.current = null;
      if (held) for (const q of held.points) addPoint(q);
      addPoint(p);
      return;
    }
    if (!penTouching(e)) return finish();
    dip.current ??= { since: e.timeStamp, points: [] };
    if (e.timeStamp - dip.current.since > PEN_GAP_MS) return finish();
    dip.current.points.push(p);
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (pressed.current && e.pointerType === "pen") {
      // A fast hand moves further than one event per frame shows: use every sample the pen sent.
      const r = e.currentTarget.getBoundingClientRect();
      const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const c of all.length ? all : [e.nativeEvent]) penSample(c, toPt(r, c.clientX, c.clientY));
      return;
    }
    if (drawing.current) addPoint(point(e));
  };
  const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drawing.current;
    const erasing = d && strokes.current.get(d.id)?.tool === "ERASER";
    eraseEnd.current = erasing ? { at: e.timeStamp, p: d.points[d.points.length - 1] } : null;
    pressed.current = false;
    finish();
    penErasing.current = false;
    setPenEraserHeld(false);
  };

  // The eraser key held down erases; released, the chosen tool comes back (A170). A line being
  // drawn when it changes ends there, and a pen still touching carries on with the other tool.
  useEffect(() => {
    if (!canWrite) return;
    const set = (on: boolean) => {
      if (keyErasing.current === on) return;
      keyErasing.current = on;
      setKeyEraserHeld(on);
      finish();
    };
    const down = (e: KeyboardEvent) => {
      if (!eraserKey(e)) return;
      e.preventDefault();
      set(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === "e" || e.key === "E") set(false);
    };
    const release = () => set(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
    };
  }, [canWrite, finish]);

  // Move the whole class to page n: an earlier one, or count + 1 for a fresh page ("+"), which may
  // show a prepared page.
  const goToPage = (n: number, materialPageId: string | null = null) => {
    if (!canTurnPages || drawing.current || n === pageRef.current.current) return;
    const id = crypto.randomUUID();
    const s: Stroke = { strokeId: id, author: myProfileId, tool: "PAGE", page: n, color: null, width: null, chunks: new Map(), arrival: arrivals.current++, materialPageId };
    strokes.current.set(id, s);
    send({ k: "pt", id, a: myProfileId, t: "PAGE", c: null, w: null, i: 0, p: [], g: n, m: materialPageId });
    schedule(true);
    void store(s, []);
  };

  /** Shows a prepared page: the board page that already shows it, or a new one. */
  const openMaterialPage = (materialPageId: string) => {
    for (const [n, m] of bindingsRef.current) if (m === materialPageId) return goToPage(n);
    goToPage(pageRef.current.count + 1, materialPageId);
  };

  const findMaterialPage = async (materialId: string, pageNo: number) => {
    const list = library ?? (await loadLibrary());
    return list?.find((m) => m.id === materialId)?.pages.find((p) => p.pageNo === pageNo)?.id ?? null;
  };

  // A new page starts at its top, following the teacher again.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (wrap) {
      programmatic.current = performance.now();
      wrap.scrollTo({ top: 0 });
    }
    requestAnimationFrame(applyView);
  }, [page, applyView]);

  // The teacher tells the class where on a long page they are (and repeats it for late joiners).
  const lastView = useRef(0);
  const sendView = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap || !canTurnPages) return;
    if (wrap.scrollHeight <= wrap.clientHeight + 2) return;
    lastView.current = performance.now();
    send({ k: "view", a: myProfileId, g: pageRef.current.current, c: (wrap.scrollTop + wrap.clientHeight / 2) / wrap.scrollHeight });
  }, [canTurnPages, myProfileId, send]);
  useEffect(() => {
    if (!canTurnPages) return;
    const t = setInterval(() => {
      if (performance.now() - lastView.current > VIEW_REPEAT_MS) sendView();
    }, VIEW_REPEAT_MS);
    return () => clearInterval(t);
  }, [canTurnPages, sendView]);
  const viewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onScroll = () => {
    if (canTurnPages) {
      if (!viewTimer.current) {
        viewTimer.current = setTimeout(() => {
          viewTimer.current = null;
          sendView();
        }, VIEW_MS);
      }
    }
  };
  // Scrolling by hand (not our own following) stops following until "back to the teacher".
  const userScroll = () => {
    if (canTurnPages || performance.now() - programmatic.current < 50) return;
    if (followingRef.current) {
      followingRef.current = false;
      setFollowing(false);
    }
  };

  // A new thumbnail needs its first picture; keep the page being shown in view in the strip.
  useEffect(() => {
    schedule(true);
  }, [pageCount, schedule]);
  useEffect(() => {
    thumbs.current.get(page)?.closest("li")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [page]);

  const fullscreen = () => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.();
  };

  const openPicker = () => {
    void loadLibrary();
    pickerRef.current?.showModal();
  };

  const setThumb = (n: number) => (el: HTMLCanvasElement | null) => {
    if (!el) thumbs.current.delete(n);
    else thumbs.current.set(n, el);
  };
  const pageNumbers = Array.from({ length: pageCount }, (_, i) => i + 1);
  const bindings = new Map(
    bindKey
      .split(",")
      .filter(Boolean)
      .map((x) => {
        const [n, m] = x.split(":");
        return [Number(n), m || null] as const;
      }),
  );
  const boundId = bindings.get(page) ?? null;
  // A page opened after this board loaded is shown from its id straight away; its title and number
  // follow when its details arrive (until then, the picture's own size gives the shape).
  const currentMaterial: MaterialPage | null = boundId
    ? (materials.get(boundId) ?? { id: boundId, pageNo: 0, pageCount: 0, materialId: "", title: "", width: natural.get(boundId)?.width ?? 1400, height: natural.get(boundId)?.height ?? 1980 })
    : null;
  const known = Boolean(currentMaterial?.pageCount);
  const aspect = currentMaterial ? currentMaterial.width / currentMaterial.height : BLANK;
  // The hand tool scrolls a long page; on a blank page it is the pen again.
  const drawingTool = canWrite && !(tool === "MOVE" && currentMaterial);
  const src = (id: string) => {
    const tries = pictureTries.get(id);
    return `/api/lesson-pages/${id}?s=${sessionId}${tries ? `&r=${tries}` : ""}`;
  };

  // Teacher: the next page of the book loads before it is asked for.
  useEffect(() => {
    if (!canTurnPages || !currentMaterial || !library) return;
    const next = library.find((m) => m.id === currentMaterial.materialId)?.pages.find((p) => p.pageNo === currentMaterial.pageNo + 1);
    if (next) new Image().src = src(next.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canTurnPages, currentMaterial, library]);

  // On a page without a book (the teacher tapped "+" to write), the book the lesson was reading
  // stays one tap away: the nearest earlier board page showing a book, else a later one.
  const nearBookPage = boundId ? null : (pageNumbers.slice(0, page - 1).reverse().find((n) => bindings.get(n)) ?? pageNumbers.slice(page).find((n) => bindings.get(n)) ?? null);
  const nearBook = nearBookPage ? (materials.get(bindings.get(nearBookPage)!) ?? null) : null;

  const bookStep = async (delta: number) => {
    const from = currentMaterial ?? nearBook;
    if (!from) return;
    const id = await findMaterialPage(from.materialId, from.pageNo + delta);
    if (id) openMaterialPage(id);
  };

  // --- Two fingers zoom a book page inside the board --------------------------------------------
  // The browser does not zoom the board itself, so one finger can still move around a zoomed page.
  // While pinching the sheet is only scaled (cheap); on release the zoom is set and the point
  // under the fingers stays where it was.
  const zoomRef = useRef(zoom);
  const pinchable = useRef(false);
  const pendingFocus = useRef<{ px: number; py: number; fx: number; fy: number } | null>(null);
  useEffect(() => {
    zoomRef.current = zoom;
    pinchable.current = Boolean(currentMaterial) && !drawingTool;
  });
  useEffect(() => {
    const wrap = wrapRef.current;
    const sheet = sheetRef.current;
    if (!wrap || !sheet) return;
    let pinch: { d0: number; z0: number; z: number; px: number; py: number; fx: number; fy: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 2 || !pinchable.current) return;
      const r = wrap.getBoundingClientRect();
      const fx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left;
      const fy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
      pinch = { d0: Math.max(1, dist(e.touches)), z0: zoomRef.current, z: zoomRef.current, px: (wrap.scrollLeft + fx) / sheet.offsetWidth, py: (wrap.scrollTop + fy) / sheet.offsetHeight, fx, fy };
      sheet.style.transformOrigin = `${pinch.px * 100}% ${pinch.py * 100}%`;
      if (e.cancelable) e.preventDefault();
    };
    const move = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      pinch.z = Math.min(MAX_ZOOM, Math.max(1, (pinch.z0 * dist(e.touches)) / pinch.d0));
      sheet.style.transform = `scale(${pinch.z / pinch.z0})`;
    };
    const end = () => {
      if (!pinch) return;
      const p = pinch;
      pinch = null;
      const z = Math.round(p.z * 20) / 20;
      if (Math.abs(z - p.z0) < 0.01) {
        sheet.style.transform = "";
        return;
      }
      pendingFocus.current = p;
      setZoom(z);
      // Zooming by hand is looking around by hand: stop following the teacher's scrolling.
      if (!canTurnPages && followingRef.current) {
        followingRef.current = false;
        setFollowing(false);
      }
    };
    wrap.addEventListener("touchstart", start, { passive: false });
    wrap.addEventListener("touchmove", move, { passive: false });
    wrap.addEventListener("touchend", end);
    wrap.addEventListener("touchcancel", end);
    return () => {
      wrap.removeEventListener("touchstart", start);
      wrap.removeEventListener("touchmove", move);
      wrap.removeEventListener("touchend", end);
      wrap.removeEventListener("touchcancel", end);
    };
  }, [canTurnPages]);
  useLayoutEffect(() => {
    const f = pendingFocus.current;
    const wrap = wrapRef.current;
    const sheet = sheetRef.current;
    if (!f || !wrap || !sheet) return;
    pendingFocus.current = null;
    sheet.style.transform = "";
    programmatic.current = performance.now();
    wrap.scrollLeft = f.px * sheet.offsetWidth - f.fx;
    wrap.scrollTop = f.py * sheet.offsetHeight - f.fy;
  }, [zoom]);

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
                aria-pressed={!penEraserHeld && !keyEraserHeld && (tool === "PEN" || (tool === "MOVE" && !currentMaterial)) && color === c}
                onClick={() => {
                  setTool("PEN");
                  setColor(c);
                }}
              />
            ))}
            <button type="button" className="board-swatch board-highlighter" aria-label={labels.highlighter} title={labels.highlighter} aria-pressed={!penEraserHeld && !keyEraserHeld && tool === "HIGHLIGHT"} onClick={() => setTool("HIGHLIGHT")} />
            <button type="button" className="button button-secondary button-sm" aria-pressed={tool === "ERASER" || penEraserHeld || keyEraserHeld} onClick={() => setTool("ERASER")}>
              {labels.eraser}
            </button>
            {currentMaterial ? (
              <button type="button" className="button button-secondary button-sm" aria-pressed={tool === "MOVE"} onClick={() => setTool("MOVE")}>
                {labels.move}
              </button>
            ) : null}
          </>
        ) : null}
        {currentMaterial && known && canTurnPages ? (
          <span className="board-book-nav row">
            <button type="button" className="button button-secondary button-sm" aria-label={labels.prevBookPage} disabled={currentMaterial.pageNo <= 1} onClick={() => void bookStep(-1)}>
              ‹
            </button>
            <span className="muted">{labels.bookPage.replace("{page}", String(currentMaterial.pageNo)).replace("{total}", String(currentMaterial.pageCount))}</span>
            <button type="button" className="button button-secondary button-sm" aria-label={labels.nextBookPage} disabled={currentMaterial.pageNo >= currentMaterial.pageCount} onClick={() => void bookStep(1)}>
              ›
            </button>
          </span>
        ) : !currentMaterial && nearBook?.pageCount && nearBookPage && canTurnPages ? (
          <span className="board-book-nav row">
            <button type="button" className="button button-secondary button-sm" aria-label={labels.prevBookPage} disabled={nearBook.pageNo <= 1} onClick={() => void bookStep(-1)}>
              ‹
            </button>
            <button type="button" className="button button-secondary button-sm" onClick={() => goToPage(nearBookPage)}>
              {labels.backToBook.replace("{page}", String(nearBook.pageNo))}
            </button>
            <button type="button" className="button button-secondary button-sm" aria-label={labels.nextBookPage} disabled={nearBook.pageNo >= nearBook.pageCount} onClick={() => void bookStep(1)}>
              ›
            </button>
          </span>
        ) : currentMaterial && known ? (
          <span className="muted">
            {currentMaterial.title} · {labels.bookPage.replace("{page}", String(currentMaterial.pageNo)).replace("{total}", String(currentMaterial.pageCount))}
          </span>
        ) : null}
        <span className="muted board-page">{labels.page.replace("{page}", String(page))}</span>
        {!online ? <span className="chip chip-warning">{labels.offline}</span> : null}
        {currentMaterial ? (
          <button type="button" className="button button-secondary button-sm" aria-label={labels.zoom} onClick={() => setZoom((z) => ZOOMS.find((x) => x > z + 0.01) ?? ZOOMS[0])}>
            🔍 {Math.round(zoom * 100)}%
          </button>
        ) : null}
        <button type="button" className="button button-secondary button-sm" onClick={fullscreen}>
          {labels.fullscreen}
        </button>
      </div>
      <div className="board-layout">
        <div className="board-main">
          <div
            ref={wrapRef}
            className={currentMaterial ? "board-canvas-wrap board-scroll" : "board-canvas-wrap"}
            onScroll={onScroll}
            onWheel={userScroll}
            onTouchMove={userScroll}
            onKeyDown={userScroll}
          >
            <div ref={sheetRef} className="board-sheet" style={{ aspectRatio: String(aspect), inlineSize: currentMaterial ? `${zoom * 100}%` : "100%" }}>
              {currentMaterial ? (
                // A private page picture, authorized on every load: the image optimizer must not fetch or cache it.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  className="board-sheet-picture"
                  src={src(currentMaterial.id)}
                  alt={known ? `${currentMaterial.title} ${currentMaterial.pageNo}` : ""}
                  draggable={false}
                  onError={() => pictureFailed(currentMaterial.id)}
                  onLoad={(e) => {
                    const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
                    const id = currentMaterial.id;
                    if (!known && width && height) setNatural((prev) => (prev.get(id)?.width === width ? prev : new Map(prev).set(id, { width, height })));
                  }}
                />
              ) : null}
              <canvas
                ref={canvasRef}
                className={drawingTool ? "board-canvas can-write" : currentMaterial ? "board-canvas can-scroll" : "board-canvas"}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                onContextMenu={(e) => e.preventDefault()}
              />
            </div>
          </div>
          {currentMaterial && !canTurnPages && !following && hasTeacherView ? (
            <button
              type="button"
              className="button button-primary button-sm board-follow"
              onClick={() => {
                followingRef.current = true;
                setFollowing(true);
                applyView();
              }}
            >
              {labels.followTeacher}
            </button>
          ) : null}
        </div>
        <nav className="board-pages" aria-label={labels.pages}>
          <ol>
            {pageNumbers.map((n) => {
              const name = labels.page.replace("{page}", String(n));
              const mp = bindings.get(n);
              const meta = mp ? materials.get(mp) : undefined;
              const inner = (
                <>
                  <span className="board-thumb-sheet" style={{ aspectRatio: String(meta ? meta.width / meta.height : BLANK) }}>
                    {meta ? (
                      // eslint-disable-next-line @next/next/no-img-element -- private picture, see above
                      <img src={src(meta.id)} alt="" loading="lazy" draggable={false} onError={() => pictureFailed(meta.id)} />
                    ) : null}
                    <canvas ref={setThumb(n)} className="board-thumb-canvas" aria-hidden="true" />
                  </span>
                  <span className="board-thumb-number">{meta ? `${n} · ${meta.pageNo}` : n}</span>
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
            <>
              <button type="button" className="button button-primary board-new-page" onClick={() => goToPage(pageCount + 1)}>
                {labels.newPage}
              </button>
              <button type="button" className="button button-secondary board-new-page" onClick={openPicker}>
                {labels.book}
              </button>
            </>
          ) : null}
        </nav>
      </div>
      {canTurnPages ? (
        <dialog
          ref={pickerRef}
          className="start-lesson-dialog board-picker"
          aria-label={labels.pickerTitle}
          onClick={(e) => {
            if (e.target === e.currentTarget) e.currentTarget.close();
          }}
        >
          <div className="start-lesson-panel stack">
            <div className="start-lesson-head">
              <h2>{labels.pickerTitle}</h2>
              <button type="button" className="button button-secondary button-sm" aria-label={labels.close} onClick={() => pickerRef.current?.close()}>
                ✕
              </button>
            </div>
            {library === null ? (
              <p className="muted" role="status">
                {labels.loadingLibrary}
              </p>
            ) : library.length === 0 ? (
              <p className="muted">
                {labels.noMaterials} {prepareHref ? <a href={prepareHref}>→</a> : null}
              </p>
            ) : (
              <ul className="list-reset stack">
                {library.map((m) => (
                  <li key={m.id} className="card board-picker-item">
                    <strong>{m.title}</strong>
                    <button
                      type="button"
                      className="button button-primary"
                      onClick={() => {
                        const p = m.pages.find((x) => x.pageNo === m.resumePage) ?? m.pages[0];
                        if (p) openMaterialPage(p.id);
                        pickerRef.current?.close();
                      }}
                    >
                      {labels.resume.replace("{page}", String(m.resumePage))}
                    </button>
                    <form
                      className="row"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const n = Number(new FormData(e.currentTarget).get("n"));
                        const p = m.pages.find((x) => x.pageNo === n);
                        if (p) {
                          openMaterialPage(p.id);
                          pickerRef.current?.close();
                        }
                      }}
                    >
                      <label className="row">
                        <span>{labels.pageNumber}</span>
                        <input name="n" type="number" min={1} max={m.pageCount} defaultValue={m.resumePage} inputMode="numeric" className="board-picker-number" />
                      </label>
                      <button type="submit" className="button button-secondary button-sm">
                        {labels.open}
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </dialog>
      ) : null}
    </div>
  );
}
