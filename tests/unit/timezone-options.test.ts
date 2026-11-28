import { describe, expect, it } from "vitest";
import { COMMON_TIME_ZONES, isValidTimeZone, timeZoneOptions, utcOffsetLabel } from "@/lib/timezone";

const AT = new Date("2026-11-28T12:00:00Z");

describe("Markaz time-zone picker", () => {
  it("lists the East African zones first, each with its offset", () => {
    const { common } = timeZoneOptions(AT);
    expect(common[0]).toEqual({ value: "Africa/Dar_es_Salaam", label: "Africa/Dar es Salaam (UTC+3)" });
    expect(common.map((o) => o.value)).toContain("Africa/Nairobi");
    expect(COMMON_TIME_ZONES.every(isValidTimeZone)).toBe(true);
  });

  it("then every other zone once, never repeating a common one; every value is a valid zone", () => {
    const { common, all } = timeZoneOptions(AT);
    expect(all.length).toBeGreaterThan(300);
    const values = [...common, ...all].map((o) => o.value);
    expect(new Set(values).size).toBe(values.length);
    expect(values.every(isValidTimeZone)).toBe(true);
  });

  it("formats offsets", () => {
    expect(utcOffsetLabel("UTC", AT)).toBe("UTC");
    expect(utcOffsetLabel("Asia/Kolkata", AT)).toBe("UTC+5:30");
    expect(utcOffsetLabel("America/New_York", AT)).toBe("UTC−5");
  });
});
