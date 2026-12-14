# PROGRESS.md — Elimu Yenye Manufaa

Chronological, factual log of what has actually happened. Do not record intentions here — record completed state. See [DECISIONS.md](DECISIONS.md) for approval status of anything mentioned here.

## 2026-09-30 — Project initialization

- Repository inspected: empty directory, not yet a git repository, no prior code, no `references/ui/` folder present (Codefinity screenshots were not available — written requirements from the brief were used instead, per the brief's own fallback instruction).
- Created initial documentation structure: `CLAUDE.md`, `DECISIONS.md`, `PROGRESS.md`, and the full `docs/` tree (system, features, features/language-learning, components, testing, roadmap).
- Performed technical research to ground recommendations in current (2026) facts rather than assumption, specifically: XPPen Deco 640 hardware specs and OS/browser compatibility claims, real-time communication provider pricing (LiveKit / Agora / Daily.co), whiteboard sync architecture precedent (tldraw sync), Supabase Row Level Security multi-tenant patterns, and Next.js/Expo cross-platform strategy.
- Produced the required first report (technology options, Live Class architecture proposal, hardware test plan, correction-storage comparison, roadmap, and open questions for owner approval).
- No application code, dependencies, database, or infrastructure was created or modified. No commit, push, or deploy occurred (none of these are authorized yet — see [DECISIONS.md](DECISIONS.md) §2).

## 2026-10-05 — Business decision reconciliation (BR-01–BR-13)

- Repository re-inspected: still not a git repository; still documentation only (43 Markdown files); no application code, schema, migrations, RLS policies, tests, or PWA configuration exist.
- Recorded the project owner's 13 business decisions as approved rows A26–A38 in [DECISIONS.md](DECISIONS.md), with a supersession/refinement record (§1.1) covering P4, P6, P7, P8 and refinements of A4, A15, A21. No historical entry was deleted.
- Updated [docs/roadmap/open-questions.md](docs/roadmap/open-questions.md): items 2, 4, 9, 10, 12 resolved; items 1, 3, 6, 7 partially resolved; items 5, 8, 11 still open. Added items 13–20 (gaps the approved rules leave open).
- Reconciled affected docs: student-corrections, audio-recording, live-class, payments, pdf-annotations, lesson-player, student-dashboard, curriculum, roles-permissions, tenancy, security, technology-evaluation, architecture, database, phases, security-tests.
- A pre-edit copy of all documentation was saved outside the repository (session scratchpad), because there is no git history to revert to.
- No application code, dependencies, database, storage, or infrastructure was created or modified. No commit, push, or deploy.

## 2026-10-13 — Phase 1 local foundation implemented

- Pre-state verified: docs only (43 Markdown files), not a Git repository, no code. Matches the 2026-10-13 audit. The 2026-10-05 scratchpad docs backup no longer existed; a fresh backup of all docs was taken before editing.
- Scaffolded Next.js 16.4.0 + React 19.3.0 + TypeScript 5.9 (strict), with ESLint 9 (eslint-config-next 16.4.0). Installed locally: Prisma 7.10.0 (+ pg adapter), @supabase/ssr 0.12.7, @supabase/supabase-js 2.117.3, zod 4.6.7, server-only. Dev: Vitest 5.0.4, PGlite 0.5.9, dotenv.
- Prisma schema: profiles (= auth.users.id), platform_admins, tenants (Markaz), memberships (tenant-scoped role, ACTIVE/ENDED), student_accounts, parent_accounts, parent_student_links (PENDING/VERIFIED/ACTIVE/REVOKED). Migration SQL generated offline (`prisma migrate diff`, no database connection). A hand-written Supabase migration adds the auth.users FK, profile trigger, integrity checks, helper functions and read-only, deny-by-default RLS.
- Server authorization layer (`src/server/authz`) + authorize-then-query data access (`src/server/data`). Supabase Auth plumbing (server/browser clients, proxy session refresh) with lazy env validation. Basic PWA (manifest, placeholder icons, minimal service worker, offline page).
- Tests: 91 passing (unit authz/data-access/env + RLS and schema tests executing the real migrations on in-process PGlite). Mutation check: weakening two RLS policies made 9 tests fail. Lint clean, typecheck clean, production build succeeds without credentials, local `next start` smoke test passed.
- Docs reconciled: A39–A44 + §1.2 supersession record (P1 approved with Prisma; A17 exception for ACTIVE-linked parents; OQ13 direction, OQ14 scope, OQ15 resolved), new open questions 21–26, security §2.1 (Prisma bypasses RLS), database §7, roles §2.2, tenancy §5.1, architecture §5.1, new docs/system/pwa.md, README.md.
- NOT done: no live Supabase project, no migration applied anywhere, no deploy, no Git init, no commit/push, no RTC/payments/recording/correction clips/Live Class.

## 2026-10-13 — Phase 1.5 / 2A implemented locally

- Pre-state verified: matched the Phase 1 report; baseline lint/typecheck/91 tests/build all passed.
- Docs: decisions A45–A54 recorded (§1.3 supersession); open questions 22, 24, 25, 26 resolved, 14 partially; new 27–30 (teacher invitations, invitation TTL, parent link creation, who assigns `parent_link.verify`). New docs/features/auth-onboarding.md; updated roles-permissions §2.3, tenancy §5.2, security §3.1–3.3, database §8, architecture, pwa, student-corrections, audio-recording, phases, security-tests, components README, CLAUDE.md, README.md.
- Schema (local only): `tenant_permission_grants`, `invitations`, `markaz_admin_appointment_requests`, minimal `corrections`, `correction_audio_clips`; `parent_student_links` gained `tenant_id` + verification audit. Migrations 20261013000200 (offline diff) and 20261013000300 (constraints, partial unique indexes, RLS). Applied only to in-memory PGlite.
- App: localized routes (sw default, en, ar RTL; cookie persistence via proxy), email OTP / magic-link sign-in, invite-first onboarding, Markaz workspace (roster, invitations, parent links + verify, appointment request), platform admin (appointment review, verifier grants), standalone correction-audio services + vendor-neutral storage contract.
- Security fix during the build: an OTP helper exported from a "use server" file would have been a public endpoint able to create accounts; moved to a non-action module and pinned by a test.
- Tests: 275 passing (14 files), incl. service tests on real Prisma over PGlite (`pglite-prisma-adapter`, dev-only). Mutation check: 6/6 deliberate security weakenings caught. Lint, typecheck, build pass; local HTTP smoke test (locale redirects, cookie, lang/dir, RTL, translated text, auth callback fallback) passed.
- Known: `npm audit` reports high-severity advisories in `mysql2`/`deepmerge-ts` pulled in by the Prisma 7.10 CLI/config (not used at runtime against Postgres); the only offered fix downgrades Prisma — not applied.
- NOT done: real Supabase project, any migration on a live DB, buckets, deploy, Git init, commit/push, RTC, recording, VERIFIED → ACTIVE, parent link creation.

## 2026-10-13 — Parent-link workflow, invitations, Git (third authorization)

- Pre-state verified: matched the Phase 2A report; baseline 275/275, lint, typecheck, build passed.
- **Git initialized** (branch `master`, no commits, no remote). `.gitignore` hardened (keys/credentials, Supabase local state, databases, logs). 147 files would be tracked; secrets scan over them found 0 matches; `.env.example` has no values. Nothing staged.
- Decisions A55–A61 recorded (§1.4); open questions 14, 27–30 resolved; interim choices recorded as 31–33.
- Schema (local only): 4 more explicit permissions, parent-link audit columns + `parent_link_events`, invitation `kind`/nullable `role`/`proposed_student_id`. Migrations 20261013000400 (offline diff) and 20261013000500 (state CHECKs, NULLS NOT DISTINCT pending index, permission function, RLS).
- Implemented: parent self-request (non-enumerating), staff create, verify, activate, parent withdraw, staff revoke (conditional updates + event history); Markaz Admin delegation of `parent_link.verify`; teacher invitations (`invitation.create`); parent invitations (proposed child → PENDING only); fixed 7-day expiry with a tested boundary; UI for all of it in sw/en/ar.
- Tests: 355 passing (18 files). Mutation check: 7/7 new rule-breaks caught. Lint, typecheck, build, local HTTP smoke test passed.
- **Dev Supabase verification NOT performed:** no Docker / WSL / Supabase CLI on this machine and no dev-project credentials. Runbook: docs/testing/dev-supabase-verification.md. No Supabase project of any kind was touched.
- NOT done: commits, remote, push, deploy, RTC, payments, recording.

## 2026-10-13 — Fourth authorization: delegation, self-request, single Supabase dev project (COMPLETED)

- Pre-state verified (branch master, no commits, 355/355, build OK).
- Implemented: A62 (Markaz Admin may assign all five permissions to own ACTIVE Teachers), A63 (child proposal needs invitation.create + parent_link.create), A64 (self-request by Markaz code + email OR registration number, non-enumerating). Student registration number: migrations 20261013000600/0700 (per-Markaz, random, immutable, trigger-assigned).
- Security hardening: OTP never creates accounts; invited accounts are created server-side via the admin API after token validation; Supabase public sign-ups are DISABLED (verified: disable_signup=true).
- **Supabase project `elimu-yenye-manufaa` (ref jahyvgzqxqldaatitfvz, PostgreSQL 17.11, eu-central-1) used as DEVELOPMENT (A65).** Read-only preflight beforehand: 0 auth users, 0 tables, 0 buckets — safe for development.
- Applied 9 migrations (8 existing + 20261013000800, found by verification). Schema parity with PGlite: tables, columns, constraints, indexes, enums, policies, functions, triggers and grants all identical (scripts/compare-schema.mjs).
- Differences found and fixed: (1) Supabase grants EXECUTE on new public functions to anon/authenticated, so the SECURITY DEFINER trigger function was executable → revoked (migration 0800), and the PGlite stand-in now mimics the grant. (2) A 7-statement transaction exceeded Prisma's 5 s default at ~230 ms round-trip to eu-central-1 → transaction timeout 20 s / maxWait 10 s. (3) A test false positive: Supabase rejects @example.com in public auth flows, so the sign-up test passed for the wrong reason → rewritten to require the authoritative setting and the specific signup_disabled error.
- Created private dev bucket `correction-clips`.
- Real-Supabase suite (tests/real, `npm run test:dev-supabase`): 24/24 — trigger, RLS through PostgREST with real JWTs from real OTP verification, server-only tables, write refusal, sign-up disabled, unknown-email OTP refused, invite → account → OTP → session → accept (email match, tamper-proof, single use, 7-day expiry), delegation, self-request by registration number and by email (non-enumerating), parent PENDING→VERIFIED→ACTIVE gaining real Data API access, Storage signed upload/read with allow/deny matrix and no direct path access.
- UI E2E (scripts/dev-e2e.mjs against next start): 14/14 — invite page, real /auth/confirm, session cookie, real accept form submitted without JS, membership created, single use, account in sw/en/ar (RTL).
- All test data removed after each run (0 users, 0 objects remain). No real users or data added; no production domain configured.
- Local: 388 tests (19 files), lint, typecheck, build pass.
- Not verified: actual email delivery to an inbox (manual), RTC, payments.

## 2026-10-13 — RTC + whiteboard pilot prepared (evaluation only)

- Baseline verified: commit 2972fe4, 388/388, clean tree.
- Doc audit: stale assumptions recorded (approximate prices, "LiveKit preferred" wording, continuous-recording default, whiteboard-over-data-channel vs A16).
- Official-source desk research:
  - LiveKit revokes publishing server-side; Agora documents no selective server-side revoke.
  - Agora subscriber tokens restrict publishing only with co-host authentication.
  - The Agora Web SDK documents no data-send API.
  - Both support per-participant audio recording.
  - Pricing re-verified.
- Throwaway harness `pilot/rtc/`: own package, excluded from the app.
  - Server-side roles, unguessable rooms, LiveKit server-enforced mic grant/revoke, Agora client-cooperative model.
  - Force-publish / ignore-revoke security tests; whiteboard over Supabase Realtime vs the LiveKit data channel.
  - XPPen pointer logging; JSONL telemetry + analyzer.
  - Pilot server tests 5/5; HTTPS smoke test OK; app checks unchanged (388/388, build OK).
- **NOT run:** device/network tests. They need owner-created Agora and LiveKit development accounts (credentials absent), the physical devices (Android phones, XPPen Deco 640), and a decision on a public tunnel for 4G tests. No measured RTC numbers exist yet. **Vendor: owner decision pending.**
- Not committed (no commit authorized in this task).

## 2026-10-13 — RTC + whiteboard pilot run (automated, one PC)

- Both providers validated with owner-created development credentials, stored in git-ignored `pilot/rtc/.env.local` and never printed.
- New `pilot/rtc/automation/run.mjs` drives the real pilot page in installed Chrome 155 (headless, fake microphone) as 1 teacher + 3 students through S1–S6. `compare.mjs` generates `results/automated-comparison.md`.
- Harness fixes found by running:
  - LiveKit now publishes on the server permission event (the grant raced the permission update);
  - whiteboard counters reset per transport;
  - canvas fully visible;
  - undo/eraser added.
- 4 full runs, alternating LK → AG → AG → LK, S6 = 10 min, on this PC's REAL NETWORK; S4 interruptions SIMULATED.
- Observed:
  - **S3 security:** LiveKit blocked force-publish and server-unpublished an ignore-revoke client (2/2). Agora let unauthorized audio reach the teacher and kept transmitting after revoke (2/2; co-host authentication not enabled).
  - **S2 timing:** LiveKit grant→audio ~1.75 s vs Agora ~2.4–4.2 s; revoke→silence ~0.5–1.2 s vs ~1.1–2.4 s.
  - **S6:** LiveKit 54/54 in both runs; Agora 2/54 in run 1 (teacher audio repeatedly unpublished at the students; cause undetermined) and 54/54 in run 2.
  - **Whiteboard:** Supabase Realtime delivered all strokes but out of order (0–4 per student). The LiveKit data channel kept order, with ping RTT ~225 vs ~600 ms. Offline-recovery checks are inconclusive.
- Details: [docs/testing/rtc-pilot-results.md](docs/testing/rtc-pilot-results.md) §4.
- **Not run:** phones, 4G/hotspot, XPPen, real voices, 60-min session.
- **Vendor and whiteboard transport: owner decision pending (A35 unchanged).**
- Pilot tests 5/5; app check 388/388; build OK. One local commit, not pushed.

## 2026-10-14 — RTC pilot Phase 2: real-device Wi-Fi test; pilot phase closed

**Pilot hardening, before any device access:**
- The token server listens on 127.0.0.1 only.
- `/api/config` returns only the "configured" flags. Whiteboard (Supabase dev) settings come only after a valid code.
- Telemetry requires a valid code; the code is never stored in events.
- Wrong codes lock a client out after 10 tries per 10 min.
- New `gateway.mjs` serves only the built `dist/` plus 7 allow-listed API endpoints. It uses HTTPS for the LAN with a local self-signed 7-day certificate in git-ignored `.certs/`. Its loopback HTTP listener for a tunnel was prepared but never used.
- Exposure probes (env files, source, results, traversal, `/@fs`, other ports) were all refused. No secrets in the bundle; no codes in logs.
- Pilot tests: 7/7.

**Owner test:**
- Windows Chrome teacher + realme 7i (Android 10, Chrome 153) on the same Wi-Fi, both providers, real voice.
- Findings: [docs/testing/rtc-pilot-results.md](docs/testing/rtc-pilot-results.md) §5. Evidence: `pilot/rtc/results/real-device/2026-10-14-wifi.json`.

**Closed by the owner:**
- XPPen: **pending hardware**.
- Agora co-host authentication: **deferred**.
- Hotspot / 4G: not run. The **Cloudflare tunnel was never opened** (cloudflared was never installed).
- Pilot server and gateway stopped; ports 5443 / 5480 / 8787 confirmed closed.
- **No vendor selected (A35 unchanged).**

**Firewall review (not changed):** Windows has two pre-existing "Node.js JavaScript Runtime" inbound Allow rules, created by an earlier click on the Windows prompt. They cover TCP and UDP, any port, any remote address, Public profile. They are not needed now. Recommendation: remove them, or narrow them to a specific port + `LocalSubnet` when LAN tests resume.

## 2026-10-14 — Recording & correction media policy implemented (local, A66–A80)

- Owner decisions recorded as A66–A80 (DECISIONS §1, §1.6). Resolved: open questions 15 (stale), 16, 17, 19, 20, 23. New open items 34–45; each is implemented fail-closed or with the narrowest interim rule.
- **Migrations** `20261014000000_recording_correction_media` (additive, generated offline) and `20261014000100_recording_correction_media_rls` (CHECKs, partial unique indexes, append-only audit trigger, RLS). Applied to PGlite only — **not** to the dev Supabase project (owner approval needed; see docs/testing/dev-supabase-verification.md).
- **Built:**
  - correction model (annotation, note, flexible anchors with snapshots);
  - primary/history clips;
  - server-side AAC-in-M4A ≤ 60 s inspection of stored bytes;
  - DOB + derived minor status;
  - guardian online / verified offline consent with withdrawal → deletion review;
  - provider-neutral recordings (notice, participants and capture plan, submit/approve/revoke, segments, gated parent playback);
  - deletion lifecycle (request → admin approval → soft delete + archive → 30-day purge of bytes only);
  - audited Super Admin access;
  - UI on the Markaz and account pages (sw/en/ar).
- **Not built (by decision):** RTC capture/egress/extraction workers (vendor undecided, A35), Option C entitlement, scheduling of purge/cleanup.
- **Fail-closed:** the minor age threshold is unset, so no student is currently recording-eligible.
- Tests: 511 local (27 files; +123), lint, typecheck and build pass. `tests/real` was updated but not run (needs the new migrations on the dev project).

## 2026-10-15 — Media policy decisions completed (local, A81–A91)

- Owner decisions A81–A91 recorded and implemented:
  - under-18 threshold; DOB entered by student/guardian and verified by a Markaz Admin;
  - adult self-consent; withdrawal actors;
  - no deletion self-approval (second admin; single admin → stays pending); cancel/decline;
  - 7-day abandoned-upload cleanup; 10 MB clip limit;
  - recording reject/resubmit; explicit current-clip selection;
  - teacher recording notice; Option C request → Super Admin enable (entitlement only).
- Migrations `20261015000000_media_policy_decisions` (additive; DOB columns renamed) and `20261015000100_media_policy_decisions_rls`. Applied to PGlite only.
- UI:
  - account: own DOB and consent, guardian DOB and consent;
  - Markaz: DOB verification, decline/cancel, reject/resubmit, Make current, Option C request;
  - platform: Option C enable.
- Tests: 539 local (28 files; +28), lint, typecheck, build pass. Real Supabase NOT changed; pending plan in docs/testing/dev-supabase-verification.md.
- Remaining open: items 41, 42, 46–50 (open-questions.md); RTC vendor (A35); XPPen (hardware).

## 2026-10-16 — Remaining recording policy decisions (local, A92–A98) + DEV pre-apply preflight

- Implemented:
  - A92 Markaz Admin author may approve/reject own recording (deletion self-approval still refused);
  - A93 no DOB self-verification (service + DB CHECK; single-admin Markaz stays unverified, UI explains);
  - A94 student access to own approved recordings;
  - A95 parent visibility on consent valid AT CAPTURE (participant snapshot) — later withdrawal → review, not auto-hide;
  - A96 Option C cancel/decline/disable;
  - A97 offline consent Markaz-specific;
  - A98 10 MB = 10,485,760 bytes.
- Migrations `20261016000000_resolve_recording_policy` (additive) and `20261016000100_resolve_recording_policy_rls`. PGlite only.
- Fixed a documentation slip from 2026-10-15: the "Parent account model" heading in roles-permissions.md had been overwritten; restored.
- Tests: 553 local (28 files; +14), lint, typecheck, build pass.
- Read-only preflight of the DEV Supabase project (no writes) — see the 2026-10-16 report.
- Open: 49 (job scheduling), 51 (departed student and full recordings — interim refused), 52 (re-request after decline/cancel/disable — implemented as allowed).

## 2026-10-16 — DEV Supabase apply (owner APPLY instruction)

- Final decisions recorded first: **A99** (departed student → full Markaz recordings denied; own corrections kept) and **A100** (Option C re-request after DECLINED/CANCELLED/DISABLED = new cycle, Super Admin again, never auto-enabled). Local tests 554/554.
- **Pre-apply gate re-confirmed:**
  - project ref `jahyvgzqxqldaatitfvz`; 0 auth users; sign-ups disabled;
  - 9 migrations applied, checksums matching; live schema = migrations 1–9 (no drift);
  - working tree contained only the authorized changes.
- **Applied with `npm run db:deploy:dev`**, all succeeded, in order: `20261014000000`, `20261014000100`, `20261015000000`, `20261015000100`, `20261016000000`, `20261016000100`. Now **15 applied**.
- **Schema parity after apply:** exact (`scripts/compare-schema.mjs` "No differences"). 21 tables, 224 columns, 106 constraints, 61 indexes, 20 enums, 14 policies, 11 functions, 4 triggers (incl. the 2 audit append-only triggers), 42 grants.
- **Bucket `correction-clips`:** private; allowed MIME `["audio/mp4"]`; file_size_limit 10485760. Before: no MIME or size limit. No other bucket; `recordings` NOT created. No jobs scheduled.
- **Real verification:**
  - `npm run test:dev-supabase` — 41/41 (24 existing + 17 new in `tests/real/media-dev.test.ts`);
  - `scripts/dev-e2e.mjs` — 14/14.
- **Permanent audit rows (append-only, intentionally NOT deleted):** 41, all from the media verification run, referencing deleted test tenants/users:
  - SUPER_ADMIN_MEDIA_READ 1; RECORDING_SUBMITTED 4; RECORDING_APPROVED 3; RECORDING_REJECTED 1; RECORDING_TEACHER_NOTICE_ACKNOWLEDGED 4;
  - MEDIA_DELETION_REQUESTED 8 (3 manual + 5 from the consent-withdrawal review); MEDIA_DELETION_APPROVED 1; MEDIA_DELETION_CANCELLED 1; MEDIA_DELETION_DECLINED 1;
  - CONSENT_GIVEN 2; CONSENT_OFFLINE_VERIFIED 1; CONSENT_WITHDRAWN 1; DATE_OF_BIRTH_RECORDED 1; DATE_OF_BIRTH_VERIFIED 1; CORRECTION_CLIP_REPLACED 2;
  - OPTION_C_REQUESTED 4; OPTION_C_ENABLED 2; OPTION_C_CANCELLED 1; OPTION_C_DECLINED 1; OPTION_C_DISABLED 1.
- **Cleanup:** all test auth users, tenants, app rows and storage objects removed; DEV now holds 0 users, 0 objects, empty app tables except those 41 audit rows; sign-ups still disabled.

## 2026-10-19 — Live Class class structure, capacity & session foundation (local, A101–A130)

- Pre-state verified: commit 2c89136, clean tree, baseline **554/554**.
- Owner TO-BE approval recorded as **A101–A130** (DECISIONS §1, supersession record §1.9; eighth authorization in §2). Open-question 18 resolved (A123); 5 and 13 refined; new items 53–60 record interpretations and what stays open.
- **Migrations (local only):** `20261019000000_live_class_foundation` (offline diff, additive) and `20261019000100_live_class_foundation_rls` (CHECKs, partial unique indexes, membership-guard trigger function + 4 triggers, RLS on, all API grants revoked). 12 new tables, +3 `tenants` columns, `recordings.live_session_id`, +4 `recording_participants` columns. No DROP, no backfill, 0 rows changed.
- **Built:**
  - Markaz-only classes: one Primary (explicit replacement), Co-Teachers, per-session Substitute; teacher departure keeps history;
  - enrollment with WAITLIST / ACTIVE / GRACE (7 days, extendable) / SUSPENDED / ENDED, effective-state access checks, capacity override (Markaz Admin, reason, audited);
  - manual payment-evidence submission → Markaz Admin verification → access period (no amounts/providers);
  - enrollment and live capacities (students only; plan ceilings by Super Admin; no numbers);
  - Markaz IANA time zone (default UTC), weekly schedules, scheduled + ad hoc (60-min default) sessions, −15 min join/start, safety close at end + 30 (re-runnable entry point, not scheduled);
  - vendor-neutral participation: one primary + one view-only device, admission / WAITING_FOR_SLOT with FIFO promotion, raise hand, one student mic, whiteboard grants, screen-share authorization, removal; `getMyDeviceCapabilities()` as the future adapter boundary;
  - attendance from the union of admitted presence intervals (≥ 50 % PRESENT, else late arrival → LATE, else ABSENT), audited manual correction, parent status-only view;
  - persistent class chat with A120 visibility;
  - Option C session recordings: checked at session start and recording start, participants from presence, consent at capture, late joiners excluded until consent passes, audited pre-finalization corrections;
  - UI (sw/en/ar, RTL): Markaz classes list/detail, payments verification, time zone, provider-neutral Live Class shell (states plainly that no audio exists), student "My classes"/attendance, parent child attendance, platform capacity ceilings.
- **Not built (by decision):** any RTC/whiteboard/screen-share transport or vendor SDK, payment amounts/gateways, production scheduling, DEV apply.
- Tests: **703 local** (33 files; +149: 6 new suites), lint, typecheck and build pass; 5/5 deliberate security mutations caught. Real Supabase **not** changed; DEV pre-apply plan in docs/testing/dev-supabase-verification.md.

## 2026-10-19 — Final Live Class decision corrections (local, A131–A139)

- Pre-state: commit a3d1655, clean tree, 703/703.
- Decisions recorded as A131–A139 (DECISIONS §1, supersession §1.10, ninth authorization §2); open questions 53–58 resolved.
- **Migrations (local only, additive):** `20261019000200_live_class_decisions` (offline diff) and `20261019000300_live_class_decisions_rls` (timezone null-handling, attendance/punctuality and queue-override CHECKs). Existing migrations untouched (repository convention: new pairs, no squashing). 19 locally; DEV still 15.
- **Implemented:** attendance PRESENT/ABSENT separate from punctuality ON_TIME/LATE (parents see both statuses, no timestamps); no default Markaz time zone, scheduling fails closed (`timezone_required`), UI banner; only ACTIVE/GRACE hold a seat (SUSPENDED freed, renewal into a full class → WAITLIST); FIFO waitlist with audited Markaz Admin order override; per-class `payment_required` with PENDING_PAYMENT; `payment.verify` explicit permission as finance authority; A51 detailed-student resolver wired to current assignments + ACTIVE/GRACE enrollments (`NO_CLASSES_YET` removed); audited mic handoff.
- Tests: **740 local** (35 files; +37), lint, typecheck, build pass; Prisma format/validate/generate clean; migration 3 equals a fresh offline diff; secrets scan 0 matches. Real Supabase NOT changed; updated pre-apply plan in docs/testing/dev-supabase-verification.md.

## 2026-10-19 — Dedicated Finance Officer role (local, A140)

- Pre-state: commit 4e1b2d8, clean tree, 740/740.
- Owner decision A140 recorded (DECISIONS §1, supersession §1.11, tenth authorization): Finance Officer/Accountant is a real non-teaching Markaz role; Teacher cannot verify payment. Supersedes the A136 implementation that let Teachers hold `payment.verify`.
- **Migrations (local only, additive):** `20261019000400_finance_officer_role` (TenantRole + FINANCE_OFFICER) and `20261019000500_finance_officer_role_rls` (CHECK refusing PAYMENT_VERIFY grants; `app.is_tenant_member` includes the role). 21 locally; DEV still 15.
- **Implemented:** FINANCE_OFFICER membership (tenant.read only, not grant-eligible), invitations by Markaz Admin / Super Admin, verify/reject by Markaz Admin or Finance Officer only, `payment.verify` removed from grantable permissions, Finance page (payments + enrollment access periods only), role labels sw/en/ar.
- Tests: **751 local** (36 files; +11), lint, typecheck, build pass; Prisma format/validate/generate clean; secrets scan 0 matches. Real Supabase NOT changed; final 6-migration pre-apply order in docs/testing/dev-supabase-verification.md.

## 2026-11-02 — Pushed to GitHub (owner request)

- Owner created the **public** repo `ahmanwema/elimu-yenye-manufaa` and asked for the project to be uploaded.
- Pre-push secrets scan over the full `git log -p` history (JWTs, `sb_secret_`/`sb_publishable_` keys, credentialed Postgres URLs, service-role values, private keys, API tokens): 0 real matches, placeholders only. `.env.local` is ignored.
- Remote `origin` added; `master` (10 commits, up to 11e914f) pushed and tracking `origin/master`.
- NOT pushed: untracked `tests/real/live-class-dev.test.ts`. NOT done: deploy, DEV Supabase changes, production.

## 2026-11-04 — Working copy recovered from GitHub; DEV found ALREADY at 21 migrations

Context: the local working folder `C:\Projects\elimu-yenye-manufaa` was found **empty** (no `.git`). The
GitHub repository was the only surviving copy, so it was re-cloned. Everything untracked was lost with
the old machine state: `.env.local`, `.env`, `node_modules`, and the untracked
`tests/real/live-class-dev.test.ts`.

- **Dependencies restored** with `npm ci` (532 packages, from the committed lockfile — no upgrades).
  Working tree stayed clean; `node_modules` and `src/generated` are git-ignored.
- **Environment recreated** by the owner into `.env.local` (git-ignored) for the DEVELOPMENT project
  `jahyvgzqxqldaatitfvz`, pooler host `aws-1-eu-central-1`, session pooler (port 5432). No secret was
  printed at any point. `.env` was created as an inert fallback (all keys commented out) so the two
  files can never disagree.
- **Local verification, re-run in full and all green:** `npm test` **751/751 in 36 files** (783 s) —
  exactly the 2026-10-19 baseline, confirming the clone is faithful; `npm run lint` pass;
  `npm run typecheck` pass; `npm run build` pass; `prisma validate` pass; `prisma generate` clean.
  Secrets scan over the working tree and the full `git log -p`: **0 real matches** (prose mentions and
  the `sb_publishable_test` stub only).
- **`prisma format --check` reports "unformatted files" on this machine — a false alarm.** The clone
  was made with `core.autocrlf=true`, so every file on disk has CRLF while Prisma writes LF. Diffing a
  formatted copy against the repo with CR stripped gives **0 content differences**. The schema was NOT
  reformatted: doing so would produce a whole-file diff with no change in meaning.
- **READ-ONLY DEV preflight produced an unexpected result: the six "pending" migrations are already
  applied.** The DEVELOPMENT project holds **21 of 21** migrations, not 15:
  - schema parity against the **full current repo**: `scripts/compare-schema.mjs` → **"No differences"**
    — tables 33, columns 380, constraints 173, indexes 107, enums 33, policies 14, functions 12,
    triggers 8, grants 66. These are exactly the numbers the pre-apply plan predicted;
  - migration history intact: all 21 present **in the repo's order**, checksums matching, 0 unfinished,
    0 rolled back. (A first check reported 21/21 checksum mismatches; that was the same CRLF artefact —
    LF-normalised, all 21 match.)
  - 0 auth users; every application table 0 rows; 0 storage objects; sign-ups disabled;
    `correction-clips` private; `recordings` bucket still absent.
  - `audit_events`: **171 rows** (was 41), dated 2026-10-13 (41), 2026-10-18 (43) and 2026-01-06→2030-01-06
    (87, test-controlled future timestamps). The actions include the full Live Class set —
    CLASS_CREATED, CLASS_TEACHER_ASSIGNED, ENROLLMENT_WAITLISTED, ENROLLMENT_WAITLIST_ORDER_OVERRIDE,
    CLASS_CAPACITY_OVERRIDE, PAYMENT_ACCESS_VERIFIED, TENANT_TIMEZONE_SET, SESSION_STARTED,
    SESSION_SAFETY_CLOSED, MIC_GRANTED, MIC_REVOKED, WHITEBOARD_GRANTED.
- **Conclusion (inference, stated as such):** the apply and a full real-DEV verification run were
  carried out **after 2026-11-02** on the machine that was later lost, and cleaned up properly (all app
  tables are empty). They were never recorded here, which is why this log said 15. The exact date and
  operator are **not known** — the evidence above is circumstantial but consistent. Nothing in this
  pass re-ran those tests, so none of their results is restated here as freshly verified.
- **No write of any kind was made to DEV in this pass.** `npm run db:deploy:dev` was never run: there
  was nothing to apply. The owner's DEV APPLY authorisation therefore went unused.
- **`tests/real/live-class-dev.test.ts` reconstructed** (669 lines, 40 tests) from the current
  implementation, DECISIONS A101–A140, roles-permissions, the DEV verification runbook and the existing
  `tests/real/` patterns. It is deliberately narrow: it asserts only what PGlite cannot prove — the
  hosted enum/CHECK constraints, `app.is_tenant_member` under real JWT claims, deny-by-default on the
  12 new tables through PostgREST, and one end-to-end slice (class → enrol → pay → verify → session →
  join → mic → attendance). **Typecheck and lint pass; it has NEVER been executed**, because the owner
  chose not to spend further permanent audit rows re-verifying an already-verified project. Treat it as
  unverified until it is run once.
- **Dependency advisories recorded, nothing upgraded** (upgrades were out of scope): `npm audit` reports
  22 (1 critical, 4 high, 17 moderate). The critical one is Next.js 16.4.0 — unauthenticated RCE in the
  Image Optimization API when SVG files are used. This codebase does **not** use `next/image` anywhere
  and does not set `dangerouslyAllowSVG`, and nothing is deployed, so there is no live exposure today.
  It must be resolved before any deployment. `next build` also halts once per run with a security
  nudge and succeeds on retry.

## 2026-11-22 — Self-service onboarding Stages 1 & 2 (A141–A145); Next.js upgrade merged; DEV at 24

- **The gap that was found first:** the application had **no path at all to create a Markaz** — no service,
  no action, no UI. Combined with invite-first onboarding (A45) and disabled sign-ups (A65), a new Markaz
  could never be opened through the product: there was nobody to issue its first invitation. The owner's
  request ("a teacher opens Home Madrasa and students join by a WhatsApp link") was blocked on this, not on
  the payment flow — which turned out to be **already built** (`PENDING_PAYMENT`, `submitPaymentEvidence`,
  `verifyPayment` writing `accessUntil` from the verified period, grace, A107/A140).
- Plan written first and kept: [docs/features/self-service-onboarding.md](docs/features/self-service-onboarding.md).
- **Stage 1 implemented** — `src/server/services/tenants.ts` (`createTenant`, `listTenants`),
  `canCreateTenant` (Super Admin only, A141), `createTenantAction`, and a form on `/{locale}/platform`.
  Creation makes the tenant, the first ACTIVE `MARKAZ_ADMIN` membership and that person's auth account in
  one authorized operation, with a `TENANT_CREATED` audit event; `alsoTeacher` is opt-in (A145).
  Authorization is checked **before** Supabase is asked to prepare any account.
- **Stage 2 implemented** — shareable join links (A142): `join_links` + `join_link_uses` (server-only,
  deny-by-default RLS like the Live Class tables), `createJoinLink` / `listJoinLinks` / `revokeJoinLink` /
  `previewJoinLink` / `redeemJoinLink`, the public `/{locale}/join/{token}` page, and the Markaz Admin UI.
  Only the token hash is stored; the raw token is shown once. A use is claimed in ONE atomic statement
  inside the redemption transaction, so concurrent redemptions cannot exceed `max_uses` and a failure gives
  the seat back. Unknown, cancelled, expired and exhausted links are refused identically. Enrolment runs as
  the link's **creator**, so a link stops enrolling if its issuer loses the admin role (fails closed).
- **Schema additions (A143):** `profiles.phone`, `student_accounts.gender` with a new `Gender` enum —
  neither existed. The date of birth collected at join is self-entered and deliberately **not** verified
  (A82 verification still required).
- **Three ADDITIVE migrations** (22–24), split so the new `AuditAction`/`AuditTargetType` values are added
  before they are used, as the FINANCE_OFFICER role did.
- **Applied to the DEVELOPMENT Supabase project** (owner-authorised this session): `prisma migrate deploy`
  applied exactly the three pending migrations. `scripts/compare-schema.mjs` then reported **"No
  differences"** — 35 tables / 400 columns / 189 constraints / 113 indexes / 35 enums / 14 policies /
  13 functions / 8 triggers / 70 grants. DEV now holds **24** migrations.
- **`security/nextjs-upgrade` merged into `master`** (fast-forward, owner-authorised): Next.js 16.4.0 →
  16.4.6. This was necessary as well as hygienic — on 16.4.0 the CLI security nudge had begun killing the
  dev server *after its first request*, not just at startup. On 16.4.6 the server survives repeated
  requests and the nudge is gone.
- **Verification: 818/818 tests in 39 files** (was 751 in 36), lint and typecheck clean. 65 new tests cover
  tenant creation and its denials, join-link issue/preview/redeem, idempotency per person, the concurrency
  ceiling (5 racers, 3 succeed), cross-tenant refusal, and deny-by-default RLS on both new tables.
- **Open issue, not root-caused:** in this checkout `vitest` fails even for a test file with no imports
  ("Cannot read properties of undefined (reading 'config')"), while a sibling git worktree with
  byte-identical `vitest`/`@vitest/mocker` packages and identical versions across all 394 installed
  packages runs the same files green. Four clean reinstalls (including `npm cache verify` and a full
  `node_modules` removal) did not fix it, and upgrading to 16.4.6 did not either; running the worktree's
  `vitest.mjs` against this directory passes. The suite above was therefore run with that binary. The
  project files and config are not implicated — only this directory's `node_modules`.
- Nothing pushed. No production, no deploy, no SMTP provider, no RTC vendor, no payment gateway.

## 2026-11-22 — First deployment: pushed to GitHub, deployed to Vercel (A146, A147)

- **Pushed `master` to the public GitHub repository** (`bf54912..135a937`, 6 commits) after the pre-push
  secrets scan required by CLAUDE.md rule 10: `.env.local` confirmed ignored, only `.env.example` files
  tracked, and **0 matches** across 64,004 lines of full `git log -p --all` history.
- **Deployed to Vercel** — project `elimu-yenye-manufaa`, auto-connected to the GitHub repository.
  Production URL **https://elimu-yenye-manufaa.vercel.app** (`/sw` returns 200 publicly). The
  deployment-specific URL is protected by Vercel and returns 302; the clean production alias is the one
  to use. Six production environment variables set from `.env.local`; `SITE_URL` points at the
  production URL. `npm run build` passed locally first, with all three new `join` routes present.
- **This is the first deployment of the project**, and it supersedes the standing "deployment not
  authorized" scope (A146). It does **not** promote Supabase: the deployed app still uses the
  DEVELOPMENT project, A65 still stands, and sign-ups stay disabled.
- **Verified live, end to end:** an admin-minted magic link signed in successfully against the
  production URL. Note that this works **without** touching Supabase's redirect allow-list, because
  `/auth/confirm` verifies the token hash server-side rather than relying on a Supabase redirect.
  Emailed codes (the sign-in form, invitations, joining) would still need the allow-list updated — and
  SMTP — before they work for anyone outside the project team.
- **`scripts/dev-signin-link.mjs` added** (A147): mints a magic link for any account that already
  exists, and works out the person's destination from their ACTIVE roles. It never creates an account.
- **One investigation note:** a first live test landed on `/sw/account` instead of `/sw/platform`. This
  was **not** an application fault — Git Bash's MSYS path conversion rewrote the `/sw/platform`
  argument into a Windows path, which `safeRedirectPath` correctly rejected in favour of the default.
  Re-run with `MSYS_NO_PATHCONV=1`, the destination is honoured.
- **Still blocked for real students:** both the join link and an invitation require a code sent to the
  student's own address, and the built-in mailer reaches only project team addresses. Deploying did not
  change this, and could not have.

## 2026-11-22 — Password self-registration through role-carrying join links (A148–A151); DEV at 25

- **The mailer wall was removed rather than worked around.** Every onboarding route built so far needed
  a code delivered to the person's own inbox, and the built-in Supabase mailer reaches only project team
  addresses — so no student and no new Markaz Admin could get in at all (A147). The owner chose
  **password authentication** over an SMTP provider: the join link itself is the authorization, and the
  person sets their own password while using it. Nothing is emailed, at registration or at any later
  sign-in.
- **A join link now carries a role** (A148). `join_links.role` with a `TenantRole` default of `STUDENT`,
  plus `join_link_class_only_for_students` (a class may be named only on a student link). Who may issue
  which role is an authorization rule, not a column: `joinLinkRoles()` in `src/server/authz/policy.ts`
  returns every role to a Super Admin and every role **except `MARKAZ_ADMIN`** to an ACTIVE Markaz
  Admin, so A52 still holds. The form offers exactly those roles and the server re-checks on submit.
- **Registration is one step** (A149): name, phone, email, password (students additionally gender and
  date of birth) → account created → signed in immediately → redirected to their own area. Minimum
  password length **8**, above Supabase's own floor of 6, because the link is bearer-grade and the
  password is all that protects the account afterwards. `src/app/[locale]/sign-in/page.tsx` now shows
  email + password first and keeps the emailed-code form below it, as the owner asked.
- **A Markaz can now be created with no administrator at all**, so the normal path is: Super Admin
  creates the Markaz (name + code only), then issues a `MARKAZ_ADMIN` link and sends it. `createTenant`
  takes `adminProfileId` as optional and writes `firstAdminId: null` into the audit event in that case.
- **Three security properties, each pinned by a test:**
  - `createAuthUserWithPassword` returns `{ state: "exists" }` and sets **nothing** when the address
    already has an account — a bearer link must never seize an address its holder does not control
    (A150). That person signs in first instead, and the link then adds only the membership.
  - `signInWithPassword` always reports `invalid_credentials`, whether the address is unknown or the
    password is wrong, so sign-in cannot be used to enumerate accounts. A 429 maps to `rate_limited`.
  - The use ceiling is still claimed in one atomic `UPDATE ... RETURNING` inside the transaction, so two
    simultaneous redemptions of a last remaining use cannot both succeed.
- **Migration 25 (`20261122000300_join_link_roles`) applied to the DEVELOPMENT Supabase project.**
  ADDITIVE only: one column with a default and one CHECK. `scripts/compare-schema.mjs` then reports
  **"No differences"** against the full repo at 25 migrations — 35 tables / **401 columns** /
  **190 constraints** / 113 indexes / 35 enums / 14 policies / 13 functions / 8 triggers / 70 grants.
- **Verification: 824/824 tests in 39 files**, lint clean, typecheck clean, `npm run build` clean with
  every `/join/[token]` route present. (Still run with the sibling worktree's vitest binary — the
  open issue from the previous entry is unchanged and not root-caused.)
- **Two gaps recorded rather than hidden** (A151): there is **no "forgot password"** — no mail can carry
  a reset, so for now a Markaz Admin issues a fresh link — and **email addresses are not verified**, so
  the address is an identifier and not a proven contact. An SMTP provider closes both; it stays
  undecided.
- **Committed, pushed and deployed** (`4951392..63d75b0`). Pre-push secrets scan over the full
  `git log -p --all` history (65,931 lines): **2 matches, both prose** — a sentence in PROGRESS.md
  describing the scan itself and a comment in `.env.example` naming the `sb_secret_` prefix. No
  credential. Vercel rebuilt from the GitHub push automatically (41 s, Ready).
- **Verified against the live production URL:** `/sw/sign-in` returns 200 and serves the password form
  (`id="password-email"`, `id="password-password"`), and `/sw/join/notarealtoken` returns the single
  Swahili refusal that covers unknown, expired, cancelled and full alike — the state of a link still
  cannot be probed in production.

## 2026-11-26 — UI redesign F0 + F1: tokens, app shell, role-aware navigation (A152, A153)

- **Plan saved** as [docs/system/ui-plan.md](docs/system/ui-plan.md): the owner chose the layout
  system and colour family of a dark learning platform (screenshots kept on the owner's machine,
  not in this public repo), with our own values, wordmark and text. Phases F0–F7 by role.
- **F0:** tokens approved and written into design-system.md §2 and `src/app/globals.css` (dark navy
  `#0E1521`, orange `#F5922A`, dark-only for now); Inter / Lexend / Noto Naskh Arabic via `next/font`
  (no new package); manifest and theme colour updated.
- **F1:** new shell in `src/app/[locale]/layout.tsx` — sticky top bar (wordmark, language switcher,
  Sign in button or account avatar), icon rail on desktop, bottom bar on phones (< 900 px).
  Navigation is built server-side from the Actor (`src/server/navigation.ts`), active state on the
  client (`src/lib/navigation.ts`, `src/components/app-nav.tsx`); it is never authorization (A153).
  Component classes restyled in place (cards, pill badges, buttons, tables, forms) and new ones added
  (tabs with counts, chips, progress, KPI tiles, empty state, card grid), so every existing page
  picks up the new look without a rewrite. New nav strings in sw/en/ar; `tests/unit/navigation.test.ts`.
- **Verification:** Node.js LTS (v26.13.1) installed with winget on owner approval, `npm ci` from the
  lockfile. **841/841 tests in 40 files** (one i18n allow-list addition: "Markaz" is the same word in
  sw and en), lint and typecheck clean, `npm run build` clean (fonts fetched at build time).
  `next start` serves `/sw` and `/ar/sign-in` with the new shell, `dir="rtl"` for Arabic. The earlier
  "vitest fails in this checkout" issue did not reproduce on this fresh install. There is no
  `.env.local` on this machine, so Supabase is "not configured" locally and the signed-in navigation
  could only be checked through the unit tests, not in a browser.
  Nothing committed, pushed or deployed.
- **Committed** as `e1e87b6` (local only, owner-authorised; repo-local git identity set to the same
  author as earlier commits).

## 2026-11-26 — UI redesign F2: sign-in, join and invitation pages

- New `AuthLayout` (`src/components/auth-layout.tsx`): welcome panel (Al-‘Alaq 96:1 in Noto Naskh
  Arabic with full tashkīl, a title, three points) beside the form card; card only below 900 px.
- Sign-in: email + password first; the emailed-code route kept (A149) but folded into a
  `<details>` below it. New `PasswordInput` with a show/hide toggle (sign-in and join forms); it only
  switches the input type locally. Form ids unchanged (`password-email`, `password-password`).
- Join and invitation pages use the same layout; their logic is untouched. New `authPanel` strings
  and `auth.showPassword` / `auth.hidePassword` in sw/en/ar.
- **Verification:** 841/841 tests in 40 files, lint, typecheck and `npm run build` clean; with
  `.env.local` now present, `next start` serves `/sw/sign-in`, `/ar/sign-in`, `/sw/join/…` and
  `/en/invite/…` with the new layout (200).
- **Committed `42fe1a5`, pushed and deployed** (owner-authorised): pre-push scan of the full
  `git log -p --all` history (68,459 lines) for JWTs, `sb_secret_`/`sb_publishable_` keys,
  credentialed Postgres URLs, private keys and API tokens — **0 matches**; only `.env.example` files
  tracked. `31047ba..42fe1a5` pushed to `origin/master`; Vercel rebuilt automatically and
  https://elimu-yenye-manufaa.vercel.app/sw/sign-in serves the new layout (200).

## 2026-11-26 — UI redesign F3: student home dashboard

- **Home (`/{locale}`) is now a dashboard when signed in.** Signed out it is still the public
  introduction. For a student: "Your next class" (a LIVE session with *Enter class*, otherwise the
  earliest scheduled one — only from classes holding a seat, ACTIVE/GRACE), "My classes" as cards
  (subject badge, enrollment-state badge, primary teacher, paid-class note), the three latest
  corrections with a play button for the current clip, and an attendance calendar for the current
  month in the Markaz time zone (UTC when unset, A131) with present / late / absent colours and a
  summary. Everyone else gets greeting + quick-link cards to their areas until F4–F6.
- **Built only from existing, already-authorizing services** (`listMyTenants`, `listClasses`,
  `getClassOverview`, `listMyAttendance`, `listStudentCorrections`); no new query, no business
  logic, schema or authorization change. Selection and calendar logic is pure and tested
  (`src/lib/student-dashboard.ts`, `tests/unit/student-dashboard.test.ts`).
- **Student navigation:** a student now also gets a "Classes" link (their first Markaz's classes
  page, which already shows them only their own classes). Classes page restyled as a card grid for
  everyone.
- New `dashboard` strings in sw/en/ar.
- **Verification:** **852/852 tests in 41 files**, lint, typecheck and build clean; signed-out `/sw`,
  `/ar` and `/en/sign-in` return 200 on `next start`. **The signed-in dashboard has not been seen in
  a browser** — that needs a DEV student account and a sign-in.
- **Committed `be6405f` and pushed** (`42fe1a5..be6405f`, owner-authorised; scan of the new commits
  for credentials: 0 matches). Vercel redeployed; the live `/sw` serves the F3 build.

## 2026-11-26 — UI redesign F4: teacher home and class page tabs

- **Teacher home** (`src/app/[locale]/_home/teacher-home.tsx`): KPI tiles (classes taught, students
  holding a seat, sessions in the next 7 days, corrections recorded), the sessions in the next 7 days
  (LIVE first, with *Enter class*; scheduled ones link to the class page's sessions, where Start/End
  keep their own permission check), and a table of the classes taught (subject, my role, seats, next
  session). A teacher who is also a student sees "My own learning" below it.
- **Built only from existing services** (`listMyTenants`, `listClasses`, `getClassOverview`,
  `listTenantCorrections`), filtered to classes the person currently teaches; pure ordering helpers
  in `src/lib/teacher-dashboard.ts` with tests.
- **Class page:** subject / archived / paid-class badges above the title, session status badges
  coloured by state, and a sticky in-page tab bar (`src/components/section-tabs.tsx`) built from the
  sections the page already rendered for that person — it shows nothing the page did not.
- Added the missing `.badge-muted` style (F3 used it for ended enrollments).
- **Not done, by dependency:** the whiteboard-first Live view — there is still no RTC/whiteboard
  transport (A35).
- **Verification:** **855/855 tests in 42 files**, lint, typecheck and build clean; `next start`
  serves `/sw` and a class route (200). Signed-in views not yet seen in a browser.
- **Committed `a4542e0` and pushed** (`be6405f..a4542e0`, owner-authorised; credential scan of the new
  commit: 0 matches). Vercel redeployed.

## 2026-11-26 — UI redesign F5: Markaz Admin overview, finance desk, Markaz switcher

- **Navigation follows the Markaz in the URL.** The layout now sends one link set per ACTIVE Markaz
  (`buildNavByTenant`); the client picks the set for `/{locale}/markaz/{id}/…` (`navForPath`,
  `tenantFromPath`, guarded against `__proto__` and malformed escapes) and falls back to the first
  Markaz elsewhere. A preferred Markaz the person does not belong to is ignored.
- **Markaz switcher** (`src/components/markaz-switcher.tsx`): a no-JavaScript `<details>` list of
  the person's Markaz, on the Markaz page and (keeping `/finance`) on the finance page — there only
  Markaz where the person may verify payments. Shown only with two or more.
- **Markaz page:** title with code and action buttons in one header; for a Markaz Admin, KPI tiles
  (students, active classes, payments to verify → finance, open join links → that section), using
  data the page already loads plus `listClasses` / `listPaymentSubmissions`, both authorizing; sticky
  section tabs over the page's long list of sections.
- **Finance desk:** KPI tiles (to verify, enrollments waiting for payment); payments as a table
  with tabs Pending · Verified · Rejected · All with counts (`?status=`, unknown values fall back to
  Pending; the filter only narrows the already-authorized list); status and enrollment-state badges
  coloured. Verify / Reject forms unchanged.
- Open-join-link counting is a pure tested helper (`src/lib/admin-dashboard.ts`); `react-hooks/purity`
  rejected `Date.now()` in render.
- **Verification:** **863/863 tests in 43 files**, lint, typecheck and build clean; `next start`
  serves the Markaz and finance routes in sw/ar, including `?status=` values (200). Signed-in views
  not yet seen in a browser.
- **Committed `10d6d30` and pushed** (`a4542e0..10d6d30`, owner-authorised; credential scan of the new
  commit: 0 matches). Vercel redeployed.

## 2026-11-26 — UI redesign F6: parent home and Super Admin platform page

- **Parent home** (`src/app/[locale]/_home/parent-home.tsx`): "My children" — one card per child with
  an ACTIVE link (Markaz badge, attended X of Y, number of corrections, the last five attendance
  entries as date + class + Present/Absent · On time/Late badges, and a link to that child's section
  of the account page). Pending link requests are counted in a callout; with no child yet, an empty
  state links to the account page to request one. Data from `listMyParentLinks`,
  `listChildAttendance` and `listStudentCorrections`, each of which re-checks the link (A41, A127):
  dates only, never times or durations.
- **Home composition:** quick links (admin, finance, Super Admin), then teaching, own learning and
  children, each later block divided. A parent with no other role gets no quick-link card for the
  account page alone.
- **Platform page:** KPI tiles (Markaz, appointment requests, Option C requests — each jumps to its
  section), sticky section tabs, and the Markaz list as a table (name, code, and the Markaz
  Administrator link form folded into a `<details>`). All forms and actions unchanged.
- **Verification:** **863/863 tests in 43 files**, lint, typecheck and build clean; `next start`
  serves `/sw`, `/ar/platform` and `/en/account` (200). Signed-in views not yet seen in a browser.
- **Committed `e59934a` and pushed** (`10d6d30..e59934a`, owner-authorised; credential scan of the new
  commit: 0 matches). Vercel redeployed.

## 2026-11-26 — UI redesign F7: public landing page and site footer

- **Landing page** (`src/app/[locale]/_home/landing.tsx`, the signed-out home): hero with headline,
  subtitle, three check points, *Start now* (→ sign-in) and *I have a join link* (a disclosure that
  explains opening the Markaz's link); a grid of the eight subjects with their Arabic names (content,
  shown with tashkīl in every language) and localized captions; "How it works" in three steps; one
  card per role (students, teachers, Markaz administrators, parents); a closing call to action.
- **Honest by construction:** no sign-up button (A45, A65 — sign-ups stay disabled), and no invented
  figures, ratings, partner logos or testimonials.
- **Site footer** (`src/components/site-footer.tsx`) on every page: wordmark, tagline, the
  early-version note, links to pages that exist (home, sign in, account), language links, rights
  line. Static, so it prerenders with the layout; no year is computed (a `new Date()` in a
  prerendered layout would fail under `cacheComponents`). Main content and footer now sit in a
  `.content-col` beside the rail; the phone bottom-bar padding moved there so the footer is never
  hidden behind the bar.
- New `landing` and `footer` strings in sw/en/ar; a whiteboard icon for the teacher card.
- **Verification:** **863/863 tests in 43 files**, lint, typecheck and build clean; `next start`
  serves `/sw`, `/en`, `/ar` with hero, 8 subject tiles, call to action and footer, and the footer on
  `/sw/sign-in` (200). Committed and pushed on owner request; Vercel redeploys from the push.
- **With F7 every phase of [docs/system/ui-plan.md](docs/system/ui-plan.md) is implemented.** Still
  outstanding: seeing the signed-in views in a browser, the whiteboard-first Live view (needs A35),
  and real brand icons for the PWA (placeholders remain).

## 2026-11-26 — Owner decisions: RTC vendor (A154) and logo (A155); legal pages and light theme authorized

- **A154 — RTC vendor resolved:** LiveKit for audio, Supabase Realtime for the live whiteboard,
  after the closed pilot (docs/testing/rtc-pilot-results.md). Recorded together with the pilot's
  known Supabase Realtime weaknesses (out-of-order delivery, higher RTT, no re-sync after offline),
  which the implementation must handle with sequence numbers and snapshot re-sync. A35 and open
  questions 8 / 60 marked resolved. **No media implementation yet** — A130 stays in force until
  that phase is authorized.
- **A155 — logo provided** (book, golden path, gold arch with teal pattern, navy rounded square).
  Not yet used in the app.
- **Authorized the same day:** Terms and Privacy pages and a light theme (see the next entry).

## 2026-11-26 — Light theme (A156) and draft Terms / Privacy pages (A157)

- **Light theme:** light token set in `src/app/globals.css`, applied by `html[data-theme="light"]` or,
  with no saved choice, by `prefers-color-scheme: light`. Hard-coded white overlays and the
  info-blue heading text became tokens so both themes read correctly. `src/components/theme-toggle.tsx`
  (sun/moon button in the top bar, `useSyncExternalStore` over the attribute and the media query)
  stores the choice in localStorage only; `THEME_BOOT_SCRIPT` (`src/lib/theme.ts`, inline in `<head>`)
  applies it before first paint, guarded so only `light`/`dark` are accepted and blocked storage
  cannot throw (`tests/unit/theme.test.ts`). Theme colour meta now has light and dark values.
- **Terms of use and Privacy policy** at `/{locale}/terms` and `/{locale}/privacy`, in sw/en/ar,
  linked from the footer. Written from what the system actually does; no invented address, law or
  contact. Both pages carry a **draft — not reviewed by a lawyer** notice.
- **Verification:** **866/866 tests in 44 files**, lint, typecheck and build clean (61 static
  pages); `next start` serves the legal pages in all three languages and the toggle on every page
  (200). Committed and pushed on owner request.

## 2026-11-26 — Owner logo in the app (A155)

- Icons built from the owner's logo with System.Drawing (crop to the rounded square, corners cut out
  anti-aliased or filled with the logo navy `#03174C`): `public/icons/icon-192.png`, `icon-512.png`,
  `icon-maskable-512.png` (art at 78 % for circular masks), `apple-touch-icon.png` (180), and
  `public/brand/logo-128.png` / `logo-512.png`. The placeholder `src/app/favicon.ico` was removed; the
  favicon is declared in the layout metadata because the root layout lives under `[locale]`.
- The logo replaces the placeholder dot beside the wordmark in the top bar and footer (`next/image`).
- **Fix found while verifying:** the locale proxy would have redirected `/brand/…` to `/sw/brand/…`;
  `brand/` is now excluded in its matcher, like `icons/`.
- Manifest splash background set to the logo navy. The accent colour is still the A152 orange — the
  logo's gold/teal were not adopted (open choice).
- **Verification:** 866/866 tests (full run before the favicon fix; unit tests, lint, typecheck and
  build re-run after it), `next start` serves the logo, all icons and the favicon link (200).
  Committed and pushed on owner request.

## Status snapshot

| Area | Status |
|---|---|
| Documentation foundation | Done (this pass) |
| Business rules BR-01–BR-13 | Recorded as approved (A26–A38), docs reconciled 2026-10-05 |
| Technology stack | **Approved** (A39), installed locally |
| Database schema | **All 25 migrations applied** to the DEVELOPMENT Supabase project (15 on 2026-10-16; six more at an unrecorded date after 2026-11-02 — see the 2026-11-04 entry; the last four on 2026-11-22). Exact parity with the full repo verified after that apply: "No differences" (35 tables / 401 columns) |
| Auth / tenancy / roles / Parent links | Foundation implemented (no sign-in UI, no invitations, no link workflow) |
| PWA | Basic foundation (manifest, placeholder icons, minimal SW) |
| Tests | **824 local in 39 files, green 2026-11-22** (plus lint and typecheck; run with a sibling worktree's vitest binary — see that entry's open issue). Real-Supabase 41/41 and the 14-step UI E2E: last *recorded* run 2026-10-16 against 15 migrations, **not re-run since**; `tests/real/live-class-dev.test.ts` has still never been executed |
| Version control | Git initialized; first local baseline commit 2026-10-13; pushed 2026-11-02 to the public GitHub repo ahmanwema/elimu-yenye-manufaa. **2026-11-04: that remote was the only surviving copy** — the local folder was empty and the project was re-cloned from it |
| Auth / onboarding / i18n | Implemented locally (**email + password primary** since 2026-11-22, A149; OTP + magic link kept as a second route; invite-first; sw/en/ar + RTL) |
| Parent links | Full workflow implemented (request/create → verify → activate → revoke) with explicit permissions and audit history |
| Correction & recording media | Policy foundation implemented locally (A66–A80): consent, primary/history clips, M4A ≤ 60 s validation, approval, deletion lifecycle, audit; no RTC capture/extraction |
| Live Class architecture | Class structure/capacity/session foundation APPROVED (A101–A130); real-time layer still proposed (vendor undecided, A35) |
| Live Class implementation | Provider-neutral foundation implemented 2026-10-19 and **applied to DEV** (schema parity exact, 2026-11-04). Still **no media transport of any kind** — no audio, video, whiteboard or screen share (A35 undecided) |
| Self-service onboarding | Stages 1–2 implemented and applied to DEV (A141–A145, A148–A151): a Super Admin creates a Markaz, then issues a **role-carrying join link** (Markaz Admin, Teacher, Finance Officer or Student). The holder registers in one step with **their own password** and is signed in immediately — no mail is involved, at registration or afterwards. Students land in the existing payment flow. Stage 4 (open, uninvited teacher self-registration) **not started and undecided**. Open gaps: no "forgot password", and email addresses are unverified (A151) |
| Any other feature | Not started |
| Hosting/infrastructure setup | **Vercel project `elimu-yenye-manufaa`, connected to the GitHub repo** (2026-11-22, A146). No custom domain. Still pointing at the DEVELOPMENT Supabase project |
| First deployment | **Done 2026-11-22** — https://elimu-yenye-manufaa.vercel.app, public, verified live. NOT production: A65 still stands and sign-ups stay disabled |

## Next expected step

(2026-11-04) The DEV database now matches the repo exactly, so the schema work has nowhere further to
go without a business decision. The two things that actually unblock progress are both the owner's:
the **RTC vendor (A35)** — without it there is no audio, video, whiteboard or screen share, and Live
Class remains a state-and-chat page — and **concrete capacity numbers (OQ5)**, which the vendor
configuration and cost model depend on. Secondary, and cheap once authorised: **scheduled jobs
(OQ59)**, without which grace/suspension states and session safety-close never advance on their own.
Before any deployment, the Next.js critical advisory must also be resolved.

One verification debt is outstanding and should be paid the next time real-DEV tests are run for any
reason: `tests/real/live-class-dev.test.ts` has never been executed, and the base real-DEV suite has
not run since the last six migrations were applied.

(2026-10-19) Owner reviews the Live Class foundation report, confirms or changes the interim interpretations (open questions 53–58), and decides whether to APPLY the two Live Class migrations to the DEV project per the pre-apply plan. RTC vendor (A35), payment terms (OQ57) and job scheduling (OQ59) remain owner decisions.

Earlier (2026-10-16 and before, kept for history): Owner confirms the interpretations listed in the latest report (child proposal by Markaz Admins needs both explicit grants; registration-number format) and chooses the next feature scope. Production readiness is NOT approved; the Supabase project stays development-only.

## 2026-11-26 — Accent retuned to the logo gold (A158); Live Class media plan written

- `globals.css`: dark accent `#FBBC31` (hover `#FFCB5C`), success logo teal `#02ADA4`, warning the former
  orange `#F5922A`; light theme accent `#8A5A00`, success `#0E9A92`, warning `#E98A2A`. Docs updated
  (design-system.md §2, ui-plan.md, DECISIONS A158). CSS only; not committed yet.
- `docs/features/live-class-media-plan.md` (PROPOSED): phases M0–M5 for LiveKit audio and the Supabase
  Realtime whiteboard, acceptance criteria, cost, open questions. No install, migration or code.

## 2026-11-26 — Live Class media M0 (LiveKit setup), local only

- Owner created the LiveKit Cloud project and filled `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET`
  in `.env.local` (placeholders added to `.env.example`). A read-only `ListRooms` call accepted the keys
  (HTTP 200, 0 rooms); the values were never printed.
- Installed pinned `livekit-client` 2.22.4 and `livekit-server-sdk` 2.19.1.
- `src/env.ts`: `getLiveKitEnv()` / `isLiveKitConfigured()` (lazy, the secret is never echoed).
- `src/server/rtc/rtc.ts` (vendor-neutral contract: room per session, identity per device connection,
  `audioGrantFor(capabilities)` fails closed), `livekit.ts` (server-only adapter: mic is the only
  publishable source, no data publishing, "not found" treated as a no-op), `fake.ts` (tests).
- `tests/unit/auth-safety.test.ts`: the A35 "no vendor SDK" guard becomes the A154 boundary — LiveKit only,
  the server SDK imported in exactly `src/server/rtc/livekit.ts`, the browser SDK only in client
  components, still no Agora, pilot code or Realtime channel.
- Tests: `tests/unit/rtc.test.ts` (14), unit suite 304/304; `tests/real/livekit-dev.test.ts` 4/4 against
  LiveKit Cloud (random non-existent room; nothing created). Lint and typecheck green.
- Not done (not authorized): M1–M6, commit, push. Owner still to add the three LiveKit variables in Vercel.

## 2026-11-26 — Live Class media M1 (audio), local

- M0 committed and pushed (`37544ca`). Then M1 per docs/features/live-class-media-plan.md §7:
  `src/server/services/live-audio.ts`, `src/server/rtc/index.ts`, audio wiring in the live-class actions
  (new public action `audioTokenAction`, pinned in auth-safety), `src/components/live-audio.tsx`, the audio
  card on `/[locale]/live/[sessionId]`, `live.audio.*` strings in sw/en/ar.
- Tests: `tests/services/live-audio.test.ts` (12, PGlite + fake provider): grants per role/device, someone
  else's device refused, waiting student refused, handoff/revoke/removal/leave/end reach the room, a failed
  revoke disconnects the device. Unit suite 304/304; lint and typecheck green.
- Not yet verified with real audio between two devices — that needs the LiveKit variables in Vercel (or a
  local run) and a signed-in teacher and student on DEV.

## 2026-11-27 — M1 pushed; DEV join links for the audio test

- M1 committed and pushed (`5aca6ec`); Vercel has the LiveKit variables (owner).
- DEV write, on owner request: two single-use join links (TEACHER, STUDENT; 7 days) for the existing Markaz
  "Home Madrasa", created as its Markaz Admin exactly as `createJoinLink` does (hash only stored, audit
  `JOIN_LINK_CREATED`). Tokens were shown to the owner only, never written to a file. DEV before: 8 auth
  users, 1 Markaz, 1 Markaz Admin membership, no classes or sessions; the Markaz has no time zone yet
  (ad hoc sessions do not need one).
- First owner test (2026-11-27): the teacher link created a new account; the student link was redeemed
  while signed in as the owner's existing account, which therefore became a STUDENT of Home Madrasa too.
- DEV had **no Super Admin** (`platform_admins` empty), so nobody could issue a MARKAZ_ADMIN link (A52).
  On owner decision, the owner's account (the Home Madrasa Markaz Admin) was added to `platform_admins`
  on DEV. There is no audit action for granting platform admin, so it is recorded here instead.

## 2026-11-27 — Phone layout fix

- Owner screenshots: on a phone the page scrolled sideways and the bottom bar was cut off. Cause, measured
  with Chrome DevTools mobile emulation at 360 px: the top bar content was 558 px wide (app name, three full
  language names, theme, account). Fix: under 600 px the app name and full language names are visually
  hidden (still read by screen readers) and the switcher shows SW / EN / ع; buttons wrap instead of
  overflowing; long words wrap; the body clips any remaining horizontal overflow; bottom-bar items may
  shrink with ellipsis. After: layout width 360 = viewport, no element wider (sw home, sw and ar sign-in).

## 2026-11-27 — Open classes (A159); migration 26 applied to DEV

- Owner: a student who joined the Markaz must attend without being enrolled class by class.
  `classes.open_to_markaz` (migration `20261127000100_open_classes`, ADDITIVE, default false).
  `enrollIntoOpenClasses` runs inside `activateMembership` for STUDENT; `enrollMarkazStudentsIntoClass` runs
  when a class is created open or opened. Same seat/payment rules as manual enrollment; audit
  `ENROLLMENT_*` with `source: OPEN_CLASS`. Class create form ticks "open" by default; edit form can toggle it;
  "Open to all students" badge on the class page.
- Platform page: each Markaz row links to the Markaz page's join links (teacher / student / finance), since the
  platform form issues only Markaz Admin links (A52).
- Tests: `tests/services/open-classes.test.ts` (8). Full suite **900/900 in 47 files**; lint and typecheck green.
- DEV: `prisma migrate deploy` applied exactly the one pending migration; `compare-schema.mjs` → **"No
  differences"** (35 tables / 402 columns / 190 constraints / 113 indexes / 35 enums / 14 policies /
  13 functions / 8 triggers / 70 grants). DEV had no classes yet.

## 2026-11-28 — Class page fixes after the owner's first open class

- Auto-enrollment worked on DEV (class "lugha": the owner's student account enrolled ACTIVE), but the manual
  enroll form was still shown (with an empty list). Open classes now show the open-class note instead, and
  the manual form is hidden whenever nobody is left to enroll.
- "Start now" was a `<details>` disclosure that only revealed the form; the owner read it as a button that
  did nothing. The start-now form is now always visible with its button. No session had been created on DEV;
  the service starts ad hoc sessions fine with no Markaz time zone (reproduced on PGlite). A page opened
  before a deploy also cannot submit its forms until reloaded.

## 2026-11-28 — First real audio test PASSED (M1)

- Owner test on the deployed app with DEV data: the teacher (AMAN WEMA) started an ad hoc session of the open
  class "lugha"; the owner's student account joined and **the audio was heard** — the first end-to-end
  LiveKit audio between two devices in the product. Not yet reported: mic grant to the student, revoke
  enforcement, latency, quality, 4G.
- Markaz "Home Madrasa" time zone set by the owner: `Africa/Dar_es_Salaam`.
- Follow-ups made the same day (local, not yet committed): the Markaz time zone is now a pick list (East
  Africa first, every IANA zone with its current UTC offset; `timeZoneOptions` + tests); the class page shows
  a large "Ingia darasani" button when a session is LIVE, and session links are buttons.

## 2026-11-28 — Server errors on the owner's account: database pooler client limit

- Symptom (owner, deployed app): "This page couldn't load" on several pages for the owner's account.
- Reproduced locally against DEV (production build, owner signed in through `scripts/dev-signin-link.mjs`,
  A147): `/sw/account` and `/sw/markaz/<id>` failed with Prisma P2039 / `EMAXCONNSESSION max clients reached
  in session mode - max clients are limited to pool_size: 15`. Every data function the pages call succeeded
  on its own; the pages run many queries in parallel, each pool defaulted to 10 connections, and every
  Vercel instance has its own pool against a session pooler limited to 15 clients in total. The owner's
  account holds the most roles, so its pages run the most queries.
- Fix: `src/server/db.ts` caps the pool per instance (`DB_POOL_MAX`, default 3, `poolMax()` + unit test), and
  `DATABASE_URL` must use the **transaction pooler (port 6543)**; all statements are transaction-scoped
  (`FOR UPDATE` inside `$transaction`), which transaction mode supports. `DIRECT_URL` (migrations) stays on
  the session pooler. Local `.env.local` changed accordingly (port only); `.env.example` documents it.
- Verified locally with 6543 + pool 3: home, platform, account, Markaz, classes, class "lugha", finance and
  the LIVE session page all load for the owner, server log clean. **Vercel's `DATABASE_URL` must be changed
  by the owner** (5432 → 6543) for the deployed app.
- Deployed app verified after the owner changed Vercel's `DATABASE_URL` to 6543 and redeployed: all owner
  pages load (signed-in check of 9 pages).

## 2026-11-28 — Live page refreshes itself

- Owner test: a student raised a hand but the teacher saw no way to grant the mic. The grant button existed in
  "Participants", but the page never updated: the teacher saw neither the student nor the hand without reloading.
- `src/components/live-refresh.tsx`: while the session is LIVE (or the waiting room is open) the page re-renders
  every 5 s (`router.refresh()`, paused while the tab is hidden; the audio room stays connected). Raised hands
  are listed first, earliest first. Verified locally against DEV: 2 refreshes in 12 s on the live page, no error.
  A stop-gap until change notifications (media plan M2/M3).

## 2026-11-28 — Owner flow: one or two clicks into the lesson

- Owner: too many steps. New flow:
  - **Teacher:** "Start lesson" on the class page starts the session, joins it from this browser and opens the
    live page; audio connects by itself with the microphone on.
  - **Student:** "Enter class" opens the live page; it joins by itself (`LiveAutoJoin`), audio connects by
    itself, one big "✋ Ask to speak"; when the teacher allows it, the microphone turns on by itself (owner
    choice) and LiveKit still enforces the permission.
  - Live page: board area first (placeholder until M3), audio bar, then the teacher's participant list with
    one "Let speak / Mute" button per student (askers first), everything else under "More".
- Before joining, the caller's own connections that LiveKit no longer sees (older than 60 s) are closed
  (`closeMyStaleConnections`, `RtcProvider.listIdentities`) so a closed tab does not make the new device
  view-only. Stop-gap until the M2 webhook.
- Bugs found while verifying locally against DEV and fixed:
  - pooled connections closed by the transaction pooler failed the next query (P1017): `idleTimeoutMillis`
    10 s, `connectionTimeoutMillis` 10 s;
  - `LiveRefresh` started a refresh every 5 s even when a render took longer, each one superseding the last,
    so the page never updated: a refresh now starts only after the previous one finished;
  - the device cookie is `Secure` except on a plain-http local origin.
- Verified locally (production build, DEV, owner account): opening the live page joins and the audio bar
  reaches "connected" with no server error. Tests: 14 in `live-audio.test.ts` (2 new), unit 309; lint,
  typecheck, build green.

## 2026-11-28 — Live whiteboard (M3); migration 27 applied to DEV

- Details in docs/features/live-class-media-plan.md §8. Tests: `tests/services/whiteboard.test.ts` (13: order,
  pages, idempotency, who may write incl. view-only and Markaz Admin, reading, outsiders, the Realtime
  Authorization function on PGlite, server-only table). Full suite 920/920 before the last board tweak; unit +
  board + audio 336/336 after it; lint, typecheck, build green.
- DEV: `prisma migrate deploy` applied exactly `20261128000100_live_whiteboard`; `compare-schema.mjs` → "No
  differences" (36 tables / 415 columns / 198 constraints / 116 indexes / 36 enums / 14 policies / 14 functions /
  8 triggers / 72 grants); both Realtime policies present on `realtime.messages`.
- Two-browser test against DEV wrote a few test strokes to the "lugha" session.
- Bug found and fixed: the browser client did not hand its access token to Realtime, so the private channel never
  delivered; the token is now passed explicitly (`data-realtime` on the board shows the channel state).

## 2026-11-28 — Student stopped hearing the teacher once their own mic opened

- Owner test (different rooms): when the student's microphone was on, the student's phone no longer played the
  teacher. LiveKit state was correct (teacher publishing). Cause: mobile browsers switch their audio session when
  capture starts and pause / silence playing media. Fix in `live-audio.tsx`: `webAudioMix: true` (LiveKit's
  recommended playback path for mobile), playback resumed after every microphone change, remote audio elements
  restarted when paused, "tap to listen" when the browser refuses. Needs a phone to confirm.

## 2026-11-28 — M2: presence from the LiveKit webhook

- Owner confirmed teacher and student now hear each other (phone playback fix).
- Webhook route, `live-presence.ts`, `closeConnectionFromMediaServer` / `closeSessionConnectionsFromMediaServer`
  (see media plan §9). Tests: `tests/services/live-presence.test.ts` (7: event-time close + attendance,
  idempotency and foreign rooms/identities, view-only takeover with mic kept, seat freed for a waiting student,
  clock skew, room_finished, signature accept/refuse). Unit 309/309; lint, typecheck, build green.
- Local check: unsigned and badly signed POSTs → 401, GET → 405, a POST signed with the real secret → 200 (unknown
  device, nothing changed).
- Pending: the owner adds the webhook URL in LiveKit Cloud; then a real "close the tab" test.

## 2026-11-28 — M6: automatic lesson recording and the replay with sound (A160)

- Details in docs/features/live-class-media-plan.md §10; decision A160. Tests: `tests/services/session-audio.test.ts`
  (14: automatic start / no Option C / scheduled lesson, piece reserve-upload-confirm with server-clock offsets,
  conflicts, formats, size, own teacher + own connection only, last piece after the end, consent-based mix list,
  replay readers / parents and other Markaz refused / not before the end / revoked audio hides, unconfirmed
  pieces). Full suite **941/941 in 52 files**; lint, typecheck, build green.
- DEV (owner-approved): migration `20261128000200_recording_audio_chunks` applied, `compare-schema.mjs` → "No
  differences" (37 tables / 426 columns / 205 constraints / 119 indexes / 36 enums / 14 policies / 14 functions /
  8 triggers / 74 grants); private bucket `recordings` created (10 MiB, audio/webm, audio/mp4, audio/ogg); Option C
  for Home Madrasa requested and enabled through the normal services as the owner's account (audited).
- End-to-end on the deployed app (two headless browsers, fake microphone tone): the teacher clicked "Start now", the
  lesson was auto-recorded ("This lesson is recorded" shown), the teacher drew and ended the lesson after ~75 s. DEV
  then held two finalized pieces (WebM/Opus: 13.4 s → 60 s, 244 KB; 75.6 s → 18.7 s, 51 KB) and the stroke at 19 s;
  the viewer's replay showed 1:34, played the audio from 0:13 and drew the stroke at 0:19. Each piece was fetched
  only when reached (~7 s stall): pieces now preload one ahead; re-checked locally — the clock runs without stalling.

## 2026-11-29 — Whiteboard pages and replay timing (A161)

- Owner confirmed the replay works with sound and writing. Requested: "＋" for a fresh page without wiping the full
  one, and a strip of pages beside the board to go back to; reported the writing ~4 s behind the voice in the replay.
- Pages: `PAGE` rows in board order (`src/lib/board-pages.ts` shared by server, live board and replay); strokes go on
  the page shown; "+" = one past the highest page; only teaching roles turn pages; "Clear board" removed (old CLEAR
  rows still read as "next page"). The live board loads the whole board, draws the current page big and every page
  small in the strip (the page being written on refreshes a few times a second).
- Timing: the stroke was timed at pen-up (server receive time), so a 3–4 s line appeared only when finished. Each
  stroke now carries its drawing time (`drawn_ms`, client stopwatch, 0..120 s) and the replay draws it over that time.
- Migration `20261129000100_whiteboard_pages` (ADDITIVE: enum value `PAGE`, column `drawn_ms` + CHECK) written
  locally. Tests: whiteboard 15 (pages, +1 limit, students cannot turn pages, malformed PAGE/CLEAR refused),
  replay drawMs.
- Full suite **943/943 in 52 files**; lint, typecheck green.
- DEV (owner-approved): `prisma migrate deploy` applied exactly `20261129000100_whiteboard_pages`; `compare-schema.mjs` →
  "No differences" (37 tables / 427 columns / 206 constraints / 119 indexes / 36 enums / 14 policies / 14 functions /
  8 triggers / 74 grants).

## 2026-11-29 — Replay: voice ~5 s ahead of the writing (A161 follow-up)

- Owner: live is in step, but in the replay the voice runs ~5 s ahead of the board. DEV data of that lesson: piece 1
  reserved at +17.5 s, piece 2 at +90.2 s although piece 1 ended at +77.5 s — a 12.7 s gap that is not in the audio.
  Cause: times were taken when the server HANDLED a server action, but Next.js runs one browser's actions one at a
  time, so a reservation (and a stroke store) can wait seconds in that queue.
- Fix: `/api/time` (plain route, outside the action queue) + `src/lib/server-clock.ts` (NTP-style, shortest of 4 round
  trips). The recorder reports each piece's real start (`MediaRecorder.onstart`) and the board each stroke's finishing
  time, on the server clock. The server believes them only in a window (piece: 5 s before to 60 s after it was
  reserved, never in the future; stroke: the last 60 s, never in the future), else keeps its own time. The recorder
  also waits for a running AudioContext before starting a piece and resumes it on the next tap.
- Tests: piece real start accepted / implausible ignored; stroke time accepted / out-of-window ignored.

## 2026-11-29 — "Live" in the navigation; the start-a-lesson window (A162)

- Owner: add a Live item beside Home / Markaz / Classes / Account where a student finds every lesson going on now; a
  teacher taps a class (e.g. "lugha", "Mazoezi") and a window opens to plan a lesson or "Start now" straight into class.
- `src/server/services/live-hub.ts` (`getLiveHub`: live lessons the person may enter + classes they may start),
  `/[locale]/live` page (self-refreshing; paused while a window is open), `StartLessonDialog` (native <dialog>,
  showModal, focus on "Start now", Esc / backdrop closes) with server-rendered forms (`live/start-lesson-forms.tsx`),
  "▶ Start" on class cards, nav key `live` with a broadcast icon (sw label "Live" by the owner's wording).
- Tests: `tests/services/live-hub.test.ts` (2), navigation tests updated (Live after Home; phone bar keeps it).
  Checked locally in headless Chrome as the teacher (desktop and 360 px): nav Mwanzo / Live / Markaz / Madarasa /
  Akaunti, both classes as buttons, the window opens with focus on "▶ Anza sasa".

## 2026-11-29 — Lesson preparation: books and notes on the board (A163)

- Owner: a teacher prepares the lesson before class — uploads a book (PDF) or notes; in the live class each page is
  its own slide, readable and scrollable on a phone, with the pen to mark it; and the class remembers where the teacher
  stopped. Answers: per class (1-a); PDF or pictures first; students see only pages used in class and the replay, no
  download; one PDF up to 30 MB and 300 pages. `pdfjs-dist` approved.
- Migration 30 `20261129000200_lesson_materials` (ADDITIVE + the colour CHECK now also accepts #RRGGBBAA):
  `lesson_materials`, `lesson_material_pages` (server-only, RLS on, grants revoked), `live_whiteboard_strokes.material_page_id`
  with a composite FK that keeps it inside the class.
- `src/server/services/lesson-materials.ts` (create, reserve/finish pages with server-side size check, archive, list
  with where-we-stopped, the lesson's library, picture authorization), `/api/lesson-pages/[pageId]` (re-authorizes,
  redirects to a 5-minute signed link), `src/server/actions/lesson-materials.ts`; the whiteboard service accepts a
  prepared page on a new board page and repeats it on later moves.
- UI: the preparation page (upload with progress, list, "stopped at page N", lesson history, remove), "📚 Preparation"
  links (class page, start-a-lesson window), the board (picture under the ink, highlighter, hand tool, zoom, follow the
  teacher, "📖 Book / notes" picker with "continue at page N", ‹ › through the book), the replay shows the pages.
- Tests: `tests/services/lesson-materials.test.ts` (5), `tests/unit/board-pages.test.ts` (1), whiteboard tests updated. 954/954 in 55 files, lint, typecheck, build green.
- DEV (owner-approved 2026-11-30): `prisma migrate deploy` applied exactly `20261129000200_lesson_materials`;
  `compare-schema.mjs` → "No differences" (39 tables / 450 columns / 220 constraints / 127 indexes / 36 enums /
  14 policies / 14 functions / 8 triggers / 78 grants); private bucket `lesson-materials` created (3 MiB; image/webp,
  image/jpeg, image/png).
- End to end on the local production build against DEV (headless Chrome; teacher on desktop, student at 390 px with
  touch): a 3-page Arabic PDF with tashkil uploaded in ~16 s (WebP 1400×1981, 21–32 KB a page); "Start now"; 📖 lists
  it with "continue at page 1"; page 1 then › page 2 shown and written on; stored PAGE rows carry the book pages; the
  student's phone shows page 2 and the ink, full width, no sideways overflow; at 🔍 200% the page scrolls up/down and
  sideways inside the board only; a hand scroll shows "↓ Back to where the teacher is"; the shown page loads, the unshown
  page 3 is refused (404); after the lesson the preparation page reads "🔖 You stopped at page 2"; the replay shows the
  page under the ink. All 8 test materials were then removed through "Remove" (archived; pictures stay in the private bucket).
- Fixes found by that run: (1) one dropped database connection failed the whole upload — reserving and finishing a
  batch are now retried (only on an unexpected failure, never on a refusal); (2) the picker stayed empty 8–60 s at the
  start of a lesson because one browser's server actions run one at a time (joining, audio, recording first) — the
  teacher's library and the pages the board already shows now come with the page, and a page opened later is shown
  from its id at once (its shape from the picture until its details arrive). Picker now instant. 954/954, lint,
  typecheck, build green.

## 2026-11-30 — The lesson's book on Live (A164)

- Owner: a subject (class, e.g. "lugha") holds several books; on Live the teacher taps the class, then its books as
  cards, then a book opens the start-a-lesson window; students' Live cards say which subject and which book. Proposal
  accepted ("nakubali"): students see title and page only, no cover; a book is optional; schedules' default book later.
- Migration 31 `20261130000100_lesson_book` (ADDITIVE: `live_sessions.material_id`, index, composite FK to
  `lesson_materials(id, class_id, tenant_id)`). **Applied to DEV** on owner approval ("ndio endelea");
  `compare-schema.mjs` reports "No differences" at 31 migrations.
- Services: `requireLessonBook`, `openLessonBook` (on start, an empty board's first row is a PAGE row binding board
  page 1 to the book where the class stopped), `listClassBooks` (staff; cover = page 1; book in use first),
  `lessonBooksNow` (Live cards: latest book page shown, else the starting book); `startAdHocSession`,
  `createScheduledSession` take `materialId`; `startSession` opens the book.
- UI: Live → class cards (links) → `/live?class=…` book cards (cover, "🔖 p. N / total", blank board, upload) → the
  start window titled "class · book", noting the page it opens on; Live-now cards show "📖 book · p. N"; the class
  list's "▶ Start" leads to the same cards.
- Tests: `tests/services/lesson-book.test.ts` (4). Full suite **958/958 in 56 files**; lint, typecheck, build green.
- E2E (local production build against DEV, headless Chrome): **19/19 passed**. Upload a 3-page PDF, go from the class
  list's "▶ Anza" or the Live class card to the book cards (cover loaded, "Kurasa 3 · bado hakijaanza", blank board,
  upload), open the start window ("Mazoezi · book"), start. The board opens on book page 1 without opening the book
  picker. Turn to page 2; a student on a phone sees "📖 book · uk. 2" with no cover. End the lesson; the card shows
  "2 / 3"; the next lesson opens on book page 2. Test books were archived afterwards, and no lesson was left open.
- Fix (owner report from the deployed app, phone): a student already in the lesson saw only book page 1. Later
  pages showed a broken picture. Cause: the teacher's board broadcasts a page turn before the server stores it, and
  until the store lands the picture route refuses the page (a student sees only pages shown in the lesson). The
  board never asked again. Page 1 was not affected, because it is stored when the lesson starts. Now a refused page
  picture (main board and strip) is asked for again after 0.5, 1, 2, 4, 8 and 16 s. The route and its rule are
  unchanged. E2E with the student present while the teacher turns pages 2 and 3: both shown, on retry 1 and 2.
- Fix (owner report from the deployed app, 2026-12-01), part 1: after zooming, a student on a phone could not move
  the page in any direction. The board let the browser zoom the whole page, and `overscroll-behavior: contain` kept
  every one-finger drag over the board inside it. Now two fingers zoom a book page inside the board, up to 300%:
  the sheet is scaled while pinching, and on release the point under the fingers stays put. One finger moves
  around, and following the teacher stops. The board no longer holds drags at its edges. The 🔍 button steps up
  from the current zoom. The ink canvas is kept at most 16 Mpx, because phones refuse larger ones.
- Fix, part 2: after "+" for a blank page, the teacher lost the book arrows. A page without a book now shows
  "‹ 📖 Rudi kitabuni · uk. N ›" for the nearest earlier book page (else a later one). The button goes back to that
  board page, and the arrows open the book's previous or next page. New label `live.board.backToBook` (sw/en/ar).
- E2E (phone with touch, teacher on desktop): **14/14 passed**. A pinch took the sheet from 338 to 1014 px while the
  page zoom stayed at 1. One-finger drags moved the page down, sideways and back. On "+", the board offered
  "Rudi kitabuni · uk. 1"; › opened book page 2; after another "+" it offered uk. 2 and went back; the student
  followed. CDP's `synthesizeScrollGesture` does not scroll even a plain page in headless Chrome, so the drags are
  real touch events.

## 2026-12-01 — The Markaz name in the top bar

- Owner request: the top bar should show the name of the madrasa the student or teacher belongs to, not
  "Elimu Yenye Manufaa".
- Signed in with an ACTIVE membership: that Markaz's name. Someone in several Markaz sees the one in the URL, else
  their first, as the navigation does (`brandTenant` in `src/lib/navigation.ts`). Signed out, a parent only, or a
  Super Admin with no membership: the app name. The names come from `myMarkazNames` (services/tenants.ts), which
  reads only the person's own Markaz. They stream into the static shell behind Suspense, with the app name as the
  fallback. On phones under 600 px the name stays hidden as before, because the top bar has no room. The logo and
  the footer are unchanged.
- Tests: +2 (navigation, tenants). Browser check on the local build against DEV: teacher and student see "Home
  Madrasa"; signed out sees "Elimu Yenye Manufaa".

## 2026-12-08 — Qur'an darsa stage Q1: content, juz gate, reciters, self-study (A165–A169)

- **Owner input (2026-12-08):**
  - answers A, B and C to the Q1 plan (A169): a Quran Foundation reciter as well as uploaded pieces; students see a juz only after the Super Admin has checked it against the printed Mus-haf; open registration is a separate stage after Q1;
  - five authorizations: Q1 code and migration 32 locally with tests; the DEV apply and two private buckets; the Quran Foundation keys in Vercel and a deploy; a scheduled sync; one local commit;
  - a push, which is what deploys, is confirmed with the owner after the secrets scan.
- **Built locally.** Details and paths are in [docs/features/quran-q1-plan.md §10](docs/features/quran-q1-plan.md).
  - Migration 32 (ADDITIVE): 13 server-only Qur'an tables.
  - Content Sync of `quran_core:1` and `mushafs:19`. The token is stored only after a complete run, and a run that fails keeps the old copy. Page fonts are copied into our private `quran-fonts` bucket and rechecked weekly by ETag.
  - The checksum-pinned juz sign-off gate is computed on every read, so a changed page closes its juz at once.
  - The Mus-haf reader: 604 pages, colour fonts, headings and the bismillah, zoom.
  - Reciters of both kinds, with contiguous pieces from word to word. Self-study: play, wait, repeat, next, and a private resume point.
  - Audio: uploaded pieces through 120-second signed URLs; Quran Foundation recitations relayed by our server, so no browser contacts a third party.
  - Super Admin pages at `/platform/quran`, "Qur'ani" in the navigation, and sw/en/ar strings.
  - `vercel.json` runs `/api/cron/quran-sync` daily at 02:15 UTC (Bearer `CRON_SECRET`).
- **Found on the real data, and fixed.**
  - Quran Foundation's `position_in_line` is wrong on 2,376 of the mushaf's lines; on page 604, the first word of 112:4 was drawn last. Words are now ordered by reading order, which matches `position_in_page` on all 604 pages.
  - The layout checksum now orders rows totally, so repeated positions cannot close a juz for no change.
  - The study card no longer covers the page when no reciter exists; it is sticky only while studying.
  - A page now reads only the pages of its own juz for the gate, not all 604, and its queries run in parallel.
- **Tests.** Five new files with 89 tests; **1,050/1,050 in 61 files**, plus lint, typecheck and build. Secrets scan of the 375 files to commit: 0 matches. The new files cover:
  - layout rules;
  - RLS and constraints for the 13 tables;
  - sync, with a scripted Quran Foundation;
  - the juz gate by role;
  - reciters, pieces, uploads, self-study and audio permissions.
  
  The i18n allow-list gained "Quran Foundation" and three symbol buttons.
- **DEV (`jahyvgzqxqldaatitfvz`).**
  - Read-only preflight: 31 migrations applied before this; migration 32 then applied with `prisma migrate deploy`.
  - Buckets `quran-fonts` and `quran-audio` created: private, 2 MiB.
  - `compare-schema.mjs`: **No differences** (52 tables / 557 columns / 261 constraints / 161 indexes / 36 enums / 14 policies / 14 functions / 8 triggers / 104 grants).
  - First sync through the cron route of a local build: text and layout about 300 s, then 604 fonts (about 51 MB) in 241 s; a run with no changes takes about 23 s.
  - Data: 114 surahs, 6,236 ayahs, 83,665 words, 604 pages, 4 of them in two juz.
  - Layout checksums were recomputed once after the ordering fix (227 pages). No juz is signed and no reciter exists yet.
  - `CRON_SECRET` is in `.env.local`; it was never printed.
- **Browser check** (headless Chrome against the local build and DEV, as Super Admin): pages 1, 2, 3, 50, 582, 600 and 604 drawn, no third-party request, and the cron route refuses a missing or wrong secret.
- **Waiting on the owner:**
  - the juz sign-off against the print;
  - the first reciter;
  - a student session on a real phone;
  - the Quran Foundation keys and `CRON_SECRET` in Vercel;
  - push and deploy, after the secrets scan.

## 2026-12-14 — Live Qur'an halaqa (A171) built; migration applied to DEV

- The owner approved the plan in [docs/features/quran-live-plan.md](docs/features/quran-live-plan.md) and applying its migration to DEV. What was built is in §10 of that plan.
- **DEV:**
  - read-only drift check before the apply (`COMPARE_UNTIL=20261208000100_quran_q1`): No differences;
  - `prisma migrate deploy` applied exactly `20261214000100_quran_halaqa`;
  - `compare-schema.mjs` (now also comparing the three new triggers): **No differences** (53 tables / 572 columns / 270 constraints / 164 indexes / 38 enums / 14 policies / 18 functions / 11 triggers / 106 grants);
  - policies `live_quran_receive` and `live_quran_send` exist on `realtime.messages`.
  
  Every existing class stays GENERAL (2 classes). All 30 juz were already signed off on DEV.
- **Tests:** 15 new; **1,093/1,093 in 64 files**, lint, typecheck and build green.
- **Not done:** commit, push and deploy (waiting for the owner); a run with a real teacher and two students.
- **Same day, A172 (owner):**
  - every active teacher gets their own Qur'an halaqa automatically (`ensureTeacherHalaqa`, serialized per teacher with an advisory lock), and the Live page has a "Qur'an halaqa" tab with "Start";
  - the administrator's courses page lists every teacher's halaqa so students can be assigned to it;
  - the "Kind of class" choice was removed from the forms;
  - "Darasa / Class" is now shown as "Somo / Course" (subject from a fixed list + book), with the subjects Nahw, Sarf, Balagha, ʿArud and Qawafi, and Adab added at the owner's request.
  
  No migration. **1,097/1,097 tests in 64 files**; lint and typecheck green. Nothing committed, pushed or deployed.


## 2026-12-14 — Markaz page: assign teachers and students (A172)

- The Markaz page now opens with two sections (`courses-panel.tsx`):
  - **Qur'an halaqa**: every teacher, each listing their students with ✕ to remove, and a checkbox list to add several students at once;
  - **Courses**: subject · book, a teacher selector for the administrator (PRIMARY, `assignTeacherAction`), the course's students, "Upload book" and "Open course".
- New service `courseEnrollees` (replaces `courseStudentIds`) and new action `enrollStudentsAction` (several students in one submit; each goes through `enrollStudent`, so every check still applies). It was added to the auth-safety list.
- DEV data fix at owner request: the owner's student account had been enrolled by mistake in teacher "AMAN WEMA"'s halaqa. That enrollment (87cd81ca-…) was ended through `endEnrollment` (audited).
- Verification: typecheck, lint, **1,098/1,098 tests in 64 files**, build. Not committed, pushed or deployed.
