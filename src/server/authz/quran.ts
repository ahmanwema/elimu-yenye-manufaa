import type { Actor } from "./policy";

// Qur'an darsa, stage Q1 (A165–A169). Pure rules, no I/O.
//
// The Qur'an content is platform-wide. Q1 opens it to anyone who studies, teaches or works in a
// Markaz (an ACTIVE membership) and to the Super Admin. Parents and people with no Markaz come
// later (guardians in Q3; open registration is its own stage, A169 C). Only the Super Admin
// changes the content: sync, juz sign-off, reciters and pieces.

export function canReadQuran(actor: Actor): boolean {
  return actor.isPlatformAdmin || actor.memberships.some((m) => m.status === "ACTIVE");
}

export function canManageQuran(actor: Actor): boolean {
  return actor.isPlatformAdmin;
}
