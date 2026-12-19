import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import type { AuditAction } from "@/generated/prisma/enums";
import { canExtendGrace, canManageEnrollment, canOverrideCapacity, canSubmitPayment, canVerifyPayment } from "@/server/authz/live-class";
import { AuthorizationError, isValidId, type Actor } from "@/server/authz/policy";
import { recordAudit, type Tx } from "./audit";
import { hasActiveMembership, loadClassContext, lockClass } from "./class-context";
import { DomainError, isUniqueViolation } from "./errors";
import { effectiveCapacity, effectiveEnrollmentState, graceDeadline, SEAT_HOLDING_STATES, type EnrollmentState } from "./live-rules";

// Enrollment, waitlist, grace and MANUAL payment/access verification (A106–A110, finalized by
// A133–A136 on 2026-10-19).
//
//   free class:  (enroll) ──seat free──▶ ACTIVE        ──class full──▶ WAITLISTED
//   paid class:  (enroll) ──▶ PENDING_PAYMENT ──verified payment──▶ ACTIVE (seat free) / WAITLISTED
//   ACTIVE ──access period ends──▶ GRACE (7 days, extendable) ──▶ SUSPENDED
//   GRACE ──verified renewal──▶ ACTIVE;  SUSPENDED ──verified renewal──▶ ACTIVE (seat free) / WAITLISTED
//   WAITLISTED ──admit, FIFO (a Markaz Admin may admit out of order, with a reason)──▶ ACTIVE
//   any open state ──end (staff)──▶ ENDED (row kept as history)
//
// Seats (A133): only ACTIVE and GRACE occupy an active seat. SUSPENDED / PENDING_PAYMENT keep
// their row and history but no seat, so regaining access needs a free seat — capacity is never
// exceeded silently (only by an audited Markaz Admin override).
//
// Payment: an assigned teacher or Markaz Admin SUBMITS evidence (a reference, never the evidence
// itself); a Markaz Admin or the holder of `payment.verify` VERIFIES (A136). Submission grants
// nothing. No amounts, currencies, prices, providers, invoices, refunds or revenue sharing exist.

export type EnrollmentOptions = { now?: Date };

async function audit(tx: Tx, actorId: string | null, tenantId: string, action: AuditAction, targetId: string, now: Date, metadata?: Record<string, string | number | boolean | null>) {
  await recordAudit(tx, { actorId, tenantId, action, targetType: "CLASS_ENROLLMENT", targetId, metadata, now });
}

/** Active seats currently held in a class (A133: ACTIVE and GRACE students only). */
async function seatsTaken(tx: Tx, classId: string, now: Date) {
  const rows = await tx.classEnrollment.findMany({
    where: { classId, status: { in: [...SEAT_HOLDING_STATES] } },
    select: { status: true, accessUntil: true, graceUntil: true },
  });
  return rows.filter((r) => SEAT_HOLDING_STATES.includes(effectiveEnrollmentState(r, now))).length;
}

function hasFreeSeat(cls: { enrollmentCapacity: number | null; tenant: { classEnrollmentCapacityMax: number | null } }, taken: number) {
  const capacity = effectiveCapacity(cls.enrollmentCapacity, cls.tenant.classEnrollmentCapacityMax);
  return capacity === null || taken < capacity;
}

/** A135: verified access currently covers this enrollment (an access period ending in the future). */
function hasVerifiedAccess(e: { accessUntil: Date | null }, now: Date) {
  return e.accessUntil !== null && e.accessUntil.getTime() > now.getTime();
}

const overrideReason = z.string().trim().min(1).max(500).optional();
const enrollSchema = z.object({ classId: z.uuid(), studentProfileId: z.uuid(), overrideReason });

/**
 * An assigned teacher or a Markaz Admin enrolls an ACTIVE student of the class's Markaz (A106).
 * Payment-required class (A135): the enrollment starts PENDING_PAYMENT — no access and no seat
 * until a payment is VERIFIED. Free class: a free seat → ACTIVE; full → WAITLISTED (A110),
 * unless a Markaz Admin gives a controlled override with a reason (recorded and audited).
 */
export async function enrollStudent(db: PrismaClient, actor: Actor, input: unknown, options: EnrollmentOptions = {}) {
  const parsed = enrollSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const { classId, studentProfileId, overrideReason: reason } = parsed.data;
  const cls = await loadClassContext(db, classId);
  if (!canManageEnrollment(actor, cls)) throw new AuthorizationError();
  if (reason && !canOverrideCapacity(actor, cls)) throw new AuthorizationError();
  if (cls.status !== "ACTIVE") throw new DomainError("invalid_state");
  // A capacity override only makes sense where a seat is being taken now.
  // An ACTIVE student membership in THIS Markaz (also a DB trigger). Anything else looks forbidden.
  if (!(await hasActiveMembership(db, cls.tenantId, studentProfileId, "STUDENT"))) throw new AuthorizationError();
  const now = options.now ?? new Date();

  return db.$transaction(async (tx) => {
    await lockClass(tx, cls.id);
    const financeExempt = cls.paymentRequired && await hasActiveMembership(tx, cls.tenantId, studentProfileId, "FINANCE_OFFICER");
    const paymentRequired = cls.paymentRequired && !financeExempt;
    const free = paymentRequired ? false : hasFreeSeat(cls, await seatsTaken(tx, cls.id, now));
    if (reason && paymentRequired) throw new DomainError("payment_required");
    const overridden = !paymentRequired && !free && Boolean(reason);
    const status: EnrollmentState = paymentRequired ? "PENDING_PAYMENT" : free || overridden ? "ACTIVE" : "WAITLISTED";
    let id: string;
    try {
      const row = await tx.classEnrollment.create({
        data: {
          tenantId: cls.tenantId,
          classId: cls.id,
          studentProfileId,
          financeExempt,
          status,
          enrolledById: actor.profileId,
          enrolledAt: now,
          statusChangedAt: now,
          waitlistedAt: status === "WAITLISTED" ? now : null,
          ...(overridden ? { capacityOverrideById: actor.profileId, capacityOverrideAt: now, capacityOverrideReason: reason } : {}),
        },
        select: { id: true },
      });
      id = row.id;
    } catch (error) {
      if (isUniqueViolation(error)) throw new DomainError("conflict"); // already has an open enrollment
      throw error;
    }
    const action: AuditAction = status === "WAITLISTED" ? "ENROLLMENT_WAITLISTED" : status === "PENDING_PAYMENT" ? "ENROLLMENT_PENDING_PAYMENT" : "ENROLLMENT_CREATED";
    await audit(tx, actor.profileId, cls.tenantId, action, id, now, { classId: cls.id });
    if (overridden) {
      await recordAudit(tx, { actorId: actor.profileId, tenantId: cls.tenantId, action: "CLASS_CAPACITY_OVERRIDE", targetType: "CLASS", targetId: cls.id, metadata: { enrollmentId: id }, now });
    }
    return { enrollmentId: id, status };
  });
}

async function loadEnrollment(db: Tx | PrismaClient, enrollmentId: unknown) {
  if (!isValidId(enrollmentId)) throw new AuthorizationError();
  const e = await db.classEnrollment.findUnique({
    where: { id: enrollmentId },
    select: { id: true, classId: true, tenantId: true, studentProfileId: true, status: true, accessUntil: true, graceUntil: true },
  });
  if (!e) throw new AuthorizationError();
  return e;
}

const admitSchema = z.object({
  enrollmentId: z.uuid(),
  /** Admit although no seat is free (Markaz Admin, A110). */
  overrideReason,
  /** Admit ahead of the FIFO order (Markaz Admin, A134). */
  queueOverrideReason: overrideReason,
});

/**
 * Admit a WAITLISTED student. Default order is FIFO (earliest waitlisted first, A134). Admitting
 * anyone else needs a Markaz Admin's explicit order override with a reason (recorded, audited) —
 * the queue is never reordered silently. Needs a free seat, or a Markaz Admin capacity override.
 * A payment-required class also needs verified access (A135).
 */
export async function admitFromWaitlist(db: PrismaClient, actor: Actor, input: unknown, options: EnrollmentOptions = {}) {
  const parsed = admitSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const e = await loadEnrollment(db, parsed.data.enrollmentId);
  const cls = await loadClassContext(db, e.classId);
  const { overrideReason: reason, queueOverrideReason: queueReason } = parsed.data;
  if (!canManageEnrollment(actor, cls)) throw new AuthorizationError();
  if ((reason || queueReason) && !canOverrideCapacity(actor, cls)) throw new AuthorizationError();
  if (cls.status !== "ACTIVE") throw new DomainError("invalid_state");
  if (!(await hasActiveMembership(db, cls.tenantId, e.studentProfileId, "STUDENT"))) throw new DomainError("access_inactive");
  const now = options.now ?? new Date();
  if (cls.paymentRequired && !hasVerifiedAccess(e, now) && !(await hasActiveMembership(db, cls.tenantId, e.studentProfileId, "FINANCE_OFFICER"))) throw new DomainError("payment_required");
  await db.$transaction(async (tx) => {
    await lockClass(tx, cls.id);
    const head = await tx.classEnrollment.findFirst({
      where: { classId: cls.id, status: "WAITLISTED" },
      orderBy: [{ waitlistedAt: "asc" }, { enrolledAt: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    const outOfOrder = head !== null && head.id !== e.id;
    if (outOfOrder && !queueReason) throw new DomainError("out_of_order");
    const free = hasFreeSeat(cls, await seatsTaken(tx, cls.id, now));
    if (!free && !reason) throw new DomainError("limit_exceeded");
    const { count } = await tx.classEnrollment.updateMany({
      where: { id: e.id, status: "WAITLISTED" },
      data: {
        status: "ACTIVE",
        statusChangedAt: now,
        ...(!free && reason ? { capacityOverrideById: actor.profileId, capacityOverrideAt: now, capacityOverrideReason: reason } : {}),
        ...(outOfOrder ? { queueOverrideById: actor.profileId, queueOverrideAt: now, queueOverrideReason: queueReason } : {}),
      },
    });
    if (count !== 1) throw new DomainError("invalid_state");
    await audit(tx, actor.profileId, cls.tenantId, "ENROLLMENT_ADMITTED_FROM_WAITLIST", e.id, now);
    if (outOfOrder) await audit(tx, actor.profileId, cls.tenantId, "ENROLLMENT_WAITLIST_ORDER_OVERRIDE", e.id, now, { skippedEnrollmentId: head.id });
    if (!free && reason) {
      await recordAudit(tx, { actorId: actor.profileId, tenantId: cls.tenantId, action: "CLASS_CAPACITY_OVERRIDE", targetType: "CLASS", targetId: cls.id, metadata: { enrollmentId: e.id }, now });
    }
  });
}


/** End an enrollment (any open state). The row is kept as history (A106). */
export async function endEnrollment(db: PrismaClient, actor: Actor, input: unknown, options: EnrollmentOptions = {}) {
  const parsed = z.object({ enrollmentId: z.uuid() }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const e = await loadEnrollment(db, parsed.data.enrollmentId);
  const cls = await loadClassContext(db, e.classId);
  if (!canManageEnrollment(actor, cls)) throw new AuthorizationError();
  const now = options.now ?? new Date();
  await db.$transaction(async (tx) => {
    const { count } = await tx.classEnrollment.updateMany({
      where: { id: e.id, status: { not: "ENDED" } },
      data: { status: "ENDED", endedAt: now, endedById: actor.profileId, statusChangedAt: now },
    });
    if (count !== 1) throw new DomainError("invalid_state");
    await audit(tx, actor.profileId, cls.tenantId, "ENROLLMENT_ENDED", e.id, now, { from: e.status });
  });
}

// --- Grace (A108) ------------------------------------------------------------------------------

const graceSchema = z.object({
  enrollmentId: z.uuid(),
  /** Manually chosen date (YYYY-MM-DD → end of that UTC day) or instant. No maximum (A108). */
  graceUntil: z.union([z.iso.datetime({ offset: true }), z.iso.date()]),
  reason: z.string().trim().min(1).max(500),
});

/**
 * An assigned teacher of the class or a Markaz Admin extends grace for a student whose access
 * period has ended (effective GRACE or SUSPENDED). Records student/enrollment, new date, reason,
 * grantor and time; audited. A SUSPENDED student returns to GRACE until the new date.
 */
export async function extendGrace(db: PrismaClient, actor: Actor, input: unknown, options: EnrollmentOptions = {}) {
  const parsed = graceSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const e = await loadEnrollment(db, parsed.data.enrollmentId);
  const cls = await loadClassContext(db, e.classId);
  if (!canExtendGrace(actor, cls)) throw new AuthorizationError();
  const now = options.now ?? new Date();
  const until = parsed.data.graceUntil.length === 10 ? new Date(`${parsed.data.graceUntil}T23:59:59Z`) : new Date(parsed.data.graceUntil);
  if (until.getTime() <= now.getTime()) throw new DomainError("invalid_input");
  const state = effectiveEnrollmentState(e, now);
  if (state !== "GRACE" && state !== "SUSPENDED") throw new DomainError("invalid_state");
  const previous = e.accessUntil ? graceDeadline(e.accessUntil, e.graceUntil) : e.graceUntil;
  await db.$transaction(async (tx) => {
    // A133: a SUSPENDED student holds no seat; returning to GRACE (which has access) needs one.
    if (state === "SUSPENDED") {
      await lockClass(tx, cls.id);
      if (!hasFreeSeat(cls, await seatsTaken(tx, cls.id, now))) throw new DomainError("limit_exceeded");
    }
    const { count } = await tx.classEnrollment.updateMany({
      where: { id: e.id, status: e.status },
      data: { status: "GRACE", graceUntil: until, statusChangedAt: now },
    });
    if (count !== 1) throw new DomainError("conflict");
    await tx.graceExtension.create({
      data: { tenantId: cls.tenantId, enrollmentId: e.id, previousGraceUntil: previous, graceUntil: until, reason: parsed.data.reason, grantedById: actor.profileId, grantedAt: now },
    });
    await audit(tx, actor.profileId, cls.tenantId, "GRACE_EXTENDED", e.id, now, { from: state, graceUntil: until.toISOString() });
  });
}

/**
 * Deterministic lifecycle step (A108) — a SAFE, re-runnable entry point for a future scheduled
 * job. NOT scheduled anywhere (no production scheduler is authorized). Access decisions never
 * depend on it having run: they use effectiveEnrollmentState().
 */
export async function advanceEnrollmentStates(db: PrismaClient, now: Date = new Date()) {
  const rows = await db.classEnrollment.findMany({
    where: { status: { in: ["ACTIVE", "GRACE"] }, accessUntil: { not: null, lt: now } },
    select: { id: true, tenantId: true, status: true, accessUntil: true, graceUntil: true },
  });
  let grace = 0;
  let suspended = 0;
  for (const e of rows) {
    const next = effectiveEnrollmentState(e, now);
    if (next === e.status) continue;
    await db.$transaction(async (tx) => {
      const graceUntil = e.graceUntil ?? graceDeadline(e.accessUntil as Date, null);
      const { count } = await tx.classEnrollment.updateMany({
        where: { id: e.id, status: e.status },
        data: { status: next, graceUntil, statusChangedAt: now },
      });
      if (count !== 1) return;
      await audit(tx, null, e.tenantId, next === "GRACE" ? "ENROLLMENT_GRACE_STARTED" : "ENROLLMENT_SUSPENDED", e.id, now, { from: e.status });
      if (next === "GRACE") grace++;
      else suspended++;
    });
  }
  return { grace, suspended };
}

// --- Manual payment/access verification (A107, A135–A136) -------------------------------------------------

const submitSchema = z.object({
  tenantId: z.uuid(),
  studentProfileId: z.uuid(),
  enrollmentIds: z.array(z.uuid()).min(1).max(50),
  coverageNote: z.string().trim().min(1).max(500),
  evidenceReference: z.string().trim().min(1).max(200),
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
});

/**
 * Submit payment evidence for an access period. Covers one or more of the student's enrollments
 * (a class, a subject's classes, a package…). The submitter must be allowed for EVERY covered
 * class. Submission grants nothing — only verification does.
 */
export async function submitPaymentEvidence(db: PrismaClient, actor: Actor, input: unknown, options: EnrollmentOptions = {}) {
  const parsed = submitSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const d = parsed.data;
  const periodStart = new Date(`${d.periodStart}T00:00:00Z`);
  const periodEnd = new Date(`${d.periodEnd}T23:59:59Z`);
  if (periodEnd <= periodStart) throw new DomainError("invalid_input");
  if (await hasActiveMembership(db, d.tenantId, d.studentProfileId, "FINANCE_OFFICER")) throw new DomainError("invalid_state");
  const ids = [...new Set(d.enrollmentIds)];
  const enrollments = await db.classEnrollment.findMany({
    // Any open enrollment — incl. PENDING_PAYMENT (first payment of a paid class) and WAITLISTED.
    where: { id: { in: ids }, tenantId: d.tenantId, studentProfileId: d.studentProfileId, status: { not: "ENDED" } },
    select: { id: true, classId: true },
  });
  if (enrollments.length !== ids.length) throw new AuthorizationError();
  for (const classId of new Set(enrollments.map((e) => e.classId))) {
    if (!canSubmitPayment(actor, await loadClassContext(db, classId))) throw new AuthorizationError();
  }
  const now = options.now ?? new Date();
  return db.$transaction(async (tx) => {
    const row = await tx.accessPaymentSubmission.create({
      data: {
        tenantId: d.tenantId,
        studentProfileId: d.studentProfileId,
        coverageNote: d.coverageNote,
        evidenceReference: d.evidenceReference,
        periodStart,
        periodEnd,
        submittedById: actor.profileId,
        submittedAt: now,
      },
      select: { id: true },
    });
    await tx.accessPaymentSubmissionEnrollment.createMany({ data: ids.map((enrollmentId) => ({ submissionId: row.id, enrollmentId, tenantId: d.tenantId })) });
    // The reference text is NOT copied into the audit trail.
    await recordAudit(tx, { actorId: actor.profileId, tenantId: d.tenantId, action: "PAYMENT_ACCESS_SUBMITTED", targetType: "PAYMENT_SUBMISSION", targetId: row.id, metadata: { enrollments: ids.length }, now });
    return row.id;
  });
}

async function loadSubmission(db: PrismaClient, submissionId: unknown) {
  if (!isValidId(submissionId)) throw new AuthorizationError();
  const s = await db.accessPaymentSubmission.findUnique({
    where: { id: submissionId },
    select: { id: true, tenantId: true, studentProfileId: true, status: true, periodEnd: true, enrollments: { select: { enrollmentId: true } } },
  });
  if (!s) throw new AuthorizationError();
  return s;
}

/**
 * A Markaz Admin or a `payment.verify` holder verifies a submission (A136). Every covered open
 * enrollment gets access until the period end, then:
 *   ACTIVE / GRACE → ACTIVE (they already hold a seat);
 *   PENDING_PAYMENT / SUSPENDED → ACTIVE if a seat is free, otherwise WAITLISTED (A133, A135);
 *   WAITLISTED → stays WAITLISTED (admission follows the FIFO waitlist, A134).
 */
export async function verifyPayment(db: PrismaClient, actor: Actor, input: unknown, options: EnrollmentOptions = {}) {
  const parsed = z.object({ submissionId: z.uuid() }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const s = await loadSubmission(db, parsed.data.submissionId);
  if (actor.profileId === s.studentProfileId || !canVerifyPayment(actor, s.tenantId)) throw new AuthorizationError();
  if (await hasActiveMembership(db, s.tenantId, s.studentProfileId, "FINANCE_OFFICER")) throw new DomainError("invalid_state");
  const now = options.now ?? new Date();
  await db.$transaction(async (tx) => {
    const { count } = await tx.accessPaymentSubmission.updateMany({
      where: { id: s.id, status: "SUBMITTED" },
      data: { status: "VERIFIED", verifiedById: actor.profileId, verifiedAt: now },
    });
    if (count !== 1) throw new DomainError("invalid_state");
    const rows = await tx.classEnrollment.findMany({
      where: { id: { in: s.enrollments.map((e) => e.enrollmentId) }, status: { not: "ENDED" } },
      select: { id: true, classId: true, status: true, accessUntil: true, graceUntil: true, class: { select: { enrollmentCapacity: true, tenant: { select: { classEnrollmentCapacityMax: true } } } } },
    });
    for (const e of rows) {
      const before = effectiveEnrollmentState(e, now);
      const accessUntil = e.accessUntil && e.accessUntil > s.periodEnd ? e.accessUntil : s.periodEnd;
      if (before === "WAITLISTED") {
        await tx.classEnrollment.update({ where: { id: e.id }, data: { accessUntil, graceUntil: null } });
        continue;
      }
      let next: "ACTIVE" | "WAITLISTED" = "ACTIVE";
      if (before === "PENDING_PAYMENT" || before === "SUSPENDED") {
        await lockClass(tx, e.classId);
        if (!hasFreeSeat(e.class, await seatsTaken(tx, e.classId, now))) next = "WAITLISTED";
      }
      await tx.classEnrollment.update({
        where: { id: e.id },
        data: { status: next, accessUntil, graceUntil: null, statusChangedAt: now, ...(next === "WAITLISTED" ? { waitlistedAt: now } : {}) },
      });
      if (next === "WAITLISTED") await audit(tx, actor.profileId, s.tenantId, "ENROLLMENT_WAITLISTED", e.id, now, { from: before });
      else if (before !== "ACTIVE") await audit(tx, actor.profileId, s.tenantId, "ENROLLMENT_REACTIVATED", e.id, now, { from: before });
    }
    await recordAudit(tx, { actorId: actor.profileId, tenantId: s.tenantId, action: "PAYMENT_ACCESS_VERIFIED", targetType: "PAYMENT_SUBMISSION", targetId: s.id, metadata: { enrollments: rows.length }, now });
  });
}

/** A Markaz Admin or a `payment.verify` holder rejects a submission (optional reason). Access is untouched. */
export async function rejectPayment(db: PrismaClient, actor: Actor, input: unknown, options: EnrollmentOptions = {}) {
  const parsed = z.object({ submissionId: z.uuid(), reason: z.string().trim().max(500).optional() }).safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_input");
  const s = await loadSubmission(db, parsed.data.submissionId);
  if (actor.profileId === s.studentProfileId || !canVerifyPayment(actor, s.tenantId)) throw new AuthorizationError();
  const now = options.now ?? new Date();
  await db.$transaction(async (tx) => {
    const { count } = await tx.accessPaymentSubmission.updateMany({
      where: { id: s.id, status: "SUBMITTED" },
      data: { status: "REJECTED", rejectedById: actor.profileId, rejectedAt: now, rejectionReason: parsed.data.reason || null },
    });
    if (count !== 1) throw new DomainError("invalid_state");
    await recordAudit(tx, { actorId: actor.profileId, tenantId: s.tenantId, action: "PAYMENT_ACCESS_REJECTED", targetType: "PAYMENT_SUBMISSION", targetId: s.id, now });
  });
}

/** Payment submissions of a Markaz, for its verifiers (Markaz Admins and `payment.verify` holders). */
export async function listPaymentSubmissions(db: PrismaClient, actor: Actor, tenantId: unknown) {
  if (!canVerifyPayment(actor, tenantId)) throw new AuthorizationError();
  return db.accessPaymentSubmission.findMany({
    where: { tenantId: tenantId as string, studentProfileId: { not: actor.profileId } },
    select: {
      id: true,
      status: true,
      coverageNote: true,
      evidenceReference: true,
      periodStart: true,
      periodEnd: true,
      submittedAt: true,
      student: { select: { profile: { select: { displayName: true } } } },
      enrollments: { select: { enrollment: { select: { class: { select: { name: true } } } } } },
    },
    orderBy: [{ status: "asc" }, { submittedAt: "desc" }],
    take: 200,
  });
}

/** A student's grace extensions (staff of the class only). */
export async function listGraceExtensions(db: PrismaClient, actor: Actor, enrollmentId: unknown) {
  const e = await loadEnrollment(db, enrollmentId);
  const cls = await loadClassContext(db, e.classId);
  if (!canExtendGrace(actor, cls)) throw new AuthorizationError();
  return db.graceExtension.findMany({ where: { enrollmentId: e.id }, orderBy: { grantedAt: "desc" } });
}

/**
 * A140 least privilege: what the finance desk needs to record and verify payments — the student's
 * name, the class, its payment requirement, the enrollment's access state and access period.
 * Nothing academic (no corrections, recordings, attendance, chat or notes). Markaz Admins and
 * Finance Officers of that Markaz only.
 */
export async function listFinanceEnrollments(db: PrismaClient, actor: Actor, tenantId: unknown, options: EnrollmentOptions = {}) {
  if (!canVerifyPayment(actor, tenantId)) throw new AuthorizationError();
  const now = options.now ?? new Date();
  const rows = await db.classEnrollment.findMany({
    where: { tenantId: tenantId as string, financeExempt: false, status: { not: "ENDED" } },
    select: {
      id: true,
      studentProfileId: true,
      status: true,
      accessUntil: true,
      graceUntil: true,
      student: { select: { profile: { select: { displayName: true } } } },
      class: { select: { name: true, paymentRequired: true } },
    },
    orderBy: [{ class: { name: "asc" } }, { enrolledAt: "asc" }],
    take: 500,
  });
  return rows.map((e) => ({ ...e, effectiveStatus: effectiveEnrollmentState(e, now) }));
}

// --- Open classes (A159) -------------------------------------------------------------------------
// An OPEN class enrolls every ACTIVE student of its Markaz automatically, through the same seat
// and payment rules as a manual enrollment (free seat → ACTIVE, full → WAITLISTED, paid →
// PENDING_PAYMENT). Never called from a client: the triggers are opening a class (Markaz Admin,
// already authorized) and a student membership becoming ACTIVE (invitation / join link).

type OpenClass = { id: string; tenantId: string; paymentRequired: boolean; enrollmentCapacity: number | null; tenant: { classEnrollmentCapacityMax: number | null } };

const openClassSelect = {
  id: true,
  tenantId: true,
  paymentRequired: true,
  enrollmentCapacity: true,
  tenant: { select: { classEnrollmentCapacityMax: true } },
} as const;

/** Enrolls one student into one open class unless an open (non-ENDED) enrollment exists. */
async function enrollIntoOpenClass(tx: Tx, cls: OpenClass, studentProfileId: string, enrolledById: string, now: Date) {
  await lockClass(tx, cls.id);
  const existing = await tx.classEnrollment.findFirst({ where: { classId: cls.id, studentProfileId, status: { not: "ENDED" } }, select: { id: true } });
  if (existing) return null;
  const financeExempt = cls.paymentRequired && await hasActiveMembership(tx, cls.tenantId, studentProfileId, "FINANCE_OFFICER");
  const paymentRequired = cls.paymentRequired && !financeExempt;
  const free = paymentRequired ? false : hasFreeSeat(cls, await seatsTaken(tx, cls.id, now));
  const status: EnrollmentState = paymentRequired ? "PENDING_PAYMENT" : free ? "ACTIVE" : "WAITLISTED";
  const row = await tx.classEnrollment.create({
    data: {
      tenantId: cls.tenantId,
      classId: cls.id,
      studentProfileId,
      financeExempt,
      status,
      enrolledById,
      enrolledAt: now,
      statusChangedAt: now,
      waitlistedAt: status === "WAITLISTED" ? now : null,
    },
    select: { id: true },
  });
  const action: AuditAction = status === "WAITLISTED" ? "ENROLLMENT_WAITLISTED" : status === "PENDING_PAYMENT" ? "ENROLLMENT_PENDING_PAYMENT" : "ENROLLMENT_CREATED";
  await audit(tx, enrolledById, cls.tenantId, action, row.id, now, { classId: cls.id, source: "OPEN_CLASS" });
  return status;
}

/** A student membership became ACTIVE: enroll them into every open, active class of the Markaz. */
export async function enrollIntoOpenClasses(tx: Tx, tenantId: string, studentProfileId: string, now: Date = new Date()) {
  const classes = await tx.class.findMany({ where: { tenantId, status: "ACTIVE", openToMarkaz: true }, select: openClassSelect, orderBy: { createdAt: "asc" } });
  for (const cls of classes) await enrollIntoOpenClass(tx, cls, studentProfileId, studentProfileId, now);
}

/**
 * A class was created open or has just been opened: enroll every ACTIVE student of its Markaz
 * (earliest members first, so a capacity waitlist is fair). `actorId` is the Markaz Admin.
 */
export async function enrollMarkazStudentsIntoClass(db: PrismaClient, classId: string, actorId: string, now: Date = new Date()) {
  await db.$transaction(async (tx) => {
    const cls = await tx.class.findUniqueOrThrow({ where: { id: classId }, select: { ...openClassSelect, status: true, openToMarkaz: true } });
    if (cls.status !== "ACTIVE" || !cls.openToMarkaz) return;
    const students = await tx.membership.findMany({ where: { tenantId: cls.tenantId, role: "STUDENT", status: "ACTIVE" }, select: { profileId: true }, orderBy: { createdAt: "asc" } });
    for (const s of students) await enrollIntoOpenClass(tx, cls, s.profileId, actorId, now);
  });
}

/** Preserve paid dates for reinstatement when the officer leaves the role. */
export async function exemptFinanceOfficer(tx: Tx, tenantId: string, studentProfileId: string, now = new Date()) {
  const rows = await tx.classEnrollment.findMany({
    where: { tenantId, studentProfileId, financeExempt: false, class: { paymentRequired: true }, status: { not: "ENDED" } },
    include: { class: { select: { enrollmentCapacity: true, tenant: { select: { classEnrollmentCapacityMax: true } } } } },
    orderBy: { classId: "asc" },
  });
  for (const e of rows) {
    await lockClass(tx, e.classId);
    const seated = SEAT_HOLDING_STATES.includes(effectiveEnrollmentState(e, now));
    const wait = e.status === "WAITLISTED" || (!seated && !hasFreeSeat(e.class, await seatsTaken(tx, e.classId, now)));
    await tx.classEnrollment.updateMany({
      where: { id: e.id, status: e.status, financeExempt: false },
      data: {
        financeExempt: true, priorAccessUntil: e.accessUntil, priorGraceUntil: e.graceUntil,
        accessUntil: null, graceUntil: null, statusChangedAt: now,
        status: wait ? "WAITLISTED" : "ACTIVE", waitlistedAt: wait ? e.waitlistedAt ?? now : null,
      },
    });
  }
}
