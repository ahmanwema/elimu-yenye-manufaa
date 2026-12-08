import { timingSafeEqual } from "node:crypto";
import { getCronSecret, isQuranFoundationConfigured } from "@/env";
import { getDb } from "@/server/db";
import { createQuranFoundationClient } from "@/server/quran/qf-client";
import { runQuranSync } from "@/server/services/quran-sync";
import { createSupabaseObjectStorage } from "@/server/storage/supabase-storage";

// The scheduled Qur'an sync (stage Q1, 37th authorization): Quran Foundation's terms require a
// sync at least every 7 days; Vercel Cron calls this daily with "Authorization: Bearer
// <CRON_SECRET>". Without the secret every request is refused the same way.

export const maxDuration = 300;

function authorized(request: Request): boolean {
  const secret = getCronSecret();
  const given = request.headers.get("authorization") ?? "";
  if (!secret) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  if (!authorized(request) || !isQuranFoundationConfigured()) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  const summary = await runQuranSync(
    { db: getDb(), storage: createSupabaseObjectStorage(), client: createQuranFoundationClient(), deadline: Date.now() + 270_000 },
    null,
  );
  // Counts and status codes only: never tokens, URLs or content.
  return Response.json(
    {
      busy: summary.busy,
      done: summary.done,
      resources: summary.resources.map((r) => ({ resource: r.resource, status: r.status, code: r.code ?? null })),
      fonts: summary.fonts,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
