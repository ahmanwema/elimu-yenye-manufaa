"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ConnectionState, DisconnectReason, Room, RoomEvent, Track, type LocalParticipant, type Participant, type RemoteParticipant } from "livekit-client";
import type { Dictionary } from "@/i18n/dictionaries";
import { format } from "@/i18n/dictionaries";
import { audioTokenAction } from "@/server/actions/live-class";
import { useSessionRecorder, type RecorderPlan } from "./use-session-recorder";

type Labels = Dictionary["live"]["audio"];
type Status = "connecting" | "connected" | "reconnecting" | "closed";

/**
 * Class audio for THIS device's connection (media plan M1; owner flow 2026-11-28). It connects by
 * itself when the page opens: a teacher starts speaking at once, a student hears the teacher at
 * once. When the server lets a student speak (after "ask to speak"), the microphone turns on by
 * itself; when that permission is withdrawn, LiveKit unpublishes it (server-enforced) and the
 * control disappears. The server decides everything: the token says whether the microphone may be
 * published, and only the media server can widen it later.
 *
 * Browsers may refuse to PLAY sound before the person has touched the page; then one large
 * "tap to listen" button appears.
 */
export function LiveAudio({
  connectionId,
  viewOnly,
  labels,
  resultMessages,
  recorder = null,
}: {
  connectionId: string;
  viewOnly: boolean;
  labels: Labels;
  resultMessages: Record<string, string>;
  /** Only for the recording teacher's primary device (M6). */
  recorder?: RecorderPlan | null;
}) {
  const router = useRouter();
  const roomRef = useRef<Room | null>(null);
  const sinkRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>("connecting");
  const [message, setMessage] = useState<string | null>(null);
  const [canPublish, setCanPublish] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [speakers, setSpeakers] = useState<string[]>([]);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [connectedRoom, setConnectedRoom] = useState<Room | null>(null);
  useSessionRecorder(connectedRoom, status === "connected" || status === "reconnecting", recorder, connectionId);

  /**
   * Phones switch their audio into "call" mode when the microphone starts, which can pause or
   * silence what was already playing: a student who was allowed to speak stopped hearing the
   * teacher (owner test, 2026-11-28). After every microphone change, resume playback; if the
   * browser refuses without a touch, show the "tap to listen" button.
   */
  const resumePlayback = useCallback(async (room: Room) => {
    try {
      await room.startAudio();
    } catch {
      // needs a touch: handled below
    }
    const elements = Array.from(sinkRef.current?.querySelectorAll("audio") ?? []);
    const results = await Promise.all(elements.map((el) => el.play().then(() => true, () => false)));
    setSoundBlocked(!room.canPlaybackAudio || results.includes(false));
  }, []);

  const setMic = useCallback(async (room: Room, on: boolean) => {
    try {
      await room.localParticipant.setMicrophoneEnabled(on);
      setMicOn(on);
      if (on) setMessage(null);
      await resumePlayback(room);
    } catch (error) {
      setMicOn(false);
      setMessage(error instanceof DOMException && error.name === "NotAllowedError" ? labels.micDenied : labels.failed);
    }
  }, [labels, resumePlayback]);

  const connect = useCallback(async () => {
    setStatus("connecting");
    setMessage(null);
    const result = await audioTokenAction(connectionId);
    if (result.status !== "ok" || !result.data) {
      setStatus("closed");
      setMessage(result.status === "error" ? (resultMessages[result.code] ?? labels.failed) : labels.failed);
      return;
    }
    // webAudioMix: play remote audio through Web Audio, which LiveKit recommends for mobile
    // browsers (keeps playing and keeps its volume when the microphone is opened).
    const room = new Room({ webAudioMix: true, audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    roomRef.current = room;

    room
      .on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind !== Track.Kind.Audio) return;
        const el = track.attach();
        // If the phone pauses it (e.g. when its own microphone starts), start it again.
        el.addEventListener("pause", () => {
          if (el.isConnected) void el.play().catch(() => setSoundBlocked(true));
        });
        sinkRef.current?.appendChild(el);
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((el) => el.remove()))
      .on(RoomEvent.ActiveSpeakersChanged, (active: Participant[]) => setSpeakers(active.map((p) => p.name || "—")))
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setSoundBlocked(!room.canPlaybackAudio))
      .on(RoomEvent.ConnectionStateChanged, (state) => {
        if (state === ConnectionState.Connected) setStatus("connected");
        else if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting) setStatus("reconnecting");
      })
      .on(RoomEvent.ParticipantPermissionsChanged, (_prev, participant: RemoteParticipant | LocalParticipant) => {
        if (participant !== room.localParticipant) return;
        const allowed = participant.permissions?.canPublish ?? false;
        setCanPublish(allowed);
        // Allowed to speak = the student asked to: open the microphone at once. Withdrawn: LiveKit
        // has already unpublished it; just reflect that.
        if (allowed && !viewOnly) void setMic(room, true);
        else setMicOn(false);
        router.refresh();
      })
      .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
        roomRef.current = null;
        setConnectedRoom(null);
        setStatus("closed");
        setMicOn(false);
        setSpeakers([]);
        if (reason === DisconnectReason.PARTICIPANT_REMOVED) setMessage(labels.removed);
        else if (reason === DisconnectReason.ROOM_DELETED) setMessage(labels.ended);
        else if (reason === DisconnectReason.DUPLICATE_IDENTITY) setMessage(labels.otherDevice);
        else if (reason !== DisconnectReason.CLIENT_INITIATED) setMessage(labels.failed);
        router.refresh();
      });

    try {
      await room.connect(result.data.url, result.data.token);
      setStatus("connected");
      setConnectedRoom(room);
      try {
        await room.startAudio();
      } catch {
        // Needs a touch first; the "tap to listen" button handles it.
      }
      setSoundBlocked(!room.canPlaybackAudio);
      const allowed = room.localParticipant.permissions?.canPublish ?? result.data.canPublishMicrophone;
      setCanPublish(allowed);
      if (allowed && !viewOnly) await setMic(room, true); // a teacher speaks from the start
    } catch {
      roomRef.current = null;
      setStatus("closed");
      setMessage(labels.failed);
    }
  }, [connectionId, labels, resultMessages, router, setMic, viewOnly]);

  // The page re-renders every few seconds (LiveRefresh) with fresh label objects, which gives
  // `connect` a new identity. The room must NOT follow that: connect once on mount, disconnect on
  // unmount only. The ref always holds the latest `connect` for the manual "reconnect" button.
  const connectRef = useRef(connect);
  useEffect(() => {
    connectRef.current = connect;
  });
  useEffect(() => {
    void connectRef.current(); // connecting on arrival is the point (no "join audio" step)
    return () => {
      roomRef.current?.disconnect();
      roomRef.current = null;
    };
  }, []);

  async function unlockSound() {
    if (roomRef.current) await resumePlayback(roomRef.current);
  }

  const live = status === "connected" || status === "reconnecting";

  return (
    <div className="live-audio" aria-live="polite">
      <div ref={sinkRef} hidden />
      {soundBlocked && live ? (
        <button type="button" className="button button-primary button-lg live-unlock" onClick={() => void unlockSound()}>
          {labels.tapToListen}
        </button>
      ) : null}
      <div className="live-audio-bar">
        <span className={status === "connected" ? "chip chip-success" : status === "closed" ? "chip chip-danger" : "chip chip-warning"} role="status">
          {status === "connected" ? labels.connected : status === "reconnecting" ? labels.reconnecting : status === "connecting" ? labels.joining : labels.disconnected}
        </span>
        {live ? <span className="muted">{speakers.length ? format(labels.speaking, { names: speakers.join(", ") }) : labels.nobodySpeaking}</span> : null}
        {live && canPublish && !viewOnly ? (
          <button type="button" className={micOn ? "button button-primary button-sm" : "button button-secondary button-sm"} aria-pressed={micOn} onClick={() => roomRef.current && void setMic(roomRef.current, !micOn)}>
            {micOn ? labels.micOn : labels.micOff}
          </button>
        ) : null}
        {status === "closed" ? (
          <button type="button" className="button button-primary button-sm" onClick={() => void connect()}>
            {labels.reconnect}
          </button>
        ) : null}
      </div>
      {live && viewOnly ? <p className="muted">{labels.viewOnly}</p> : null}
      {message ? (
        <p role="alert" className="muted">
          {message}
        </p>
      ) : null}
    </div>
  );
}
