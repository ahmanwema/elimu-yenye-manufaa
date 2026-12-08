import { z } from "zod";

// Environment is validated lazily (on first use), so the app can build and the
// public pages can render before any Supabase project is connected.

const publicSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
});

const serverSchema = z.object({
  DATABASE_URL: z.url().refine((v) => v.startsWith("postgres"), "must be a postgres:// URL"),
});

// The canonical public origin used in sign-in emails. Taken from configuration — never
// from the request's Host header, which an attacker can influence.
const siteSchema = z.object({
  SITE_URL: z.url().refine((v) => /^https?:\/\//.test(v), "must be http(s)"),
});

const storageSchema = z.object({
  SUPABASE_SECRET_KEY: z.string().min(1),
});

export type PublicEnv = z.infer<typeof publicSchema>;
export type ServerEnv = z.infer<typeof serverSchema>;

export class EnvError extends Error {}

function parse<T>(schema: z.ZodType<T>, input: unknown, label: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const fields = result.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new EnvError(`${label} environment is missing or invalid: ${fields}. See .env.example.`);
  }
  return result.data;
}

// NEXT_PUBLIC_* must be referenced literally so Next.js can inline them in client bundles.
function readPublic() {
  return {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  };
}

export function getPublicEnv(): PublicEnv {
  return parse(publicSchema, readPublic(), "Supabase (public)");
}

export function getServerEnv(): ServerEnv {
  return parse(serverSchema, { DATABASE_URL: process.env.DATABASE_URL }, "Database (server)");
}

export function getSiteUrl(): string {
  return parse(siteSchema, { SITE_URL: process.env.SITE_URL }, "Site").SITE_URL.replace(/\/+$/, "");
}

export function getStorageEnv() {
  return parse(storageSchema, { SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY }, "Storage (server)");
}

export function isSupabaseConfigured(): boolean {
  return publicSchema.safeParse(readPublic()).success;
}

// LiveKit (live class audio, A154). Server-only: the API secret signs room tokens and admin calls
// and must never reach a client bundle. The URL is handed to the browser together with a token.
const liveKitSchema = z.object({
  LIVEKIT_URL: z.string().trim().regex(/^wss?:\/\/[^\s/]+\/?$/, "must be a ws(s):// URL"),
  LIVEKIT_API_KEY: z.string().trim().min(1),
  LIVEKIT_API_SECRET: z.string().trim().min(32, "is too short"),
});

export type LiveKitEnv = z.infer<typeof liveKitSchema>;

export function getLiveKitEnv(): LiveKitEnv {
  const env = parse(
    liveKitSchema,
    { LIVEKIT_URL: process.env.LIVEKIT_URL, LIVEKIT_API_KEY: process.env.LIVEKIT_API_KEY, LIVEKIT_API_SECRET: process.env.LIVEKIT_API_SECRET },
    "LiveKit (server)",
  );
  return { ...env, LIVEKIT_URL: env.LIVEKIT_URL.replace(/\/+$/, "") };
}

export function isLiveKitConfigured(): boolean {
  try {
    getLiveKitEnv();
    return true;
  } catch {
    return false;
  }
}

// Quran Foundation Content API (Qur'an darsa stage Q1, A168). Server-only: the client secret
// signs nothing a browser sees; every call goes from our server (their Developer Terms forbid a
// secret in a browser). QURAN_FOUNDATION_ENV picks their pre-live or production service.
const quranFoundationSchema = z.object({
  QURAN_FOUNDATION_CLIENT_ID: z.string().trim().min(1),
  QURAN_FOUNDATION_CLIENT_SECRET: z.string().trim().min(16, "is too short"),
  QURAN_FOUNDATION_ENV: z.enum(["production", "prelive"]).default("production"),
});

export type QuranFoundationEnv = z.infer<typeof quranFoundationSchema>;

export function getQuranFoundationEnv(): QuranFoundationEnv {
  const prelive = process.env.QURAN_FOUNDATION_ENV === "prelive";
  return parse(
    quranFoundationSchema,
    {
      QURAN_FOUNDATION_CLIENT_ID: prelive ? process.env.QURAN_FOUNDATION_PRELIVE_CLIENT_ID : process.env.QURAN_FOUNDATION_CLIENT_ID,
      QURAN_FOUNDATION_CLIENT_SECRET: prelive ? process.env.QURAN_FOUNDATION_PRELIVE_CLIENT_SECRET : process.env.QURAN_FOUNDATION_CLIENT_SECRET,
      QURAN_FOUNDATION_ENV: process.env.QURAN_FOUNDATION_ENV || undefined,
    },
    "Quran Foundation (server)",
  );
}

export function isQuranFoundationConfigured(): boolean {
  try {
    getQuranFoundationEnv();
    return true;
  } catch {
    return false;
  }
}

/**
 * Shared secret of scheduled jobs (Vercel Cron sends it as "Authorization: Bearer <secret>").
 * Unset or short means every job request is refused.
 */
export function getCronSecret(): string | null {
  const v = process.env.CRON_SECRET?.trim();
  return v && v.length >= 32 ? v : null;
}
