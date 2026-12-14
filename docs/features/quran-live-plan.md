# Plan: live Qur'an halaqa in a Markaz class (A171)

**Status: APPROVED (owner, 2026-12-14) and built; migration applied to DEV.** Written 2026-12-13 from the owner's request and answers the same day. What was built, and where it differs from the plan: §10.

## 1. What the owner asked for

- A teacher **starts a Qur'an class** and it opens in **Live**; the students join it there.
- **One teacher, many students.** The teacher sees **a card for every student**, like Google Meet: the Mus-haf page that student has open, their name under it, and whether they are present.
- The teacher **clicks a card to attend to that student**, and clicks another card to move on.

### Owner answers (2026-12-13)

| Question | Answer |
|---|---|
| When one student reads, who hears? | **Everyone (halaqa).** The others hear the reading and the teacher's corrections. |
| Who chooses each student's page? | **The student.** Each opens the page they are working on; the teacher sees it and can turn it while attending to them. |
| Which students? | **The students of a Markaz class** (e.g. Masjid Sheikh Rabii). The platform-wide "Qur'an teacher" of stage Q2 comes later. |
| First stage includes | **Cards, audio and mistake marks** with a mistake count per page. "My pages" and "the student has fixed it" come later. |

### What this changes

- **A165 / Q-4** said a live Qur'an lesson is **one-to-one**, started by the student's platform Qur'an teacher. A171 adds the **group halaqa in a Markaz class**, which is what is built first. The one-to-one lesson with a platform Qur'an teacher stays in the plan for stage Q2/Q3.
- **Unchanged:** every mark is one mistake; more than three on a page recommends "repeat this page"; marks are private to the student, their teachers and their guardian; **no audio is recorded in a Qur'an lesson** (A165's exception to A160); the Mus-haf text is never modified; a page a student may open follows the juz sign-off gate (A169).

## 2. How it works

### Starting

1. A class gets a **kind**: `GENERAL` (today's classes) or `QURAN`. The Markaz Admin chooses it when creating or editing a class.
2. The teacher starts a lesson for a `QURAN` class exactly as today (start now, or a scheduled lesson). The lesson page shows the **halaqa** layout instead of the whiteboard.
3. A `QURAN` lesson is **never recorded**, even in an Option C Markaz: the start refuses `recordingEnabled` and the browser recorder is not mounted.

### The student

- Sees the Mus-haf reader (the existing one from stage Q1) and picks their page by surah, juz or page number. Only pages open under the juz sign-off can be chosen.
- The page they have open is sent to the server (debounced), so the teacher's card follows it.
- Their own marks from this lesson appear on their page as the teacher makes them, with the mistake count; more than three shows "Repeat this page is recommended".
- Can **raise their hand** (exists).
- When the teacher attends to them: a banner "The teacher is listening to you" and their **microphone opens** (the existing mic grant). Everyone in the lesson hears them.

### The teacher

- **Grid of cards**, one per admitted student:
  - a small render of the page the student has open (or "has not chosen a page yet");
  - the student's name;
  - a dot: green = connected now, grey = not connected; a hand when the hand is raised;
  - a frame on the card being attended to.
- **Click a card → focus view** for that student:
  - their page large, with the mark tools: **line** (under a word) and **circle**, and **remove a mark**;
  - the mistake count for that page in this lesson;
  - previous / next page (turns the *student's* page; they see it turn);
  - the student's microphone is granted; the previous student's is withdrawn (one student at a time, already enforced by the database);
  - "Back to all students" returns to the grid; the mic stays with that student until the teacher gives it to someone else or takes it back.
- The teacher's own microphone works as in any lesson.

## 3. Data (one ADDITIVE migration, server-only tables)

| Change | Purpose |
|---|---|
| `enum ClassKind { GENERAL, QURAN }` and `classes.kind ClassKind NOT NULL DEFAULT 'GENERAL'` | A Qur'an class. Existing classes stay `GENERAL`. |
| `live_session_participants.quran_page INT NULL` (CHECK 1–604) and `quran_page_at` | The page each student has open. Written only by the student (their own row) or by the teacher turning it in focus. |
| `quran_marks` (id, tenant_id, session_id, student_profile_id, page, shape `LINE`/`CIRCLE`, `points` jsonb in page units 0..1, created_by_id, created_at, deleted_at, deleted_by_id) | One row = one mistake. Removing a mark sets `deleted_at` (kept as history, not counted). |
| CHECK / trigger | A mark's session must belong to a `QURAN` class; its student must be a participant of that session. |

All new tables are server-only (deny-by-default RLS, no browser grants), like every table so far.

## 4. Authorization (`src/server/authz`)

| Action | Who |
|---|---|
| Set my open page | The student, own participant row, session LIVE, page open under the juz gate. |
| Turn a student's page | The session's teaching roles (Primary, Co-Teacher, Substitute). |
| Attend to a student (= mic grant) | Same as today's mic grant. |
| Add / remove a mark | The session's teaching roles, while the session is LIVE. A mark is removed only by a teacher. |
| Read a student's marks | That student; the teachers of that class; the Markaz Admin; the student's guardian (ACTIVE parent link, A27). **Never another student.** |
| The grid (all students' pages and presence) | The session's teaching roles and the Markaz Admin. Students never receive other students' pages. |

## 5. Live updates (Supabase Realtime, private channels)

The whiteboard already uses a private channel authorized by a SQL function and `realtime.messages` policies (migration `20261128000100`). Two more topics, same pattern:

- `qh:<session>` — **teachers only**: "student X opened page N", "hand raised", "focus moved". The server is still the authority; the message only says "look again".
- `qm:<session>:<student>` — **that student and the teachers**: "a mark was added / removed on page N".

Presence uses the existing connection rows (A122), refreshed as today.

## 6. Not in this stage

"My pages" for the student, the teacher's "amejirekebisha", a guardian screen (the data and the rule exist, the screen does not), the platform Qur'an teacher and open registration (Q2), marks anchored to words (marks are page coordinates; the page layout is fixed, so they stay in place on every screen size).

## 7. Acceptance criteria

1. A Markaz Admin can create a `QURAN` class; existing classes are unchanged.
2. Starting a lesson for a `QURAN` class opens the halaqa layout for teacher and students; recording cannot be turned on for it.
3. A student chooses a page (only juz-signed pages); within ~2 s the teacher's card shows that page.
4. The teacher sees one card per admitted student with name, page, present/absent dot and raised hand.
5. Clicking a card grants that student the mic and withdraws it from the previous one; every participant hears the reader.
6. A line or circle the teacher draws appears on that student's page (theirs only) and the count goes up by one; removing it lowers the count; more than three shows "repeat this page".
7. Another student cannot read, receive or infer a classmate's marks or page — enforced by the server and by the Realtime policies, tested.
8. Sw / en / ar strings; RTL correct.

## 8. Tests

- Services on PGlite: class kind; page set/turn rules; mark add/remove/count; every refusal (another student, a parent without an active link, an ended session, a `GENERAL` class, a closed page).
- Realtime authorization function: topic access per role.
- Unit: mistake count and "repeat" threshold; card state.
- Migration parity: `compare-schema.mjs` "No differences" after the DEV apply.
- Manual on the deployed app: one teacher (JSK-DP21 for marks) and two student phones.

## 9. What needs the owner's go-ahead

1. **Approval of this plan** (A171).
2. **Applying the migration to DEV** — the deployed app uses DEV.
3. Commit, push and deploy, as before.

## 10. As built (2026-12-14)

- **Migration** `20261214000100_quran_halaqa` (ADDITIVE), applied to DEV; `compare-schema.mjs` "No differences" (53 tables / 572 columns / 270 constraints / 164 indexes / 38 enums / 14 policies / 18 functions / 11 triggers / 106 grants). It adds `ClassKind`, `classes.kind`, `live_session_participants.quran_page(_at)` (CHECK 1–604), `quran_marks` (server-only; CHECKs on page, two points, deleted pair) and three triggers: a mark needs a QURAN lesson and a STUDENT participant; a QURAN session can never be recording-enabled; a recording of a QURAN lesson is refused. `app.live_quran_access` and the `live_quran_receive` / `live_quran_send` policies on `realtime.messages` were created on DEV.
- **One Realtime topic, not two.** Only `qm:<session>:<student>` exists: that student (admitted) receives, the teaching roles receive and send, nobody else (not the Markaz Admin, not a classmate). The teacher's cards are **polled** every 2 s from `GET /api/live/<session>/halaqa` (a route, so a poll never waits behind the teacher's marks in the server-action queue); students poll every 5 s and are nudged at once over their own topic when a mark is added or removed or their page is turned. The planned `qh:<session>` topic was not needed.
- **Services** `src/server/services/quran-halaqa.ts`: `setMyQuranPage`, `turnStudentPage`, `addQuranMark`, `removeQuranMark`, `listQuranMarks`, `halaqaView`. Pure rules and shared types: `src/lib/quran-halaqa.ts` (`repeatRecommended`: more than 3; `markFromDrag`). Pages follow the juz gate (`canOpenQuranPage`). Marking needs a teaching role (Primary, Co-Teacher, Substitute); the Markaz Admin sees the cards but does not mark or turn pages.
- **Recording:** `startAdHocSession` / `createScheduledSession` force `recordingEnabled = false` for a QURAN class, `prepareAutoRecording` skips it (so an Option C Markaz does not record), and the class page hides the recording checkbox. Changing a class's kind is refused while one of its lessons is LIVE; changing to QURAN clears `recordingEnabled` on its planned lessons.
- **Screens:** the class forms have "Kind of class"; the Live page shows the halaqa instead of the board for a QURAN lesson (`src/components/quran-halaqa.tsx`): the teacher's card grid (small page, name, present dot, raised hand, mistakes, "listening"), the focus view (big page, line / circle / remove, previous / next page, "stop listening"), and the student's reader (page by number, prev/next or surah; "the teacher is listening to you"; own marks and count; "repeat" above three). `MushafPage` gained `children`, drawn in the sheet's own box, so marks sit on the same words on every screen.
- **Tests:** `tests/services/quran-halaqa.test.ts` (15). Full suite **1,093/1,093 in 64 files**; lint and typecheck clean; build passes.
- **Not yet done:** a run with real people (one teacher with the JSK-DP21, two student phones) on the deployed app; commit, push and deploy.

