# Live Class media phase — plan (LiveKit audio + Supabase Realtime whiteboard)

Status: **PROPOSED (2026-11-26)** — written for owner review. Nothing here is implemented, installed or
migrated. It builds on A154 (vendor choice) and lifts A130 ("no media transport, no SDK") only once the
owner authorizes it, phase by phase.

What exists already (docs/features/live-class.md, "Implemented foundation"): sessions, join/leave per
device (PRIMARY / VIEW_ONLY), admission and live capacity, raise hand, one-student-mic with handoff,
whiteboard write grants, removal, attendance from connection intervals, chat, recording participants.
All of that is **business state only**. This phase connects it to real audio and a real board without
changing any of those rules: the database stays the authority, the vendors only carry media.

## 1. Principles

1. **The server decides, the vendor enforces.** Every permission comes from the existing services
   (`getMyDeviceCapabilities`, `grantMic`, `revokeMic`, `grantWhiteboard`, …). The new code turns that
   decision into a LiveKit token grant or a Supabase Realtime policy — never the reverse.
2. **Privacy by construction (CLAUDE.md rule 5).** A student without mic permission cannot publish audio
   because LiveKit refuses it, not because the button is hidden. A person outside the session cannot
   join the board channel because Realtime authorization refuses it.
3. **One identity per device.** The LiveKit identity is the `connectionId` (not the profile), so a
   VIEW_ONLY device never holds publish rights (A121) and attendance stays per connection.
4. **Vendor code behind an adapter.** `src/server/rtc/` exposes `issueAudioToken`, `setPublish`,
   `removeFromRoom`, `closeRoom`; tests use a fake. Swapping or self-hosting LiveKit later touches one file.
5. **Pilot caveats are designed in (A154):** whiteboard strokes carry a sequence number, are drawn in
   sequence order, and a late or reconnecting student re-syncs from a stored snapshot.

## 2. Architecture

```
            server actions (authz first)                       vendors
 browser ──joinSession──▶ live-sessions.ts ──▶ rtc adapter ──▶ LiveKit token (JWT, short TTL)
    │                     grantMic / revokeMic ──▶ rtc adapter ──▶ LiveKit UpdateParticipant(canPublish)
    │                     removeParticipant / endSession ──▶ RemoveParticipant / DeleteRoom
    │
    ├── LiveKit room "lc_<sessionId>"  ◀── audio only (microphone source)
    │        └── webhook participant_left ──▶ /api/livekit/webhook ──▶ leaveSession (presence)
    │
    └── Supabase Realtime private channel "wb:<sessionId>"  ◀── strokes {seq, author, points…}
             ├── realtime.messages RLS: read = admitted participant; send = whiteboard writer
             └── teacher client batches strokes ──▶ appendWhiteboardStrokes ──▶ live_whiteboard_strokes
                                                          ▲
                              late join / gap / reconnect ┘ loadWhiteboard(sessionId, afterSeq)
```

### 2.1 Audio (LiveKit)

- **Token:** a new server action `getAudioTokenAction(connectionId)` re-checks capabilities and mints a
  token for room `lc_<sessionId>`, identity `connectionId`, `canSubscribe: true`, `canPublishData: false`,
  `canPublish` only when `publishMic` is true, `canPublishSources: [MICROPHONE]`. Short TTL; LiveKit
  refreshes it on reconnect through the same action.
- **Mic grant / revoke / handoff (A117, A138):** after the existing transaction commits, the service
  calls `UpdateParticipant` for the student's PRIMARY connection. LiveKit unpublishes automatically when
  `canPublish` is withdrawn (pilot §1, verified in docs). Handoff = revoke A then grant B.
- **Removal / end:** `removeParticipant` → `RemoveParticipant` for each open connection; `endSession`
  and `closeStaleSessions` → `DeleteRoom`.
- **Presence:** a signed LiveKit webhook (`participant_left`, `participant_joined`) closes or confirms the
  connection row, so a closed tab or lost phone no longer stays "present" until someone presses Leave.
  This makes attendance (A122/A132) trustworthy. Signature verified with the API secret; unknown rooms
  and identities are ignored; the handler is idempotent.
- **Browser:** "Join audio" button (needed anyway for autoplay rules), mute/unmute for whoever may
  publish, speaking indicator, connection-quality dot, reconnect banner.

### 2.2 Whiteboard (Supabase Realtime)

- **Channel:** private broadcast channel `wb:<sessionId>` (the pilot's public channel is not reused,
  A118). Authorization is RLS on `realtime.messages` calling a `SECURITY DEFINER` function
  `live_whiteboard_access(topic, write boolean)`: read for an admitted, non-removed participant of a LIVE
  session; send for a teaching role or a student with `whiteboard_granted_at` set.
- **Stroke model:** `{ seq, strokeId, author, tool (pen | eraser | clear), color, width, points[] }`.
  Only the board owner (the teacher's PRIMARY device) assigns `seq`. Points are sent in small chunks
  while drawing so students see the line grow.
- **Ordering and gaps:** receivers buffer by `seq` and draw in order. A gap older than ~1 s triggers
  `loadWhiteboard(sessionId, afterSeq)`; a reconnect or late join loads the whole board first.
- **Persistence:** the teacher's client sends finished strokes in batches (every ~2 s and on stroke end)
  to `appendWhiteboardStrokes`, which checks the connection is PRIMARY and may write, then inserts into
  the new server-only table `live_whiteboard_strokes` (tenant-scoped, composite FK to the session,
  unique `(session_id, seq)`), each stroke with its timestamp and page number. What happens to the
  board after the session is §6 Q1.
- **Input:** Pointer Events (mouse, touch, pen with pressure), so the JSK-DP21 tablet (A170) should work without
  special code — to be confirmed by the device test plan (docs/testing/device-compatibility.md).

**Known limits, accepted or to be decided:**
- Realtime checks the policy when a client **joins** the channel (and on token refresh), not on every
  message. A student whose write grant is revoked could keep sending until then. Mitigation: receivers
  ignore strokes from authors not in the current writer list (pushed with each grant change), and the
  server refuses to persist them — so the stored board is always correct.
- RLS cannot tell two devices of the same person apart. The VIEW_ONLY rule for the board is therefore
  enforced by the client and by `appendWhiteboardStrokes` (which checks the connection), not by Realtime.
- The pilot measured Supabase Realtime at p50 ≈ 550–670 ms on a phone. Fine for writing; not for audio.

## 3. Phases

| Phase | Scope | Needs |
|---|---|---|
| **M0 — Setup** ✅ done locally 2026-11-26 | LiveKit Cloud project (Build plan, free). Env vars `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` in `.env.local` and Vercel (never committed). Install `livekit-client` and `livekit-server-sdk` (pinned, the pilot used 2.22.4 / 2.19.1). `src/server/rtc/` adapter + fake. | Owner: create the LiveKit project and add the keys; authorize the install. |
| **M1 — Audio** ✅ done locally 2026-11-26 | Token action, teacher speaks, students hear; mic grant / revoke / handoff enforced in LiveKit; removal and end close the room; audio controls on the live page. | — |
| **M2 — Presence** ✅ code done 2026-11-28 (webhook URL to be added in LiveKit Cloud) | `/api/livekit/webhook` (proxy matcher excludes `api/`), signature check, closes connections; reconnect handling. | Owner: add the webhook URL in LiveKit Cloud. |
| **M3 — Whiteboard** ✅ done 2026-11-28 (DEV migration 27 applied) | Migration 26 (ADDITIVE): `live_whiteboard_strokes` + `live_whiteboard_access()` + `realtime.messages` policies. Canvas component, stroke protocol, ordering, persistence, re-sync, clear/undo by the teacher, student write grant. | Owner: authorize the migration and its DEV apply. |
| **M4 — Classroom layout** ✅ first version 2026-11-28 (owner one-click flow) | Teacher view: board takes the screen, compact toolbar, participant drawer. Student view: board + hand / mic button. Phone: fullscreen board, bottom controls. i18n sw/en/ar, RTL (the board itself is never mirrored). | — |
| **M5 — Verification** | Unit tests (token grants per role/device, stroke ordering, gap detection, webhook idempotency); real-DEV tests for the Realtime policies; manual two-device test (PC teacher + phone student) on Wi-Fi **and 4G**. | Owner: one phone for the manual test. |
| **M6 — Board replay with audio** ✅ code done 2026-11-28 (A160; DEV migration 28 + bucket pending) | Teacher-voice egress to Supabase Storage, replay player that redraws strokes in time with the audio (§6 Q1). | Owner: Q1a, Q1b; Option C enabled for the Markaz. |

Each phase ends with `npm run check`, build, a PROGRESS.md entry, and a commit/push only when authorized.

## 4. Acceptance criteria

1. A teacher starts a session and speaks; an admitted student on a phone hears them within ~1 s.
2. A student without mic permission cannot publish audio even with a modified client (LiveKit refuses).
3. Granting B's mic while A holds it: A goes silent and B can speak, without either reloading.
4. A VIEW_ONLY device hears and sees the board but can never publish or draw.
5. A removed participant is disconnected from audio and board at once; ending the session closes both.
6. Closing a tab without pressing Leave ends that connection within ~30 s (webhook), and attendance
   reflects it.
7. Every stroke the teacher draws appears on each student's board in the right order; a student who
   joins late or loses connection for 10 s ends up with exactly the teacher's board.
8. A person who is not an admitted participant of the session cannot subscribe to `wb:<sessionId>`
   (real-DEV test).
9. Strokes from a student whose write grant was revoked are neither shown by others nor stored.
10. Swahili, English and Arabic UI; Arabic layout mirrors, the board does not.

## 5. Cost (LiveKit Cloud list prices, pilot §3)

Build plan: $0/month, 5,000 participant-minutes, 100 concurrent connections. One 60-minute class with a
teacher and 25 students uses ~1,560 participant-minutes, so the free plan covers about three such
classes a month; beyond that $0.0005 per participant-minute (~$0.78 for that class) or the Ship plan
($50/month, 150,000 minutes). Supabase Realtime is included in the current Supabase plan within its
message quotas. Recording egress is not part of this phase.

## 6. Out of scope here / owner questions

- **Out of scope of M0–M5:** recording (LiveKit egress, see M6), screen share (A119), correction clips
  from live audio (A53 rolling buffer), video, a production scheduler for `closeStaleSessions`.
- **Q1 — answered in principle (owner, 2026-11-26): the board is kept, and the student finds it WITH
  SOUND** — the board redraws in time while the teacher's voice plays (like a video, but built from the
  stored strokes plus an audio file, so it stays small on a phone). Consequences, to confirm before
  that phase starts:
  - It is a session recording, so under existing decisions it needs **Option C** for the Markaz (A123)
    and the consent rules (A125/A126). This does not change them.
  - **Proposal Q1a:** record **only the teacher's voice** by default (LiveKit track egress of the
    teaching participant). Student voices — and with them most consent questions about minors — stay
    out; a student speaking with the mic is not in the replay. Recording everyone is the alternative.
  - **Proposal Q1b:** viewers follow the chat readers (A120): enrolled students with access, teachers,
    Markaz Admin; parents do not see it.
  - Cost: LiveKit audio egress $0.005/min after 60 free minutes a month (≈ $0.30 per 60-minute class),
    plus Supabase Storage for the audio file (≈ 30 MB per hour at 64 kbit/s).
  - Delivered as its own phase **M6 — Board replay with audio**, after M3, because it needs egress to
    Supabase Storage (S3 API) and a replay player. M3 already stores stroke timestamps so nothing is lost
    for sessions taught before M6.
- **Q2 — answered (owner, 2026-11-26):** a student with whiteboard permission writes on the **same
  board** as the teacher (own colour; the teacher can undo or clear it).
- **Q3.** LiveKit region: LiveKit Cloud picks the nearest edge automatically; confirm no data-residency
  requirement for audio (it is not stored in this phase).

## 7. M1 as built (2026-11-26)

- `src/server/services/live-audio.ts`: `issueAudioToken` (caller's own connection, grant from
  `getMyDeviceCapabilities`, fail closed) and `syncSessionAudio` (pushes the stored state to the room:
  setPublish per open connection, drops removed / left devices, closes the room when the session is no
  longer LIVE). If withdrawing the mic fails at LiveKit, the device is disconnected instead; a failed
  grant is reported to the caller as an error.
- Actions (`src/server/actions/live-class.ts`): join sets an httpOnly cookie `lc_device_<sessionId>` that
  tells the page which connection is this browser; leave, grant/revoke mic, remove and end call
  `syncSessionAudio`; new `audioTokenAction(connectionId)` (does not refresh the page).
- `src/components/live-audio.tsx` (client): "Join audio" (user gesture for autoplay), connection state,
  who is speaking, mute/unmute only when the server allowed publishing, "turn on sound" when the browser
  blocks playback, messages for removed / room closed / joined elsewhere / mic blocked.
- **Owner test 2026-11-28:** audio heard end to end (teacher → student) on the deployed app.
- **Known limits until M2:** a closed tab stays "connected" in our tables until Leave or the webhook
  (M2); a membership or enrollment that lapses mid-session is enforced at the next token, not
  instantly; `closeStaleSessions` (not scheduled) does not close the LiveKit room — LiveKit closes an
  empty room itself.

## 8. M3 as built (2026-11-28)

- Migration `20261128000100_live_whiteboard` (applied to DEV, schema parity "No differences"):
  `live_whiteboard_strokes` (server-only, `seq` unique per session, `stroke_id` idempotent, pages closed by a
  CLEAR, shape CHECKs), `app.live_whiteboard_access(topic, write)` and the Realtime Authorization policies
  `live_whiteboard_receive` (SELECT) / `live_whiteboard_send` (INSERT) on `realtime.messages`.
- `src/server/services/whiteboard.ts`: `storeWhiteboardStroke` (device must have `writeWhiteboard`: teaching
  role or allowed student, PRIMARY device, LIVE), `listWhiteboardStrokes` (participants only; current page, or
  everything after `afterSeq`), `whiteboardWriters`. Actions `whiteboardStoreAction`, `whiteboardStrokesAction`
  (no page refresh).
- `src/components/live-board.tsx`: 16:9 board, normalised coordinates, 4 pen colours, eraser, clear (teaching
  roles), page counter, full screen. Live chunks numbered and redrawn in chunk order; finished strokes stored and
  ordered by `seq`; catch-up on join, on (re)subscribe, on a `seq` gap and every 15 s; polling every 3 s if the
  channel fails; live strokes from non-writers ignored. The board never mirrors in Arabic.
- The teacher's participant list has "Let write" next to "Let speak" (same board, A118 / Q2).
- Verified against DEV with two real browsers (local production build): the viewer saw the teacher's stroke
  ~0.3 s after it ended and the stored board after a reload; from Node with real tokens a teacher's broadcast
  reached the viewer and a Markaz Admin's was refused by Realtime Authorization.
- Not yet: viewing a stored board after the session (pages / replay with voice, §6 Q1 → M6), undo.

## 9. M2 as built (2026-11-28)

- `POST /api/livekit/webhook` (excluded from the locale proxy): verified with `receiveLiveKitWebhook` (LiveKit's
  signed JWT carrying the body's SHA-256; unsigned / tampered / foreign → 401), then `handleMediaEvent`:
  `participant_left` / `participant_connection_aborted` close that device's connection at the event time through
  `closeConnectionFromMediaServer` (same hand-over, grant and seat rules as "leave"); `room_finished` closes every
  connection still open in the session. Only `lc_<session>` rooms and connection-id identities of THAT session
  are acted on; idempotent; a connection is never closed before it opened.
- Attendance (A122/A132) now ends at the moment a device really left. A device that drops for longer than
  LiveKit's resume window is closed; its page re-joins by itself (LiveAutoJoin) on the next refresh.
- **Owner action:** LiveKit Cloud → Settings → Webhooks → add `https://elimu-yenye-manufaa.vercel.app/api/livekit/webhook`,
  signing key = this project's API key.

## 10. M6 as built (2026-11-28, A160)

- **Recording:** in an Option C Markaz, starting a lesson puts it in recording-enabled mode (`prepareAutoRecording`,
  `recordsLessons`) and starts the whole-session recording at once (`autoStartRecording`; a recording problem never
  blocks the lesson). Badge "● This lesson is recorded" for everyone.
- **Capture (teacher's browser):** `use-session-recorder.ts` mixes, with Web Audio, the teacher's microphone, the
  other teaching roles and only the students `recorderPlan` lists (consent at capture, A125), and records one-minute
  pieces (WebM/Opus, or MP4/AAC on Safari). Each piece is reserved first (`beginRecordingChunk`: the server fixes its
  offset with its own clock and signs an upload URL to the private `recordings` bucket), uploaded, then confirmed
  (`finishRecordingChunk` checks the stored size). Migration `20261128000200_recording_audio_chunks`.
- **Replay:** `/[locale]/live/[sessionId]/replay` (`session-replay.ts`): after the lesson, class readers (A120) get
  the audio pieces (signed, 2 h) and every stroke with its time; `replay-player.tsx` redraws the board in time with
  the audio (each stroke drawn over 0.4 s), play / pause, scrubber, previous / next page. Revoked / rejected / deleted
  recordings: board only. Parents: no. "▶ Replay" on the class page for ended lessons (students now see ended lessons).
- **Limits:** a browser closed abruptly loses at most the current piece; the teacher's page must stay open for the
  audio to be recorded; strokes appear at the time they were stored (end of the stroke), not point by point.

## 11. Board pages (2026-11-29, A161)

- **Pages, not wiping:** a teaching role taps "＋" for a fresh page or taps a page in the strip to bring it back; the
  class follows. Stored as a `PAGE` row (its `page` is the page shown from then on); a stroke belongs to the page
  shown when the server stores it. Page rules live in `src/lib/board-pages.ts` (`pageAfter`, `boardPages`).
- **Layout:** big board, and a strip of thumbnails at the inline end (under the board, scrolling sideways, below
  700 px). Full screen covers both.
- **Replay timing:** `drawn_ms` (pen down → sending, client stopwatch) lets the replay draw each stroke over the time it
  took, ending at the server receive time, in step with the audio. Strokes from before this have no timing and are
  drawn over 0.4 s.
- **Timeline clock:** a server action can wait seconds in the browser's action queue, so neither the piece reservation
  nor the stroke store marks the real moment. Browsers measure the server clock through `/api/time` and report the
  piece's real start (`MediaRecorder.onstart`) and the stroke's finishing time; the server accepts them within a short
  window.

## 12. Lesson preparation: books and notes on the board (2026-11-29, A163)

- **Preparation page** (`/[locale]/markaz/[tenantId]/classes/[classId]/materials`): the class's teachers and its Markaz
  Admin upload one PDF (up to 30 MB, 300 pages) or several pictures of notes. The teacher's browser turns every page
  into one picture (pdf.js; 1400 px wide, WebP or JPEG, at most 3 MiB) and uploads it through a signed link to the
  PRIVATE `lesson-materials` bucket. The PDF never leaves the device. The server checks each stored picture before it
  counts; the material is usable once every page arrived.
- **On the board:** "📖 Book / notes" opens a prepared page as a new board page (a `PAGE` row with
  `material_page_id`); ‹ › step through the book; going back to a board page repeats what it shows. The picture lies
  under the ink, so the eraser only takes ink; a yellow see-through highlighter (`#RRGGBBAA`) was added.
- **Phones:** a book page fills the width and scrolls; zoom 100/150/200 %, pinch-zoom for students. The teacher's place
  on the page goes out on the channel (`view`) and phones follow it until the student scrolls by hand ("↓ Back to the
  teacher").
- **Privacy:** a student sees a page only after it was shown in a lesson they may see (live: a participant not removed;
  ended: a replay reader). The picture address `/api/lesson-pages/<page>?s=<session>` re-authorizes on every load and
  redirects to a five-minute signed link. Students never get the file.
- **Where we stopped:** read from the board rows: the last page shown, and per lesson the pages it went through. The
  "📖" window opens each material at that page ("▶ Continue at page N").
