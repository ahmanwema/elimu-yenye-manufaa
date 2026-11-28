import { describe, expect, it } from "vitest";
import { poolMax } from "@/server/db";

// 2026-11-28: a page with parallel queries exhausted the Supabase pooler's client limit. Each
// server instance keeps a small pool; DB_POOL_MAX may change it within sane bounds only.
describe("database pool size per server instance", () => {
  it("defaults to 3", () => {
    expect(poolMax(undefined)).toBe(3);
    expect(poolMax("")).toBe(3);
  });
  it("accepts 1–20 and ignores anything else", () => {
    expect(poolMax("1")).toBe(1);
    expect(poolMax("8")).toBe(8);
    expect(poolMax("0")).toBe(3);
    expect(poolMax("50")).toBe(3);
    expect(poolMax("2.5")).toBe(3);
    expect(poolMax("lots")).toBe(3);
  });
});
