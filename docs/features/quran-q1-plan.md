# Stage Q1 plan: Qur'an content and self-study

**Status: APPROVED and IMPLEMENTED, 2026-12-08** (owner answers A, B, C and the five authorizations: DECISIONS A169 and the thirty-seventh authorization). Migration 32 is applied to DEV and the first full sync ran there. Not yet deployed. What was built, and where it differs from the plan below, is in [§10](#10-as-built-2026-12-08).

Requirements: A165–A168 in [../../DECISIONS.md](../../DECISIONS.md). Feature overview: [quran.md](quran.md).

## 1. What Q1 delivers

1. **The Mus-haf.** All 604 pages of the Madina 15-line Hafs Mus-haf, with tajwid colours.
   - The pages come from the Quran Foundation Content API and are kept in our own database by Content Sync.
   - Only the Super Admin can change them. Any signed-in person can read them.
2. **A Qur'an item in the navigation, and a reader.**
   - The reader has a surah list and a juz list, and turns pages.
   - On a phone it fills the width; Arabic stays sharp at any zoom.
3. **Super Admin content tools** at `/platform/quran`:
   - sync status, and a "sync now" button;
   - a sign-off of each juz against the printed Mus-haf (A37);
   - reciters, and the audio pieces for each surah.
4. **Self-study.** The student opens a surah and plays a piece, while its words are highlighted on the page.
   - The piece plays once, then waits for the student.
   - "Next" moves to the next piece; "Repeat" plays the same piece again.
   - The student's place is remembered.
   - Self-study is free (A167).

**Not in Q1:** Qur'an teachers, requests, payment, recordings (Q2); the live darsa with marks (Q3); open registration (see §8, question C).

## 2. Verified facts this plan builds on (2026-12-08)

All of these were checked from this machine with the owner's production keys.

- **Access.** OAuth2 `client_credentials` gives a token valid for 3,600 s.
  - Scopes `content.quran.read` and `content.sync.read` are granted; scope `content` is refused.
  - The secret stays on the server.
- **Mushaf 19 ("QCF V4 Tajweed").** It is the Madina 15-line layout.
  - Every word carries `page_number`, `line_number`, `position`, `code_v2` (the glyph for the page font) and `text_uthmani`.
  - Page 3 uses lines 1–15, and page 582 starts at 78:1, the start of juz 30.
- **Fonts.** One colour font per page, about 100 KB each (`p3.woff2` is 98,924 bytes), in COLRv1 format:
  `https://verses.quran.foundation/fonts/quran/hafs/v4/colrv1/woff2/p{N}.woff2`.
  - Page 3, drawn with this font in headless Chrome, matched the printed page: 2:6–2:16 on 15 lines, in tajwid colours.
- **Content Sync.**
  - `GET /content/api/v4/resources/sync?bootstrap=true&resources=mushafs:19` returned a `RESOURCE_CREATE` mutation with a `snapshot_url` and a `next_sync_token`.
  - Snapshots replace a resource whole. `ROW_CREATE`, `ROW_UPDATE` and `ROW_DELETE` change one row. `next_sync_token` is stored only after the last page.
- **Terms (Developer Terms, 2026-11-20).**
  - Content may be kept longer than a week **only** through Content Sync, with a sync **at least every 7 days**.
  - Font files may be cached or bundled while the owner's Developer Console account is active and Quran Foundation is credited.
  - The text must never be modified.
  - Data files, including a public repository, count as redistribution and are not allowed.
- **Caution.** QUL notes that the V4 tajwid fonts are being proofread. This is why the juz sign-off in §4.3 is a hard gate.

## 3. Data (migration 32, ADDITIVE)

All the new tables are **server-only**: RLS is on, with no policies and no grants to `anon` or `authenticated`. They are reached through Prisma behind `src/server/authz`, like every table so far.

| Table | Contents |
|---|---|
| `quran_sync_state` | One row per synced resource (`quran_core:1`, `mushafs:19`): sync token, last success, last error, sequence. |
| `quran_chapters` | 114 rows: number, Arabic name, `bismillah_pre`, verse count, page range. |
| `quran_verses` | 6,236 rows: key (`2:255`), surah, ayah, juz, hizb, page in mushaf 19. |
| `quran_words` | Words of mushaf 19, keyed by page, line and position: verse key, `code_v2`, `text_uthmani`, kind (word or ayah end). |
| `quran_pages` | 604 rows: first and last verse, juz, line count, font object key and SHA-256 of the font. |
| `quran_juz_signoffs` | 30 rows at most: juz, who signed off, when, a note, and the font checksums signed. If a page font changes, its juz signoff becomes invalid. |
| `quran_reciters` | Name, the note on permission to use the recordings, and whether the reciter is active. |
| `quran_audio_pieces` | Reciter, surah, order, first word and last word (verse key and position), the text typed by the Super Admin (A166), audio object, duration and status. |
| `quran_study_positions` | Per person, reciter and surah: the last piece and when it was played. Private to that person. |

**Storage.**
- New private bucket **`quran-fonts`**: the 604 page fonts, copied by the sync. They are served to signed-in readers by our own route, so a reader's page views never reach a third party.
- New private bucket **`quran-audio`**: audio/mpeg or audio/mp4, at most 2 MiB per piece. Signed links are short-lived and each one is checked again, as `correction-clips` and `lesson-materials` are.

## 4. Server

### 4.1 Sync (`src/server/services/quran-sync.ts`)

- `syncQuranContent()` follows the documented algorithm:
  - bootstrap when there is no token, otherwise incremental;
  - follow `next_page_url`;
  - apply each mutation in sequence order;
  - fetch the snapshot for `RESOURCE_CREATE` and `RESOURCE_INVALIDATE`;
  - store `next_sync_token` only after the last page.
- Each run writes inside one transaction per resource, so a failed run leaves the last good copy in place.
- Fonts:
  - fetch a page's font when its page is new or its words changed;
  - store its SHA-256;
  - a changed checksum invalidates that juz's sign-off.
- Calls are bounded: exponential backoff with jitter on `429`, a fresh token on `401`, and no unbounded loops.
- It runs in three ways:
  - from a **"Sync now"** button on `/platform/quran` (Super Admin only);
  - from a script `scripts/quran-sync.mjs`, for the first load;
  - **weekly by a scheduled job**, which needs authorization (§9). If the last success is more than 7 days old, `/platform/quran` shows a warning.
- Every run is recorded in `audit_events`.

### 4.2 Reading (`src/server/services/quran.ts`)

- `getPage(actor, page)` returns 15 lines of words, the surah-name and bismillah heading rows (derived from `bismillah_pre` and the empty line slots), the juz, and a font URL with the checksum in it.
- `listSurahs` and `listJuz` provide the navigation.
- Font route `GET /api/quran/font/[page]`:
  - signed-in only;
  - streams from `quran-fonts`;
  - `Cache-Control: private, max-age=31536000, immutable`, because the URL carries the checksum.
- **Gate:**
  - a page is readable by anyone except the Super Admin **only if its juz is signed off** (§4.3);
  - the Super Admin always sees every page, with a "not yet verified" banner on unsigned juz.

### 4.3 Juz sign-off (A37)

- On `/platform/quran`, the Super Admin opens a juz and compares it, page by page, with a printed Madina tajwid Mus-haf, then signs it off.
- The sign-off records who, when, and the checksum of every page font in that juz.
- If a sync later changes one of those fonts, that juz is hidden again until it is signed off again.

### 4.4 Reciters and audio pieces (Super Admin)

- Creating a reciter requires a note saying where the recordings come from and that their use is permitted.
- **Bulk upload per surah:**
  - the browser uploads straight to `quran-audio` through signed upload URLs (the A163 pattern);
  - the server checks each object's type and size, then marks it ready.
- For each piece, the Super Admin chooses its words by tapping the first and the last word on the page. The words come from `quran_words`, and positions inside an ayah are allowed.
  - **The text of the piece is typed by the Super Admin** (A166).
  - The words chosen pre-fill a suggestion, and the Super Admin confirms or edits it.
  - Saving is refused if the pieces of a surah overlap or leave gaps. Ordering follows the words.
- A preview player plays a piece with its words highlighted.

### 4.5 Self-study (`src/server/services/quran-study.ts`)

- `startSurah(actor, reciter, surah)` returns the remembered piece, or the first one.
- `pieceAudioUrl` is checked again on every call and signed for 120 s.
- `recordPosition(actor, piece)` stores only that person's own place.
- No other person can read another person's position: not a teacher, not an admin, not a guardian. Nothing in self-study is shared (quran.md).

## 5. Interface

- **Navigation:** a **"Qur'an"** item (an open-book icon) after Live, for every signed-in person with an ACTIVE role, and for the Super Admin. New key `quran` in `NAV_KEYS`. The phone bar still holds at most 5 items (`bottomNav`).
- **`/quran`:** surah and juz lists, with the last place the person read.
- **`/quran/page/[n]`:**
  - 15 lines, each justified across the width, drawn with that page's font;
  - surah-name and bismillah headings;
  - swipe or arrows to turn pages; pinch to zoom (as the A163 board does).
- **Self-study bar** at the foot of the page: reciter, ▶ / ⏸, **Repeat**, **Next**, and "piece 3 / 12". The current piece's words are highlighted on the page and its typed text is shown. On reaching a piece on the next page, the page turns by itself.
- **Credit** on every Qur'an page and on `/terms`: "Quran data and fonts provided by Quran Foundation", with a link, and the reciter's name.
- **Strings:** every string goes in the sw/en/ar dictionaries; logical CSS properties are used. The Mus-haf lines are always RTL, whatever the language of the interface.

## 6. Acceptance criteria

1. After the first sync, the database holds 114 chapters, 6,236 verses and 604 pages, every page font is stored with its checksum, and `quran_sync_state` has a token for both resources.
2. A second sync with no remote changes writes nothing and keeps the token valid.
   - An incremental `ROW_UPDATE` replaces only that row.
   - `RESOURCE_INVALIDATE` reloads the whole resource.
   - A failure in the middle of a run keeps the old copy.
3. Pages 1, 2, 3, 50, 293, 582 and 604 drawn on our site match the printed Madina tajwid Mus-haf: the same words on the same lines, and the headings in the right places.
4. A person who is not the Super Admin cannot open any page of an unsigned juz.
   - That holds for the page, the font route and the API.
   - Signing off the juz opens it.
   - A changed font checksum closes it again.
5. Only the Super Admin can sync, sign off, create reciters or upload pieces. Every one of those actions refuses anyone else, and each is recorded in `audit_events`.
6. A piece that is too large or of the wrong type is refused. Overlapping or gapped pieces in a surah cannot be saved.
7. A student plays a surah:
   - each piece plays once and waits;
   - Next and Repeat work;
   - the words of the current piece are highlighted;
   - the place is remembered after reload and on another device.
8. Audio links expire after 120 s and are refused to a signed-out person.
9. No browser request goes to `quran.foundation` or any other third party while a student reads or plays.
10. The new tables have no browser grants. RLS tests prove `anon` and `authenticated` read nothing.
11. The phone layout works at 360 px; Arabic stays sharp at 300% zoom; the interface works in sw, en and ar.
12. The Quran Foundation secrets do not appear in the repository, in the client bundle or in logs. The secrets scan finds 0 matches.

## 7. Tests

- **Unit:**
  - the line builder: 15 lines, the heading slots, and pages 1 and 2 with 8 lines;
  - the sync mutation reducer: every mutation type, ordering, and the token stored only at the end;
  - piece validation: overlap, gaps, cross-page pieces;
  - the font URL and its checksum;
  - navigation with the `quran` key.
- **PGlite db/RLS:**
  - migration 32 applies on top of 31;
  - the tables are server-only;
  - the constraints hold: unique page, line and position; the juz range 1–30; the sign-off belongs to its juz.
- **Services with a mocked Quran Foundation:**
  - bootstrap, incremental, invalidate, `429`/`401` handling and a failure in the middle;
  - the juz gate for each role;
  - only the Super Admin can write;
  - positions are private to each person.
- **Auth safety:** `tests/unit/auth-safety.test.ts` pins the new `"use server"` exports.
- **Real DEV** (after the DEV apply is authorized): one real sync of `mushafs:19` and `quran_core:1`, then counts and checksums.
- **E2E (local build against DEV):**
  - the Super Admin syncs, signs off juz 30 and uploads 3 pieces for An-Naba';
  - a student on a phone opens An-Naba', plays, repeats and goes next, reloads, and lands on the same piece;
  - the student is refused a page from juz 1, which is unsigned;
  - the network log shows no third-party request.

## 8. Questions for the owner

- **A. Reciter audio.** The Quran Foundation API also offers complete recitations, with ayah audio and word timings. Using them would mean nothing to upload, but they are whole ayahs, not the shorter pieces you chose. Keep "the Super Admin uploads the pieces" (A165), or also allow choosing a Quran Foundation reciter, with the pieces cut by the word timings?
- **B. Juz gate.** Keep the proposed rule that students see a juz only after the Super Admin has checked it against the print? It is safest. The alternative is to open all 604 pages now with a "being verified" notice.
- **C. Open registration** (A166) for students with no Markaz. Is it part of Q1, so they can self-study from the first day, or a separate small stage after Q1? It touches sign-in and A65, so a separate stage is proposed.

## 9. Authorizations asked for

Each one is separate (CLAUDE.md rule 2):

1. **Write the Q1 code and migration 32 locally**, with the tests above.
2. **Apply migration 32 to the DEV Supabase project**, and create the private buckets `quran-fonts` and `quran-audio`.
3. **Add the Quran Foundation keys to Vercel** (production environment only), and deploy.
4. **A weekly scheduled sync** (a Vercel Cron job calling a secret-protected route). This is the first scheduled job in the project (open question 59), and the terms require it.
5. **One local commit** when Q1 is done and the tests pass. A push follows only after a separate approval and the secrets scan.

## 10. As built (2026-12-08)

**Answers applied (A169).**
- **A:** both kinds of reciter. An uploaded reciter has pieces that the Super Admin records. A Quran Foundation reciter uses the surah recitation file, cut by the word timings. With no pieces saved it plays one ayah at a time, and the Super Admin may cut finer pieces.
- **B:** the juz gate as proposed.
- **C:** open registration is a separate stage after Q1.

**Code.**

| Part | Where |
|---|---|
| Sync | `src/server/services/quran-sync.ts` and `src/server/quran/qf-client.ts` |
| Reading and the juz gate | `src/server/services/quran.ts` |
| Reciters, pieces, self-study and audio permissions | `src/server/services/quran-recitation.ts` (one file instead of the planned `quran-study.ts`) |
| Rules | `src/server/authz/quran.ts` |
| Actions (15, pinned in `auth-safety`) | `src/server/actions/quran.ts` |
| Routes (font, uploaded piece audio, Quran Foundation audio relay) | `src/app/api/quran/*` |
| Scheduled sync | `src/app/api/cron/quran-sync` and `vercel.json` |
| Pages | `/[locale]/quran`, `/[locale]/quran/page/[n]`, `/[locale]/platform/quran` and its reciter editor |
| Pure page layout | `src/lib/quran-layout.ts` |

**Data.**
- Migration 32 `20261208000100_quran_q1` is ADDITIVE: 13 server-only tables, RLS on, no policy, no browser grants.
- Two private buckets: `quran-fonts` (font/woff2) and `quran-audio` (audio/mpeg or audio/mp4), each limited to 2 MiB.

**Differences from the plan, found on the real data.**
- **The order of words on a line is reading order, not the synced `position_in_line`.** On 2,376 lines of mushaf 19, `position_in_line` has gaps or repeats, or numbers a line's first word last. On page 604, "وَلَمۡ" of 112:4 is numbered 14 on a line of 5 words. `line_number` and `position_in_page` are consistent on all 604 pages, and reading order within a line equals `position_in_page`.
- **The layout checksum orders rows completely**, by page, line, ayah, word and id. Repeated positions would otherwise make it unstable and close a juz with no change. After this change the checksums on DEV were recomputed once: 227 pages changed, and a second pass changed none. No juz was signed then.
- **The scheduled sync runs daily (02:15 UTC), not weekly.** That is still inside the 7-day rule.
- **Each run does what fits in its time.** The first bootstrap took about 300 s against DEV from the development machine. Fonts are copied by the next run: the second run copied 604 fonts (about 51 MB) in 241 s. A run with no changes takes about 23 s.
- **The Quran Foundation audio is relayed by our server**, with Range requests and allowed hosts only. Audio is never stored, and no browser contacts a third party.

**Verified.**
- Local: 1,050/1,050 tests in 61 files, lint, typecheck and build.
- DEV:
  - migration 32 applied, and `compare-schema` reports no differences (52 tables);
  - 114 surahs, 6,236 ayahs, 83,665 words and 604 pages;
  - 604 fonts in `quran-fonts`, and both resources hold a sync token;
  - the cron route refuses a missing or wrong secret (404).
- A headless browser against the local build and DEV, as Super Admin, opened pages 1, 2, 3, 50, 582, 600 and 604. It found the headings, bismillah, ayah markers and tajwid colours drawn, no third-party request and no HTTP error.

**Not yet verified.** These wait on the owner:
- the juz sign-off against the printed Mus-haf, which only the Super Admin may attest;
- the first reciter;
- a student studying on a real phone.

Page loads from the development machine take 8–15 s, against 16–18 s for existing pages. That is the network to eu-central-1 (230–360 ms per round trip), not Q1.

### 10.1 Waqf frames hidden (2026-12-09, owner's choice)

The QCF V4 page fonts draw a frame or ring, in colour-palette entry 14 only, around the last haraka (or tanwin, or silah) of a word followed by a waqf sign: the part dropped when stopping there. Checked on 20 pages: 82 of 83 framed words carry a waqf sign; waqf words without a frame already end in a sukun. The printed Madina Mus-haf has no such frames, so the owner chose to hide them. `mushafPaletteRule` (`src/lib/quran-layout.ts`) gives each page font an `@font-palette-values` palette: the font's own light palette with entry 14 transparent. Only a colour changes; the glyphs and the Qur'an text do not, and the juz checksums are unaffected (the font bytes are the same).

### 10.2 Page fit and zoom (2026-12-09)

- **Fit:** glyph widths differ between page fonts, so at one fixed size 598 of 604 pages had a line wider than the sheet. `MushafPage` measures the widest line once the fonts are in and scales the whole page's type by that one factor (`--mushaf-fit`); checked on all 604 pages, none overflows.
- **Zoom (owner's request):** at 100% the page keeps its 15 printed lines. Zoomed in (+, up to 300%), the page no longer widens: the words of consecutive lines flow as one paragraph that wraps inside the same width, so the reader scrolls down, never sideways. Surah headings and the bismillah stay as their own blocks; reading order is unchanged.

### 10.3 Piece editor: hear before saving, whole ayahs before a piece (2026-12-09)

- **Players:** for a Quran Foundation reciter every saved piece has a ▶ button, and the piece being chosen can be heard before it is saved ("Listen to this piece"). `pieceEditor` returns the relayed surah file and each ayah's timing; `pieceWindow` (now in `src/lib/quran-layout.ts`) computes the window in the browser. Playback stops on the exact frame of the window's end, as in the student's reader. The first play of a surah waits for the file through our relay, shown as "Loading audio…"; a stop while loading stays silent.
- **fillBefore** (owner's report: tapping نَعۡبُدُ in 1:5 made one piece of 1:1 → 5:2): when the chosen word is in a later ayah than where the next piece starts, the editor offers, ticked by default, "make each ayah before it a piece of its own". `addPiece` then saves one piece per ayah up to that ayah (a start inside an ayah ends with that ayah) and the chosen piece from the first word of its ayah. Every window is checked before anything is saved.

### 10.4 Piece editor: frozen page, removing a piece from the middle (2026-12-09)

- **Layout (owner's requests):** on a wide screen (≥ 960 px) the editor is a **fixed workspace** below the top bar and beside the rail, so scrolling never moves it (the document itself does not scroll there). It is centred at the width of every other page (`--content-max`), however wide the screen. The top line holds the way back and the heading; the how-to text is hidden. The Mus-haf page fills the height left: it is as wide as that height allows (a full page is about 1.76 times as tall as it is wide, via a size container), so the **whole page** is always visible. Beside it are the add card (where the next piece starts; the chosen end; the piece text; then "Add piece" with "Fill the rest" beside it), the message, and the piece list, which is the only part that scrolls. On a phone everything stacks: the card under the page, and the list capped at 70% of the screen height. Each piece has ▶ and **Remove**; the old "Remove the last piece" button is gone (`removeLastPiece` → `removePiece({ pieceId })`).
- **Gaps:** pieces never overlap and are numbered in reading order, but removing one from the middle leaves a **gap**. `pieceGaps` (`src/lib/quran-layout.ts`) finds them; the next piece always fills the **first** gap. It starts where the gap starts and may not end after it (`nextEnd`; the server refuses `invalid_input`). The list shows the gap as a dashed "Open: ayah … → …" entry, and the editor warns while one is being filled. "Fill the rest" fills every gap, one piece per ayah, ending a piece just before the next saved one. Students hear the saved pieces as they are, so a gap left open skips those words for them.
- **Renumbering:** a piece added inside a gap, or a removal, renumbers the surah in one transaction. Every ordinal is first raised by 100,000, then set to its place in reading order, so the `(reciter, surah, ordinal)` unique index never sees a clash. A student's saved place is an ordinal and may move by a piece after an edit.

### 10.5 Copying pieces to another reciter (2026-12-09)

- **Why:** the owner cuts a surah once (Husary Muallim) and wants a second reciter (Muhammad Siddiq al-Minshawi, **Murattal**, Quran Foundation recitation 9: the solo recitation, not 168 "with kids") to get the same pieces without cutting again. Recitation 9 has word segments for all 6,236 ayahs (checked 2026-12-09).
- **How:** `copyPieces({ fromReciterId, toReciterId, chapter? })` copies each piece's words, text and ordinal. A Quran Foundation target's windows are computed from **its own** word timings (`pieceWindow`), never copied. One surah, or every surah the source has. A surah the target already has pieces for is skipped, and so is one where a window cannot be computed (no timings). An uploaded target gets the pieces without audio. The editor shows "Copy pieces from another reciter" when another reciter has pieces.
- **It is a copy, not a link:** pieces cut later on the source are not copied by themselves. "Copy every surah they have" again copies only the surahs the target does not have yet. Reciters pause in different places, so the owner should listen to the copied pieces.

### 10.6 Student player: one row of icons, play on, tap an ayah (2026-12-09)

- **Why (owner's report):** on a phone the study card took more than half the screen and covered the Mus-haf, so the highlighted piece could not be seen.
- **Player:** while studying, the card gives way to one row at the foot of the screen, held over the page above the bottom bar. It holds icon buttons only: previous, play/pause, next, repeat, **play on**, the position ("4/10") and close. Each button keeps its name as `aria-label` and `title`. The icons are inline SVG and are not mirrored for Arabic (media controls keep their direction). The piece text is gone from the player, because the page shows the piece. The reciter credit moves under the page. A short note (loading, "repeat the piece…", errors) shows above the row only when there is one.
- **Play on** (`continuous`, off by default): a piece no longer waits at its end; the next one follows. For a Quran Foundation surah file that continues from where the last piece ended, playback runs on without a seek. The surah's end stops it with the usual message. Off, A165's "play once, then wait" is unchanged.
- **Tap an ayah:** while studying, the words are buttons, and a tap plays the piece that holds the word (`inPiece`). A word of another surah on the page opens that surah for study, starting at that piece. With no study open, a tap does nothing, so reading is never interrupted.
- **Highlight:** the piece playing has a stronger amber background with an underline. It is scrolled to the middle when it is off screen or under the player. The page still turns by itself.
- **Fix found while testing:** an ayah tapped while the surah file was still loading was overridden by the first piece's start. The start position is now kept in one ref and read when the metadata arrives.
