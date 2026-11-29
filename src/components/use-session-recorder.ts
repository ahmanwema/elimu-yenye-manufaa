"use client";

import { useEffect, useRef } from "react";
import { RoomEvent, Track, type Room } from "livekit-client";
import {
  recordingChunkBeginAction,
  recordingChunkFinishAction,
} from "@/server/actions/live-class";
import { serverNow, syncServerClock } from "@/lib/server-clock";

/** What the server tells the recording teacher's page (session-audio.ts → recorderPlan). */
export type RecorderPlan = {
  recordingId: string;
  nextSeq: number;
  includedIdentities: string[];
};

/** One piece of about a minute; each piece is a complete, playable file. */
const PIECE_MS = 60_000;
const MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
];

type Recorder = {
  ctx: AudioContext;
  dest: MediaStreamAudioDestinationNode;
  sources: Map<
    string,
    { node: MediaStreamAudioSourceNode; track: MediaStreamTrack }
  >;
  current: MediaRecorder | null;
  timer: ReturnType<typeof setTimeout> | null;
  seq: number;
  stopped: boolean;
};

/**
 * Records the lesson in the RECORDING TEACHER's browser (media plan M6, A160): the teacher's own
 * microphone, the other teaching roles, and only the students the server says may be recorded
 * (consent at capture, A125), mixed together and saved in one-minute pieces. Each piece is
 * reserved on the server first (which fixes its place on the timeline with the server clock),
 * uploaded through a signed URL, then confirmed. Nothing is recorded without a plan.
 */
export function useSessionRecorder(
  room: Room | null,
  connected: boolean,
  plan: RecorderPlan | null,
  connectionId: string,
) {
  const rec = useRef<Recorder | null>(null);
  const planRef = useRef(plan);

  // Keep the mix in line with who may be recorded and which tracks exist.
  const sync = useRef(() => {});
  useEffect(() => {
    sync.current = () => {
      const r = rec.current;
      if (!r || !room) return;
      const allowed = new Set(planRef.current?.includedIdentities ?? []);
      const want = new Map<string, MediaStreamTrack>();
      const own = room.localParticipant.getTrackPublication(
        Track.Source.Microphone,
      )?.track?.mediaStreamTrack;
      if (own) want.set("self", own);
      for (const p of room.remoteParticipants.values()) {
        if (!allowed.has(p.identity)) continue;
        const t = p.getTrackPublication(Track.Source.Microphone)?.track
          ?.mediaStreamTrack;
        if (t) want.set(p.identity, t);
      }
      for (const [key, s] of r.sources) {
        if (want.get(key) !== s.track) {
          s.node.disconnect();
          r.sources.delete(key);
        }
      }
      for (const [key, track] of want) {
        if (r.sources.has(key)) continue;
        const node = r.ctx.createMediaStreamSource(new MediaStream([track]));
        node.connect(r.dest);
        r.sources.set(key, { node, track });
      }
    };
  });

  useEffect(() => {
    planRef.current = plan;
    sync.current();
  }, [plan]);

  const recordingId = plan?.recordingId ?? null;
  const nextSeq = plan?.nextSeq ?? 1;

  useEffect(() => {
    if (
      !room ||
      !connected ||
      !recordingId ||
      typeof MediaRecorder === "undefined"
    )
      return;
    const mime = MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m));
    if (!mime) return;
    const ctx = new AudioContext();
    void ctx.resume().catch(() => {});
    // Browsers start audio only after a tap; resume on the next one if needed.
    const wake = () => void ctx.resume().catch(() => {});
    document.addEventListener("pointerdown", wake);
    const running = new Promise<void>((resolve) => {
      const check = () => {
        if (ctx.state === "running") {
          ctx.removeEventListener("statechange", check);
          resolve();
        }
      };
      ctx.addEventListener("statechange", check);
      check();
    });
    const r: Recorder = {
      ctx,
      dest: ctx.createMediaStreamDestination(),
      sources: new Map(),
      current: null,
      timer: null,
      seq: nextSeq,
      stopped: false,
    };
    rec.current = r;
    sync.current();

    const onTracks = () => sync.current();
    room
      .on(RoomEvent.TrackSubscribed, onTracks)
      .on(RoomEvent.TrackUnsubscribed, onTracks)
      .on(RoomEvent.LocalTrackPublished, onTracks)
      .on(RoomEvent.LocalTrackUnpublished, onTracks);

    const upload = async (
      chunkId: string,
      uploadUrl: string,
      type: string,
      blob: Blob,
      durationMs: number,
      startedAt: number | undefined,
    ) => {
      if (blob.size === 0) return;
      try {
        const put = await fetch(uploadUrl, {
          method: "PUT",
          headers: { "content-type": type },
          body: blob,
          keepalive: blob.size < 60_000,
        });
        if (put.ok)
          await recordingChunkFinishAction({
            chunkId,
            durationMs: Math.max(1, durationMs),
            startedAt,
          });
      } catch {
        // A lost piece leaves a gap in the replay; the lesson itself is not affected.
      }
    };

    const nextPiece = async () => {
      if (r.stopped) return;
      let begun: {
        chunkId: string;
        uploadUrl: string;
        mimeType: string;
      } | null = null;
      for (let tries = 0; tries < 5 && !begun && !r.stopped; tries++) {
        const res = await recordingChunkBeginAction({
          recordingId,
          connectionId,
          seq: r.seq,
          mimeType: mime,
        });
        if (res.status === "ok" && res.data) begun = res.data;
        else if (res.status === "error" && res.code === "conflict") r.seq++;
        else return; // recording ended or refused: stop quietly
      }
      if (!begun || r.stopped) return;
      r.seq++;
      // A suspended AudioContext produces no sound at all, so a piece started then would hold
      // less audio than its length and run ahead of the board: wait until it is running.
      if (ctx.state !== "running") await running;
      if (r.stopped) return;
      const piece = begun;
      const mr = new MediaRecorder(r.dest.stream, {
        mimeType: mime,
        audioBitsPerSecond: 32_000,
      });
      const parts: Blob[] = [];
      let startedAt = performance.now();
      let startedOnServer: number | undefined;
      mr.ondataavailable = (e) => {
        if (e.data.size) parts.push(e.data);
      };
      mr.onstop = () =>
        void upload(
          piece.chunkId,
          piece.uploadUrl,
          piece.mimeType,
          new Blob(parts, { type: piece.mimeType }),
          Math.round(performance.now() - startedAt),
          startedOnServer,
        );
      mr.onstart = () => {
        startedAt = performance.now();
        startedOnServer = serverNow();
      };
      mr.start();
      r.current = mr;
      r.timer = setTimeout(() => {
        if (mr.state !== "inactive") mr.stop();
        void nextPiece();
      }, PIECE_MS);
    };
    void syncServerClock().finally(() => void nextPiece());

    return () => {
      r.stopped = true;
      document.removeEventListener("pointerdown", wake);
      if (r.timer) clearTimeout(r.timer);
      if (r.current && r.current.state !== "inactive") r.current.stop(); // its onstop uploads the last piece
      room
        .off(RoomEvent.TrackSubscribed, onTracks)
        .off(RoomEvent.TrackUnsubscribed, onTracks)
        .off(RoomEvent.LocalTrackPublished, onTracks)
        .off(RoomEvent.LocalTrackUnpublished, onTracks);
      setTimeout(() => void ctx.close().catch(() => {}), 2_000);
      rec.current = null;
    };
    // nextSeq is read once per recording; a new plan object with the same recording keeps going.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, connected, recordingId, connectionId]);
}
