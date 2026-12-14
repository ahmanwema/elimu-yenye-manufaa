import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { LiveAudio } from "@/components/live-audio";
import { LiveAutoJoin } from "@/components/live-auto-join";
import { LiveBoard } from "@/components/live-board";
import { LiveRefresh } from "@/components/live-refresh";
import { QuranHalaqa } from "@/components/quran-halaqa";
import { isLiveKitConfigured } from "@/env";
import { format } from "@/i18n/dictionaries";
import { getDictionary, getLocale } from "@/i18n/server";
import {
  correctRecordingParticipantsAction,
  endSessionAction,
  grantMicAction,
  grantWhiteboardAction,
  joinSessionAction,
  leaveSessionAction,
  lowerHandAction,
  postChatAction,
  raiseHandAction,
  removeParticipantAction,
  revokeMicAction,
  revokeWhiteboardAction,
  startSessionAction,
  startSessionRecordingAction,
  stopSessionRecordingAction,
} from "@/server/actions/live-class";
import { getCurrentActor } from "@/server/auth";
import { AuthorizationError } from "@/server/authz/policy";
import { getDb } from "@/server/db";
import { DomainError } from "@/server/services/errors";
import { getLiveSessionView } from "@/server/services/live-sessions";
import { whiteboardTeachers, whiteboardWriters } from "@/server/services/whiteboard";
import { boardMaterialPages, sessionMaterials } from "@/server/services/lesson-materials";
import { recorderPlan } from "@/server/services/session-audio";
import { activeSessionRecording, listSessionRecordings } from "@/server/services/session-recording";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getDictionary()).live.shellTitle, robots: { index: false } };
}

export default async function LivePage({ params }: PageProps<"/[locale]/live/[sessionId]">) {
  const dict = await getDictionary();
  return (
    <Suspense fallback={<p aria-busy="true">{dict.common.loading}</p>}>
      <LiveBody params={params} />
    </Suspense>
  );
}

// Live class page. Business state (status, teachers, waiting room, admission, raise hand, mic /
// whiteboard PERMISSIONS, chat, recording) plus class AUDIO for this browser's own device
// connection (media plan M1, LiveKit). No whiteboard or screen-share transport yet.
// Every control is a server action that re-authorizes; reload to see others' changes.
async function LiveBody({ params }: { params: PageProps<"/[locale]/live/[sessionId]">["params"] }) {
  const locale = await getLocale();
  const dict = await getDictionary();
  const l = dict.live;
  const { sessionId } = await params;
  const current = await getCurrentActor();
  if (current.state === "not-configured") return <p>{dict.common.notConfigured}</p>;
  if (current.state !== "signed-in") redirect(`/${locale}/sign-in?next=/${locale}/live/${sessionId}`);
  const db = getDb();
  const { actor } = current;

  let view;
  try {
    view = await getLiveSessionView(db, actor, sessionId);
  } catch (error) {
    if (error instanceof DomainError) return <p role="alert">{dict.results[error.code]}</p>;
    if (error instanceof AuthorizationError) return <p role="alert">{dict.markaz.notAllowed}</p>;
    throw error;
  }
  const { session, me, can } = view;
  const recording = can.startOrEnd ? await activeSessionRecording(db, session.id) : null;
  // A124: Primary, Co-Teacher and Markaz Admin may correct the participant list before finalization.
  const canCorrect = view.relation.primary || view.relation.coTeacher || view.relation.admin;
  const sessionRecordings = canCorrect ? await listSessionRecordings(db, actor, session.id) : [];
  const name = (n: string | null | undefined) => n ?? dict.markaz.unnamed;
  const results = dict.results;
  const loading = dict.common.loading;
  const joined = (me?.connections.length ?? 0) > 0;
  const canJoin = (session.status === "LIVE" || session.waitingRoomOpen) && !me?.removedAt && (me?.connections.length ?? 0) < 2;
  const isStudent = view.role === "STUDENT";
  // Which of my connections is THIS browser (set by joinSessionAction). Audio is offered only for it.
  const deviceId = (await cookies()).get(`lc_device_${session.id}`)?.value;
  const thisDevice = me?.connections.find((c) => c.id === deviceId) ?? null;
  const audioReady = session.status === "LIVE" && thisDevice !== null && !me?.removedAt && (!isStudent || me?.admission === "ADMITTED");

  const students = (view.participants ?? [])
    .filter((p) => p.role === "STUDENT" && !p.removedAt)
    // Asking to speak first (earliest first), then the rest.
    .sort((a, b) => (a.handRaisedAt?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.handRaisedAt?.getTime() ?? Number.MAX_SAFE_INTEGER));
  const live = session.status === "LIVE";
  // A171: a lesson of a Qur'an class is the halaqa (cards, each student's own page, private marks).
  const halaqa = session.classKind === "QURAN";
  const needsJoin = canJoin && thisDevice === null && (live || session.waitingRoomOpen);
  const canAskToSpeak = isStudent && live && thisDevice?.mode === "PRIMARY" && me?.admission === "ADMITTED";
  // Board (M3): everyone who has joined sees it; a teaching role writes from its primary device,
  // a student once allowed (A118). The server re-checks every stored stroke.
  const onPrimary = live && thisDevice?.mode === "PRIMARY" && !me?.removedAt;
  const boardWrite = Boolean(onPrimary && (can.authorWhiteboard || (isStudent && me?.admission === "ADMITTED" && me?.whiteboardGrantedAt)));
  const boardTurn = Boolean(onPrimary && can.authorWhiteboard);
  const writers = live && thisDevice && !halaqa ? await whiteboardWriters(db, session.id) : [];
  const teachers = live && thisDevice && !halaqa ? await whiteboardTeachers(db, session.id) : [];
  // Prepared pages (A163) come with the page: asked for from the browser, they waited behind the
  // other calls of joining (one browser's server actions run one at a time).
  const boardShown = live && thisDevice && !me?.removedAt && !halaqa;
  const shownMaterialPages = boardShown ? await boardMaterialPages(db, session.id) : [];
  // (A writer the service does not count as teaching simply gets no library: never a failed page.)
  const library = boardShown && boardTurn ? await sessionMaterials(db, actor, session.id).catch(() => null) : null;
  // M6 (A160): the recording teacher's primary device records the lesson audio for the replay.
  const recorder = onPrimary && can.authorWhiteboard ? await recorderPlan(db, actor, session.id) : null;

  // Owner flow (2026-11-28): the classroom first (board, audio, one control each) and everything
  // else under "More". Every control is still a server action that re-authorizes.
  return (
    <div className="classroom">
      <div className="classroom-head">
        <a href={`/${locale}/markaz/${session.tenantId}/classes/${session.classId}`}>{l.backToClass}</a>
        <div className="row">
          <h1 className="page-title">{session.className}</h1>
          {live ? <span className="badge badge-danger">● {dict.dashboard.liveNow}</span> : <span className="badge badge-muted">{l.sessionStatuses[session.status]}</span>}
          {session.title ? <span className="muted">{session.title}</span> : null}
          {live && view.recording.inProgress ? <span className="badge badge-warning">● {l.recordingBadge}</span> : null}
          {can.startOrEnd && session.status === "SCHEDULED" && session.startOpen ? (
            <ActionForm action={startSessionAction} submitLabel={l.start} pendingLabel={loading} messages={results} inline>
              <input type="hidden" name="sessionId" value={session.id} />
              <input type="hidden" name="locale" value={locale} />
            </ActionForm>
          ) : null}
          {can.startOrEnd && live ? (
            <ActionForm action={endSessionAction} submitLabel={l.end} pendingLabel={loading} messages={results} variant="secondary" inline>
              <input type="hidden" name="sessionId" value={session.id} />
            </ActionForm>
          ) : null}
        </div>
      </div>

      {live || session.waitingRoomOpen ? <LiveRefresh /> : null}
      {session.status === "SCHEDULED" ? <p className="muted">{session.waitingRoomOpen ? l.waitingRoom : l.notOpenYet}</p> : null}
      {me?.removedAt ? (
        <p role="alert" className="callout">
          {l.removed}
        </p>
      ) : null}
      {needsJoin ? <LiveAutoJoin sessionId={session.id} joiningLabel={l.joiningClass} retryLabel={l.retry} messages={results} /> : null}
      {isStudent && me?.admission === "WAITING_FOR_SLOT" ? <p className="callout">{l.admissions.WAITING_FOR_SLOT}</p> : null}

      {halaqa ? (
        <section className="card" aria-labelledby="halaqa">
          <h2 id="halaqa">{l.halaqa.heading}</h2>
          {live && thisDevice && !me?.removedAt && (!isStudent || me?.admission === "ADMITTED") ? (
            <QuranHalaqa sessionId={session.id} myProfileId={actor.profileId} teacher={!isStudent} locale={locale} labels={l.halaqa} surahHeading={dict.quran.reader.surahHeading} />
          ) : (
            <p className="muted">{live ? l.joiningClass : l.notOpenYet}</p>
          )}
        </section>
      ) : (
      <section className="card board" aria-labelledby="board">
        <h2 id="board" className="visually-hidden">
          {l.boardHeading}
        </h2>
        {live && thisDevice && !me?.removedAt ? (
          <LiveBoard sessionId={session.id} connectionId={thisDevice.id} myProfileId={actor.profileId} canWrite={boardWrite} canTurnPages={boardTurn}
            writers={writers}
            teachers={teachers}
            initialMaterialPages={shownMaterialPages}
            initialLibrary={library}
            prepareHref={boardTurn ? `/${locale}/markaz/${session.tenantId}/classes/${session.classId}/materials` : null}
            labels={l.board}
          />
        ) : (
          <div className="board-surface">
            <p className="muted">{live ? l.joiningClass : l.boardSoon}</p>
          </div>
        )}
      </section>
      )}

      {audioReady && thisDevice ? (
        isLiveKitConfigured() ? (
          <LiveAudio connectionId={thisDevice.id} viewOnly={thisDevice.mode === "VIEW_ONLY"} labels={l.audio} resultMessages={results} recorder={recorder} />
        ) : (
          <p className="muted">{l.audio.notConfigured}</p>
        )
      ) : null}

      {canAskToSpeak && me ? (
        <div className="ask-to-speak">
          {me.micGrantedAt ? (
            halaqa ? null : <p className="callout">{l.youMaySpeak}</p>
          ) : me.handRaisedAt ? (
            <>
              <p className="muted">{l.handWaiting}</p>
              <ActionForm action={lowerHandAction} submitLabel={l.lowerHand} pendingLabel={loading} messages={results} variant="secondary">
                <input type="hidden" name="participantId" value={me.id} />
              </ActionForm>
            </>
          ) : (
            <ActionForm action={raiseHandAction} submitLabel={l.raiseHand} pendingLabel={loading} messages={results}>
              <input type="hidden" name="sessionId" value={session.id} />
            </ActionForm>
          )}
        </div>
      ) : null}

      {view.participants && can.controlMic && !halaqa ? (
        <section className="card" aria-labelledby="participants">
          <h2 id="participants">
            {l.studentsHeading2} ({students.length})
          </h2>
          {students.length === 0 ? (
            <p className="muted">{l.noStudentsYet}</p>
          ) : (
            <ul className="list participant-list">
              {students.map((p) => (
                <li key={p.id} className={p.handRaisedAt ? "row participant asking" : "row participant"}>
                  <strong>{name(p.profile.displayName)}</strong>
                  {p.handRaisedAt ? <span className="badge badge-warning">{l.handRaised}</span> : null}
                  {p.micGrantedAt ? <span className="badge badge-success">{l.micGranted}</span> : null}
                  {p.admission === "WAITING_FOR_SLOT" ? <span className="muted">{l.admissions.WAITING_FOR_SLOT}</span> : null}
                  {live && p._count.connections > 0 && p.admission === "ADMITTED" && can.controlWhiteboard ? (
                    <ActionForm
                      action={p.whiteboardGrantedAt ? revokeWhiteboardAction : grantWhiteboardAction}
                      submitLabel={p.whiteboardGrantedAt ? l.revokeWb : l.grantWb}
                      pendingLabel={loading}
                      messages={results}
                      variant="secondary"
                      inline
                    >
                      <input type="hidden" name="participantId" value={p.id} />
                    </ActionForm>
                  ) : null}
                  {live && p._count.connections > 0 && p.admission === "ADMITTED" ? (
                    <ActionForm
                      action={p.micGrantedAt ? revokeMicAction : grantMicAction}
                      submitLabel={p.micGrantedAt ? l.revokeMic : l.grantMic}
                      pendingLabel={loading}
                      messages={results}
                      variant={p.micGrantedAt ? "secondary" : "primary"}
                      inline
                    >
                      <input type="hidden" name="participantId" value={p.id} />
                    </ActionForm>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      <details className="card classroom-more">
        <summary>{l.more}</summary>

        <h3>{l.teachersHeading}</h3>
        <ul className="list">
          {view.teachers.map((t, i) => (
            <li key={i}>
              {name(t.name)} — {l.teacherRoles[t.role]}
            </li>
          ))}
        </ul>

        <h3>{l.yourPermissions}</h3>
        <p>{l.participantRoles[view.role]}</p>
        {view.role === "MARKAZ_ADMIN" ? <p className="muted">{l.permOperational}</p> : null}
        <ul className="list">
          {me?.connections.map((c) => (
            <li key={c.id} className="row">
              <span>{l.deviceModes[c.mode]}</span>
              <ActionForm action={leaveSessionAction} submitLabel={l.leave} pendingLabel={loading} messages={results} variant="secondary" inline>
                <input type="hidden" name="connectionId" value={c.id} />
              </ActionForm>
            </li>
          ))}
        </ul>
        {canJoin && thisDevice === null && !needsJoin ? (
          <ActionForm action={joinSessionAction} submitLabel={l.join} pendingLabel={loading} messages={results} inline>
            <input type="hidden" name="sessionId" value={session.id} />
          </ActionForm>
        ) : null}

        {view.participants && (can.controlWhiteboard || can.operate) ? (
          <>
            <h3>{l.participantsHeading}</h3>
            <p className="muted">
              {session.liveCapacity !== null
                ? format(l.slots, { occupied: view.occupiedSlots ?? 0, capacity: session.liveCapacity })
                : format(l.slotsUnlimited, { occupied: view.occupiedSlots ?? 0 })}
            </p>
            <ul className="list">
              {view.participants.map((p) => (
                <li key={p.id} className="row">
                  <strong>{name(p.profile.displayName)}</strong>
                  <span className="muted">{l.participantRoles[p.role]}</span>
                  <span className="muted">{format(l.connectedDevices, { count: p._count.connections })}</span>
                  {p.whiteboardGrantedAt ? <span className="badge">{l.wbGranted}</span> : null}
                  {p.removedAt ? <span className="muted">{l.removed}</span> : null}
                  {p.role === "STUDENT" && !p.removedAt && live ? (
                    <>
                      {can.controlWhiteboard ? (
                        <ActionForm
                          action={p.whiteboardGrantedAt ? revokeWhiteboardAction : grantWhiteboardAction}
                          submitLabel={p.whiteboardGrantedAt ? l.revokeWb : l.grantWb}
                          pendingLabel={loading}
                          messages={results}
                          variant="secondary"
                          inline
                        >
                          <input type="hidden" name="participantId" value={p.id} />
                        </ActionForm>
                      ) : null}
                      {p.handRaisedAt && can.controlMic ? (
                        <ActionForm action={lowerHandAction} submitLabel={l.lowerHand} pendingLabel={loading} messages={results} variant="secondary" inline>
                          <input type="hidden" name="participantId" value={p.id} />
                        </ActionForm>
                      ) : null}
                      {can.operate ? (
                        <ActionForm action={removeParticipantAction} submitLabel={l.remove} pendingLabel={loading} messages={results} variant="secondary" inline>
                          <input type="hidden" name="participantId" value={p.id} />
                        </ActionForm>
                      ) : null}
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}

        <h3>{dict.media.recordingsHeading}</h3>
        <p>{view.recording.inProgress ? l.recordingOn : l.recordingOff}</p>
        {isStudent && view.recording.inProgress && view.recording.myAudioIncluded !== null ? (
          <p className="muted">{view.recording.myAudioIncluded ? l.myAudioIncluded : l.myAudioExcluded}</p>
        ) : null}
        {live && session.recordingEnabled && can.screenShare && !view.recording.inProgress ? (
          <ActionForm action={startSessionRecordingAction} submitLabel={l.startRecording} pendingLabel={loading} messages={results}>
            <input type="hidden" name="sessionId" value={session.id} />
            <label>
              <input type="checkbox" name="noticeConfirmed" required /> {l.recordingNotice}
            </label>
          </ActionForm>
        ) : null}
        {recording ? (
          <ActionForm action={stopSessionRecordingAction} submitLabel={l.stopRecording} pendingLabel={loading} messages={results} variant="secondary" inline>
            <input type="hidden" name="recordingId" value={recording.id} />
          </ActionForm>
        ) : null}
        {sessionRecordings.map((r) => (
          <div key={r.id}>
            <h4>{l.recordingParticipantsHeading}</h4>
            <ul className="list">
              {r.participants.map((p) => (
                <li key={p.studentProfileId} className="row">
                  <span>{name(p.student.profile.displayName)}</span>
                  <span className="muted">{p.excludedAt ? l.excludedLabel : p.audioIncluded ? l.audioIn : l.audioOut}</span>
                  {!p.excludedAt && !r.mediaFinalizedAt && r.status === "DRAFT" ? (
                    <ActionForm action={correctRecordingParticipantsAction} submitLabel={l.removeFromRecording} pendingLabel={loading} messages={results} variant="secondary" inline>
                      <input type="hidden" name="recordingId" value={r.id} />
                      <input type="hidden" name="remove" value={p.studentProfileId} />
                    </ActionForm>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ))}

        <h3>{l.chatHeading}</h3>
        {view.chat.length === 0 ? (
          <p className="muted">{l.noChat}</p>
        ) : (
          <ul className="list">
            {view.chat.map((m) => (
              <li key={m.id}>
                <span className="muted">
                  {name(m.author.displayName)} ({l.participantRoles[m.authorRole]}):
                </span>{" "}
                {m.body}
              </li>
            ))}
          </ul>
        )}
        {live && joined && (!isStudent || me?.admission === "ADMITTED") ? (
          <ActionForm action={postChatAction} submitLabel={l.send} pendingLabel={loading} messages={results}>
            <input type="hidden" name="sessionId" value={session.id} />
            <label htmlFor="chatBody">{l.chatLabel}</label>
            <textarea id="chatBody" name="body" maxLength={2000} rows={2} required />
          </ActionForm>
        ) : null}
      </details>
    </div>
  );
}
