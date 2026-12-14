# Feature: Qur'an darsa

**Status:**
- The requirements are **APPROVED**: these are the owner's answers of 2026-12-01, recorded as A165 in [../../DECISIONS.md](../../DECISIONS.md).
- **Stage Q1 is APPROVED and IMPLEMENTED (2026-12-08, A169):** content sync, the juz sign-off gate, reciters and self-study. It is applied to DEV and not yet deployed. As built: [quran-q1-plan.md §10](quran-q1-plan.md#10-as-built-2026-12-08).
- The technical design below for the later stages (Q2 onward) is still **PROPOSED**; no code is written for them until the owner approves a stage.
- The questions left open are listed at the end.

## Purpose

One Qur'an darsa for the whole platform. Every Markaz uses the same Qur'an, and so does a student who has no Markaz. It is learned in three ways:

1. **Live with a teacher.**
   - The Mus-haf page appears on every student's screen.
   - A student reads while the teacher follows along.
   - The teacher marks mistakes on that student's own copy of the page with a line or a circle.
   - No audio or video is kept. What is kept is the page with the teacher's marks and the number of mistakes on it.
2. **Self-study by following a reciter.**
   - The Super Admin uploads short audio pieces: one ayah, or part of an ayah.
   - The student opens a surah and a piece plays. The student repeats it, then taps "Next" for the following piece, at their own pace.
3. **Recording for the student's Qur'an teacher.**
   - A piece is shown and the student taps record.
   - The recording goes to the student's chosen Qur'an teacher, who listens to it.

## Owner answers (2026-12-01)

| Topic | Answer |
|---|---|
| Riwaya and Mus-haf | **Hafs**, **Madina Mus-haf with 15 lines** (604 pages). The owner has Mus-haf PDFs. Whether to use them or a Qur'an data source/API is still to be discussed (see "Mus-haf source" below). |
| Reciter audio | The **Super Admin** uploads the reciter and the pieces. |
| Who sees the marks | The **student** and their **guardian** ("msimamizi"), if they have one. Every student has **their own private page of marks**, even when many study together in one class. |
| Counting mistakes | **Every mark (a line or a circle) is one mistake.** The teacher can delete a mark made in error. More than three mistakes on a page means **"repeat this page" is recommended**. |
| The student's Qur'an teacher | A teacher **separate** from the class teachers; **a way to choose them** will be designed. |
| Who may use it | **Any student of any Markaz, and a student with no Markaz.** |

### Second answers (2026-12-01)

| Topic | Answer |
|---|---|
| A student with no Markaz | **Open registration, for the Qur'an darsa only.** |
| Who may be a Qur'an teacher | Only teachers **approved by the Super Admin**. A Qur'an teacher **may belong to any Markaz** (or another Markaz than the student's). |
| Choosing a teacher | The student sends a request; **the teacher accepts it**. |
| Payment | **Yes, studying with a Qur'an teacher is paid.** How is still to be decided: see Q-8. |
| Who starts a live Qur'an darsa | **The student's Qur'an teacher, one-to-one.** |
| The guardian and recordings | **Yes**: the guardian can also listen to the student's recordings. |
| Pieces of an ayah | **The Super Admin types the text of each piece and arranges the order.** |
| "Has the student fixed it?" | **The teacher decides.** |

### Third answers (2026-12-08)

| Topic | Answer |
|---|---|
| Mus-haf | The owner proposes the **colour-coded tajwid Mus-haf** (مصحف التجويد الملون), from a PDF they hold, **divided into the 30 juz**. **Or a tajwid Mus-haf API**, if a suitable one exists. See "The owner's PDF" below. |
| Who sets the Qur'an teacher's price | **The teacher.** |
| How often | **Monthly.** |
| Who receives and confirms payment | **The payment-verification account** (the role that confirms payments). Which account, the platform's or the teacher's Markaz's, is still to be confirmed (Q-10). |
| Self-study | **Free at first.** Later, a **small monthly amount, like giving sadaqa**, will be charged. |

### Fourth answers (2026-12-08)

| Topic | Answer |
|---|---|
| Mus-haf | **Use a tajwid Mus-haf data source/API** (better than the PDF). See "Owner decision and data sources". |
| Who verifies Qur'an payments | **The Super Admin** verifies payments to Qur'an teachers. A Markaz's own payments stay with **its Finance Officer** (A140). |
| Payment stops | **A 7-day grace period**, then the paid Qur'an teacher service pauses. |

## Where it sits

- **Navigation:** a **Qur'an** item with its own icon, after Live, for every signed-in student, teacher and Markaz Admin. A student with no Markaz sees it as well.
- **Content is platform-wide**, not per Markaz. This covers the Mus-haf pages, the ayah map, reciters and audio pieces. Only the Super Admin can change it. Any signed-in person can read it.
- **A person's own work is private.** That means marks, mistake counts, recordings and the teacher's replies. The authorization rules are in [Privacy](#privacy).

## Mus-haf source (to decide together)

Before production use, the source must pass the verification review required by A37 and open question 11. Three options:

| | A. The owner's PDFs | B. A downloadable Qur'an data set, hosted by us | C. A live Qur'an API, called at run time |
|---|---|---|---|
| What we get | Page pictures, like a book under A163. | The text laid out page by page as in the Madina 15-line print. Typically this means fonts made per page plus the position of every ayah and word. | Text, pages and audio fetched from a third party on every use. |
| Knows where each ayah is on the page | **No**, unless we add an ayah map for those exact pages. | **Yes.** | Yes. |
| Sharp when zoomed on a phone | As sharp as the picture (≈1400 px wide, as in A163). | Yes: text drawn by the font. | Yes. |
| Works offline / cacheable | Yes. | Yes. | Limited; it depends on their terms. |
| Third party sees our users' use | No. | No. | **Yes**: every page view reaches them. |
| Effort | Least: the A163 pipeline exists. | More: a renderer for the page layout. | Medium, plus keys, rate limits and terms. |
| Risk | Provenance and permission of the PDFs; no ayah positions. | The data set's licence must allow our use. | Outages, terms changes, privacy. |

**Recommendation:**
- Prefer **B**, if a data set's licence allows it. Knowing where every ayah sits is what lets us:
  - highlight the piece being played in self-study;
  - attach each mistake to its ayah;
  - show "your mistakes in Al-Baqarah 2:255" later.
- If no licence fits, use **A**: the owner's PDF, provided it comes from a known print with permission. Add an ayah map (one box per ayah per page) from a verified source matching the same print.
- Avoid **C** at run time, because every student's page views would go to a third party.
- Whatever is chosen: compare it against a printed Madina Mus-haf, page by page, before production. Pin a checksum of every page, and record the sign-off (A37).

The candidate data sets and their licences have **not been checked yet**. That check is the first task of stage Q1.

### Owner decision and data sources (2026-12-08, A168)

**The owner chose a tajwid Mus-haf data source/API (option B) over the PDF.** Licences were read on 2026-12-08:

| Source | What it gives | Licence / terms (as read) | Verdict |
|---|---|---|---|
| **Quran Foundation Content API** (the quran.com API, `api-docs.quran.foundation`) | `text_uthmani_tajweed`: Uthmani text with inline `<tajweed class=...>` markup, e.g. `ham_wasl`, `madda_normal`. Every verse carries page, juz and hizb; every word carries page and line (Madina mushaf). There is a pages endpoint. | **Developer Terms (2026-11-20):** free of charge. A **paid app, subscription or donations are allowed**, as long as the content is shown only inside the app and never resold or redistributed as data. The text must **not be modified**. Content may be stored for **at most 1 week**, unless it is kept through the **Content Sync APIs** (sync at least every 7 days). Font files and Mushaf images may be bundled with an active Developer Console account and credit. **Attribution required:** "Quran data provided by Quran Foundation". The secret goes on the server only: OAuth2 `client_credentials`, and the `client_secret` is never in a browser. They may monitor API use. | **Recommended.** We call it from our server only and keep a synced copy (Content Sync), so students' page views never reach the third party. That answers option C's privacy concern. |
| **QUL** (Quranic Universal Library, `qul.tarteel.ai`): "QPC V4 Tajweed" fonts (604 page fonts, tajwid colours built in) and the "KFGQPC V4 layout (1441H print)" | An exact Madina 15-line tajwid page, word by word | Licence field **"Not yet confirmed"**. The page says **"V4 Tajweed fonts are currently disabled, we're proofreading them"**. The fonts come from the King Fahd Complex, whose terms were not reached. | Best looking, but **not usable yet**. Watch for it. |
| **Tanzil** text + **cpfair/quran-tajweed** annotations | Plain Uthmani text, plus tajwid rule positions | Tanzil: CC BY 3.0, **"CHANGING IT IS NOT ALLOWED"**, credit and a link to tanzil.net. The tajwid annotations: CC BY 4.0. The project says "not actively maintained". | Fallback only. |

**Plan for stage Q1 (to be approved):**
1. **Done 2026-12-08:** the owner opened a Quran Foundation Developer Console app ("Elimu Yenye Manufaa"); pre-live and production keys are in `.env.local` (`QURAN_FOUNDATION_CLIENT_ID/SECRET`, `QURAN_FOUNDATION_PRELIVE_CLIENT_ID/SECRET`). A check from this machine: both tokens are granted with scope **`content.quran.read`** (scope `content` is refused); production page 1 returns 1:1–1:7 with tajwid markup and word line numbers, and page 582 starts at 78:1 (juz 30). Originally: the **owner opens a Quran Foundation Developer Console account** and a backend app. The account and the acceptance of its terms are the owner's. The client id and secret go into `.env.local` and Vercel only, never into the repository.
2. A server-side sync keeps our copy of the 604 pages (verses, words with page and line, tajwid markup) through Content Sync. That copy is never committed, because the repository is public and the terms treat data files as redistribution.
3. A renderer draws each page as 15 lines from the word line numbers, with an Uthmani Hafs font and our own colours for the tajwid classes. It is checked against a printed Madina tajwid Mus-haf (A37).
4. The credit "Quran data provided by Quran Foundation" is shown on the Qur'an pages and the About page.
5. If the QPC V4 tajwid fonts are re-enabled with a licence that fits, they can replace our renderer later.

**Update (2026-12-08):** the Quran Foundation API itself serves **mushaf 19 (QCF V4 Tajweed)**: words with page, line and glyph code, plus one COLRv1 colour font per page, which the terms allow us to cache. Page 3 drawn this way matched the print exactly. So step 3 uses those fonts instead of our own colours. The detailed plan for stage Q1 (now approved and built) is in [quran-q1-plan.md](quran-q1-plan.md).

### The owner's PDF (checked 2026-12-08; not chosen)

The owner proposed `مصحف التجويد الملون.pdf`. It was read locally; it was not copied into the repository or uploaded anywhere.

- **Publisher:** Dar al-Ma'rifa (دار المعرفة), Damascus, 4th printing, 1420 AH. The title page says **"جميع الحقوق محفوظة" (all rights reserved)**.
- **The file:** 685 pages, about 200 MB. Every page is **one scanned picture** (the scanner was a Canon), with no text layer.
- **Layout:** Hafs, 15 lines, **the Madina page layout**. Spot checks: page 6 starts at 2:30, page 21 at 2:135, and page 604 holds Al-Ikhlas to An-Nas.
- **Where the Mus-haf pages are in the file:**
  - **Mus-haf page N is PDF page N + 9**, so Mus-haf pages 1–604 are PDF pages 10–613.
  - PDF pages 1–9 are covers, the title page and the colour key of the tajwid rules.
  - PDF pages 614–685 are the du'a for completing the Qur'an and other back matter.
- **Dividing into 30 juz** needs no separate files. Each page is stored once (as books are under A163), and a juz is a range of pages. In the Madina layout, juz 1 is pages 1–21, juz *n* starts on page 20(*n*−1)+2, and juz 30 is pages 582–604. These boundaries are checked against the print before use.
- **What this means:**
  - The colours are what the owner wants: they teach tajwid while reading.
  - **The publisher's written permission is needed** before the pages are shown to students. That is even more true once self-study is paid. A37 still applies.
  - The pages are scans. They are as sharp as the scan, with no ayah positions, so option A's limits apply. An ayah map for these pages would have to be made.
  - The file must **never be committed**, because the repository is public.
- **Option B with tajwid colours.** Tajwid-coloured Qur'an data exists in digital form. Examples are text with tajwid markup, and the King Fahd Complex's per-page Madina fonts, which some apps colour for tajwid. Whether any of them has a licence that fits our use, including a paid self-study tier, has **not been checked**. That check stays the first task of stage Q1. If one fits, it gives the same colours, sharp text and ayah positions.

## Design (PROPOSED)

### Content (platform-wide, Super Admin)

- `quran_mushaf`: one row for the Madina 15-line Hafs edition, including its source, version and verification sign-off.
- `quran_pages`: 604 rows, one per page, holding the picture or render data and a checksum.
- `quran_ayahs`: surah, ayah, page, and the ayah's area on the page. Words come later if option B provides them.
- `quran_reciters`: name and the permission note for using the recordings.
- `quran_audio_pieces`:
  - Fields: reciter, surah, ayah, part number, and the start and end words if a piece is part of an ayah.
  - Also: audio object, duration, and order.
  - Upload rules: pieces are uploaded in bulk per surah, with a preview player for checking. Limits on size and type follow the existing audio rules.
  - **The Super Admin types the Arabic text of each piece and arranges the pieces in order** (answer Q-6). The student is shown that text while the piece plays.

### Self-study (stage Q1)

- The student picks a surah. The Mus-haf page shows, with the current piece highlighted (when the ayah map exists).
- The piece plays and then **waits for the student**. "Next" plays the next piece. "Repeat" plays the same piece again.
- Optional later: repeat each piece N times, and an automatic pause about as long as the piece.
- The place where the student stopped is remembered, per surah and per reciter.
- Nothing the student does here is shared with anyone.

### The student's Qur'an teacher and recordings (stage Q2)

- `quran_teacher_links`: student, teacher, status (requested / active / ended), and who approved it. The details of choosing a teacher are an open question (Q-3).
- `quran_recitations`:
  - What it holds: the student, the piece (or ayah range), the audio object, the teacher it was sent to, the status (sent / heard / "good" / "repeat"), and the teacher's reply.
  - Storage: a private bucket, following the `correction-clips` pattern. Uploads use signed links, every read is authorized, and limits are set on duration and size.
  - The recording is never visible to other students.

### Open registration for the Qur'an darsa

This follows from answer Q-2. It is a deliberate change to A65's scope, applied to the Qur'an darsa only.

- **Supabase's own "Allow new users to sign up" stays off.** Our server creates the account itself, exactly as a join link does (A148–A151): email and password, and the person is signed in at once.
- The new account has **no Markaz membership and no other role**. It can use only the Qur'an darsa until it joins a Markaz through a link.
- **Protection against abuse:**
  - registration is limited per IP address and per hour;
  - the refusal reads the same whether or not an email is already registered;
  - an address that already has an account is never given a new password (the same rule as join links);
  - a CAPTCHA may be added if abuse appears.
- **Known gap:** email addresses stay unverified until there is an SMTP provider (A151).

### Qur'an teachers and the request

- **Qur'an teacher status** is a platform-level permission. The Super Admin grants and revokes it for a person, whatever their Markaz. It is not a Markaz role.
- A student sees the list of approved Qur'an teachers and **sends a request**.
- **The teacher accepts or declines.** While the request is pending, the student can withdraw it.
- `quran_teacher_links` (from stage Q2) holds the student, the teacher, the status (requested / active / declined / ended), and when each status was set.
- Studying is **paid** (answers of 2026-12-08):
  - **the teacher sets their own monthly price**;
  - the payment is received and confirmed by **the Super Admin** (A168), not by the teacher; a Markaz's own payments stay with its Finance Officer;
  - if payment stops, there is a **7-day grace period**, then live lessons and recordings with the teacher pause; self-study is unaffected.

### Live Qur'an darsa with private marks (stage Q3)

> **2026-12-13 (A171):** a **group halaqa in a Markaz class** is built first: one teacher, a card per student, each student on their own page, everyone hears the reader. Plan: [quran-live-plan.md](quran-live-plan.md). The one-to-one lesson below stays for the platform Qur'an teacher (later).

- This is a **one-to-one** Live lesson of the kind **QURAN**, between a student and their active Qur'an teacher. **Only that teacher starts it.**
- It reuses Live's rooms, presence and audio.
- The student and the teacher see the same Mus-haf page. The teacher turns the pages.
- Every mark goes to **the student's private layer** of that page.
- Tools: a line under a word and a circle. Each mark is one mistake. The teacher can delete a mark they made by mistake.
- **No audio or video is kept** for this kind of lesson. This is an exception to A160's automatic recording, by owner answer.
- Tables:
  - `quran_marks`: lesson, student, page, the mark's shape, who made it, when, and whether it was deleted.
  - `quran_page_results`: per student and page, the mistakes in the latest lesson and a running history.
- After the lesson, the student opens **"My pages"** and sees each page with their marks and its mistake count. If a page has more than three mistakes, it shows **"Repeat this page"**.
- The teacher sees, per student, which pages have marks.
- **The teacher decides when a page is fixed.** They mark it "amejirekebisha"; that action is recorded with who and when. The student sees the page as fixed, and its marks stay as history.

### Privacy

The server enforces all of these rules; they never rely on hiding things in the browser.

| Data | Who may read it |
|---|---|
| Mus-haf pages, ayah map, audio pieces | Any signed-in person. |
| A student's marks and page results | The student, the teacher who made the marks, the student's active Qur'an teacher, and their guardian (an ACTIVE parent link, A27). |
| A student's recordings and replies | The student, the teacher they were sent to, and their guardian (answer Q-5). |
| Other students | Never. |

Like every table so far, all of these tables are server-only (Prisma behind `src/server/authz`, no browser API grants).

## Proposed stages

1. **Q1: content and self-study.**
   - Decide the Mus-haf source and check its licence.
   - Build: the Super Admin upload of pages and pieces, the Qur'an navigation item and reader, and the self-study player.
2. **Q2: choosing a Qur'an teacher, and recordings.**
3. **Q3: the live Qur'an darsa with private marks, mistake counts and "My pages".**

Each stage gets a written plan with acceptance tests and needs the owner's approval before code is written.

## Open questions

Answered on 2026-12-01: Q-2 (open registration, for the Qur'an only), Q-3 (teachers approved by the Super Admin, from any Markaz, who accept requests), Q-4 (one-to-one, started by the Qur'an teacher), Q-5 (the guardian may listen), Q-6 (the Super Admin types the text and orders the pieces) and Q-7 (the teacher decides). See "Second answers" above. Still open:

Answered on 2026-12-08 (see "Third answers"):
- Q-1, in part: the owner's choice is the colour-coded tajwid Mus-haf, or a tajwid API.
- Q-8, in part: the teacher sets a monthly price, and the payment-verification account receives and confirms the payment.
- Q-9: self-study is free at first, with a small monthly amount later.

Answered on 2026-12-08 (A168):
- Q-1: a tajwid data source/API; the Quran Foundation Content API is recommended.
- Q-8: a 7-day grace period.
- Q-10: the Super Admin verifies Qur'an payments; a Markaz's own payments stay with its Finance Officer.

Still open:

- **Q-1 (remainder):** the API account works (2026-12-08). The renderer's look is still to be checked against a printed Madina tajwid Mus-haf.
- **Q-11: Paid self-study (later).**
  - What is the amount?
  - Is it optional, like sadaqa, or required to keep using self-study?
  - This waits until the owner decides to start charging.
