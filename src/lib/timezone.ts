// Markaz time-zone helpers (A112, A131). Timestamps are ALWAYS stored as UTC instants; a Markaz's
// IANA zone is used only to interpret schedule wall-clock times and to display. No zone is ever
// assumed: a Markaz without an explicitly chosen zone cannot schedule (fails closed). Pure — Intl.

export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

/** Wall-clock parts of a UTC instant in a zone. */
export function zonedParts(instant: Date, timeZone: string): ZonedParts {
  const parts = formatterFor(timeZone).formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

/** Offset of the zone from UTC at a UTC instant, in ms (e.g. +3 h for Africa/Nairobi). */
function offsetMs(utcMs: number, timeZone: string): number {
  const p = zonedParts(new Date(utcMs), timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses a local calendar date "YYYY-MM-DD" (no zone). */
export function parseLocalDate(value: string): { year: number; month: number; day: number } | null {
  const m = DATE.exec(value);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return { year, month, day };
}

/**
 * The UTC instant of a Markaz-local wall-clock time: `localDate` + `minuteOfDay` in `timeZone`.
 * Across a DST change the second offset check picks the valid instant.
 */
export function zonedWallTimeToUtc(localDate: string, minuteOfDay: number, timeZone: string): Date {
  const d = parseLocalDate(localDate);
  if (!d) throw new RangeError("invalid local date");
  const guess = Date.UTC(d.year, d.month - 1, d.day, 0, minuteOfDay);
  const first = offsetMs(guess, timeZone);
  const candidate = guess - first;
  const second = offsetMs(candidate, timeZone);
  return new Date(second === first ? candidate : guess - second);
}

/** Weekday (0 = Sunday) of a local calendar date. */
export function localWeekday(localDate: string): number {
  const d = parseLocalDate(localDate);
  if (!d) throw new RangeError("invalid local date");
  return new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay();
}

/** Local calendar date "YYYY-MM-DD" of a UTC instant in a zone. */
export function localDateOf(instant: Date, timeZone: string): string {
  const p = zonedParts(instant, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Adds whole days to a local calendar date. */
export function addLocalDays(localDate: string, days: number): string {
  const d = parseLocalDate(localDate);
  if (!d) throw new RangeError("invalid local date");
  const next = new Date(Date.UTC(d.year, d.month - 1, d.day + days));
  return next.toISOString().slice(0, 10);
}

/** Zones the Markaz Admin most likely wants, shown first (East Africa and neighbours). */
export const COMMON_TIME_ZONES = [
  "Africa/Dar_es_Salaam",
  "Africa/Nairobi",
  "Africa/Kampala",
  "Africa/Kigali",
  "Africa/Bujumbura",
  "Africa/Mogadishu",
  "Indian/Comoro",
  "Africa/Addis_Ababa",
  "Africa/Lubumbashi",
  "Africa/Maputo",
  "Asia/Riyadh",
  "Asia/Dubai",
] as const;

/** "UTC+3", "UTC−5:30", "UTC" — the zone's offset at `at` (display only). */
export function utcOffsetLabel(timeZone: string, at: Date): string {
  const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "shortOffset" }).formatToParts(at).find((p) => p.type === "timeZoneName");
  const raw = part?.value ?? "GMT";
  return raw === "GMT" || raw === "GMT+0" ? "UTC" : raw.replace("GMT", "UTC").replace("-", "−");
}

export type TimeZoneOption = { value: string; label: string };

/**
 * Options for the Markaz time-zone picker: the common East African zones first, then every
 * zone the runtime knows. Each label shows the place and its current offset. A saved zone the
 * list does not contain is kept as the first option so it is never silently replaced.
 */
export function timeZoneOptions(at: Date, current?: string | null): { common: TimeZoneOption[]; all: TimeZoneOption[] } {
  const known = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [...COMMON_TIME_ZONES];
  const label = (z: string) => `${z.replaceAll("_", " ")} (${utcOffsetLabel(z, at)})`;
  const commonSet = new Set<string>(COMMON_TIME_ZONES);
  const common = COMMON_TIME_ZONES.filter(isValidTimeZone).map((z) => ({ value: z, label: label(z) }));
  const all = known.filter((z) => !commonSet.has(z)).map((z) => ({ value: z, label: label(z) }));
  if (current && isValidTimeZone(current) && !commonSet.has(current) && !known.includes(current)) all.unshift({ value: current, label: label(current) });
  return { common, all };
}
