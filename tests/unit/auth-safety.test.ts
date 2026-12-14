import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { safeRedirectPath } from "@/lib/safe-redirect";
import { classifyOtpError, otpCodeSchema } from "@/server/otp";

describe("post-sign-in redirect safety", () => {
  it.each([
    ["/sw/account", "/sw/account"],
    ["/ar/markaz/abc?tab=links#x", "/ar/markaz/abc?tab=links#x"],
  ])("keeps a same-origin path %s", (input, expected) => {
    expect(safeRedirectPath(input, "/fallback")).toBe(expected);
  });

  it.each([
    "https://evil.example/phish",
    "//evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "javascript:alert(1)",
    "/\t/evil.example",
    "/%0a/evil.example".replace("%0a", "\n"),
    " /sw/account",
    "sw/account",
    "",
    "x".repeat(3000),
  ])("rejects %j", (input) => {
    expect(safeRedirectPath(input, "/fallback")).toBe("/fallback");
  });

  it.each([undefined, null, 42, ["/sw"], { href: "/sw" }])("rejects non-string %j", (input) => {
    expect(safeRedirectPath(input, "/fallback")).toBe("/fallback");
  });
});

describe("OTP handling", () => {
  it("only rate limiting is surfaced; unknown-account errors look like success (no email enumeration)", () => {
    expect(classifyOtpError({ status: 429, code: "over_email_send_rate_limit" })).toBe("rate_limited");
    expect(classifyOtpError({ status: 422, code: "otp_disabled" })).toBe("ok");
    expect(classifyOtpError({ status: 400, code: "signup_disabled" })).toBe("ok");
    expect(classifyOtpError(null)).toBe("ok");
  });

  it("accepts only numeric codes of plausible length", () => {
    expect(otpCodeSchema.safeParse("123456").success).toBe(true);
    expect(otpCodeSchema.safeParse("12345").success).toBe(false);
    expect(otpCodeSchema.safeParse("abcdef").success).toBe(false);
  });
});

describe("server action surface", () => {
  // Every export of a "use server" file is a public endpoint. Only intended actions may be
  // exported â€” in particular nothing that can create an account for an arbitrary email.
  const dir = join(process.cwd(), "src", "server", "actions");
  const allowed: Record<string, string[]> = {
    "auth.ts": ["requestSignInCode", "verifySignInCode", "signOut", "signInWithPassword"],
    "invitations.ts": ["sendInviteCode", "verifyInviteCode", "acceptInvite", "createInvite", "revokeInvite"],
    "workspace.ts": [
      "requestLinkAction",
      "createLinkAction",
      "verifyLinkAction",
      "activateLinkAction",
      "revokeLinkAction",
      "withdrawMyLinkAction",
      "requestAppointmentAction",
      "reviewAppointmentAction",
      "grantPermissionAction",
      "revokePermissionAction",
      "updateMyNameAction",
    ],
    // Recording & correction media (2026-10-14). The worker-only functions (finalize extracted
    // clip, recording media register/finalize, purge, abandoned-upload cleanup, anchor
    // removal) must NEVER appear here.
    "media.ts": [
      "enterDateOfBirthAction",
      "verifyDateOfBirthAction",
      "giveOwnConsentAction",
      "giveGuardianConsentAction",
      "recordOfflineConsentAction",
      "withdrawConsentAction",
      "createCorrectionAction",
      "registerClipUploadAction",
      "finalizeClipUploadAction",
      "clipPlaybackAction",
      "requestMediaDeletionAction",
      "approveMediaDeletionAction",
      "declineMediaDeletionAction",
      "cancelMediaDeletionAction",
      "selectCurrentClipAction",
      "createRecordingAction",
      "submitRecordingAction",
      "approveRecordingAction",
      "revokeRecordingApprovalAction",
      "rejectRecordingAction",
      "updateRecordingTitleAction",
      "requestOptionCAction",
      "enableOptionCAction",
      "cancelOptionCAction",
      "declineOptionCAction",
      "disableOptionCAction",
      "recordingPlaybackAction",
    ],
    // Live Class foundation (2026-10-19). The job entry points closeStaleSessions and
    // advanceEnrollmentStates, and the internal attendance/recording helpers, must NEVER appear.
    "live-class.ts": [
      "setTimezoneAction",
      "setCapacityLimitsAction",
      "createClassAction",
      "updateClassAction",
      "archiveClassAction",
      "assignTeacherAction",
      "removeCoTeacherAction",
      "addScheduleAction",
      "endScheduleAction",
      "enrollStudentAction",
      "enrollStudentsAction",
      "admitFromWaitlistAction",
      "endEnrollmentAction",
      "extendGraceAction",
      "submitPaymentAction",
      "verifyPaymentAction",
      "rejectPaymentAction",
      "createSessionAction",
      "generateSessionsAction",
      "startAdHocSessionAction",
      "startSessionAction",
      "endSessionAction",
      "cancelSessionAction",
      "assignSubstituteAction",
      "joinSessionAction",
      "audioTokenAction",
      "halaqaAttendAction",
      "halaqaReleaseAction",
      "halaqaSetPageAction",
      "halaqaTurnPageAction",
      "quranMarkAddAction",
      "quranMarkRemoveAction",
      "quranMarksAction",
      "whiteboardStoreAction",
      "whiteboardStrokesAction",
      "recordingChunkBeginAction",
      "recordingChunkFinishAction",
      "leaveSessionAction",
      "raiseHandAction",
      "lowerHandAction",
      "grantMicAction",
      "revokeMicAction",
      "grantWhiteboardAction",
      "revokeWhiteboardAction",
      "removeParticipantAction",
      "postChatAction",
      "adjustAttendanceAction",
      "startSessionRecordingAction",
      "stopSessionRecordingAction",
      "correctRecordingParticipantsAction",
    ],
    // Self-service onboarding (2026-11-22). createTenantAction DOES cause an account to be
    // created, so it must stay Super-Admin-only and must authorize before it reaches Supabase.
    "tenants.ts": ["createTenantAction"],
    // Join links (2026-11-22). startJoinAction and finishJoinAction are reachable with NO
    // account at all, so each validates the token server-side before creating anything.
    "join-links.ts": ["createJoinLinkAction", "revokeJoinLinkAction", "registerWithJoinLinkAction", "joinAsSignedInAction"],
    // Lesson preparation (A163): every service authorizes the actor itself.
    "lesson-materials.ts": [
      "createLessonMaterialAction",
      "reserveMaterialPagesAction",
      "finishMaterialPagesAction",
      "archiveLessonMaterialAction",
      "sessionMaterialsAction",
      "boardMaterialPagesAction",
    ],
    // Qur'an darsa stage Q1 (A165–A169). The sync's job entry point (runQuranSync with no actor)
    // is reachable only through the secret-protected cron route, NEVER as an action.
    "quran.ts": [
      "quranPageAction",
      "quranSurahsAction",
      "studyChapterAction",
      "recordStudyPositionAction",
      "syncQuranNowAction",
      "signOffJuzAction",
      "revokeJuzSignoffAction",
      "createReciterAction",
      "setReciterActiveAction",
      "pieceEditorAction",
      "addPieceAction",
      "fillPiecesPerAyahAction",
      "removePieceAction",
      "copyPiecesAction",
      "updatePieceTextAction",
      "reservePieceUploadAction",
      "finishPieceUploadAction",
    ],
  };

  it.each(readdirSync(dir).filter((f) => readFileSync(join(dir, f), "utf8").startsWith('"use server"')))(
    "%s exports only its intended actions",
    (file) => {
      const source = readFileSync(join(dir, file), "utf8");
      const exported = [...source.matchAll(/^export (?:async function|function|const|let|class) (\w+)/gm)].map((m) => m[1]);
      expect(exported.sort()).toEqual([...(allowed[file] ?? [])].sort());
      expect(source).not.toMatch(/shouldCreateUser:\s*true/);
    },
  );

  it("RTC boundary (A154): LiveKit only, only behind src/server/rtc; no Agora, no pilot code, no public Realtime channel", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(deps.filter((d) => /agora/i.test(d))).toEqual([]);
    expect(deps.filter((d) => /livekit/i.test(d)).sort()).toEqual(["livekit-client", "livekit-server-sdk"]);
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "generated" ? [] : walk(join(dir, e.name))) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : []));
    const serverSdkImporters: string[] = [];
    for (const file of walk(join(process.cwd(), "src"))) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/from ["'][^"']*agora[^"']*["']/i);
      expect(source, file).not.toMatch(/from ["'][^"']*pilot\//);
      // Supabase Realtime only in the board and the Qur'an halaqa (A171), and only on a PRIVATE
      // channel (Realtime Authorization: app.live_whiteboard_access, app.live_quran_access), never
      // the pilot's public broadcast channel.
      if (/\.channel\(/.test(source)) {
        expect(["src/components/live-board.tsx", "src/components/quran-halaqa.tsx"], file).toContain(relative(process.cwd(), file).replaceAll("\\", "/"));
        expect(source).toMatch(/private: true/);
      }
      if (/from ["']livekit-server-sdk["']/.test(source)) serverSdkImporters.push(relative(process.cwd(), file).replaceAll("\\", "/"));
      // The browser SDK may only appear in client components ("use client").
      if (/from ["']livekit-client["']/.test(source)) expect(source, file).toMatch(/^["']use client["']/);
    }
    // The secret-holding SDK lives in exactly one server-only adapter.
    expect(serverSdkImporters).toEqual(["src/server/rtc/livekit.ts"]);
    expect(readFileSync(join(process.cwd(), "src", "server", "rtc", "livekit.ts"), "utf8")).toMatch(/^import "server-only";/);
  });

  it("OTP never creates accounts; only the invitation flow creates one, via the admin API", () => {
    const otp = readFileSync(join(process.cwd(), "src", "server", "otp.ts"), "utf8");
    expect(otp).toMatch(/shouldCreateUser: false/);
    expect(otp).not.toMatch(/shouldCreateUser:\s*(true|createUser)/);
    const sources = readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8"));
    const creators = sources.filter((s) => s.includes("ensureAuthUserForInvitation("));
    expect(creators).toHaveLength(1);
    const invite = readFileSync(join(dir, "invitations.ts"), "utf8");
    // The account is created only after the token was validated by invitedEmailForToken().
    expect(invite.indexOf("invitedEmailForToken(getDb(), token)")).toBeLessThan(invite.indexOf("ensureAuthUserForInvitation(email)"));
  });
});
