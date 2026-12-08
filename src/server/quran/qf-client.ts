import "server-only";
import { getQuranFoundationEnv } from "@/env";

// Quran Foundation Content API (stage Q1, A168). Server-only. Every call our users cause goes
// from this server, so no student's page view or listening reaches Quran Foundation; the client
// secret never leaves the server (their Developer Terms). Docs: api-docs.quran.foundation.

/** One change in a Content Sync page. `data` is a whole row (ROW_CREATE / ROW_UPDATE). */
export type QfMutation = {
  sequence: number;
  type: "RESOURCE_CREATE" | "RESOURCE_INVALIDATE" | "RESOURCE_DELETE" | "RESOURCE_UPDATE" | "ROW_CREATE" | "ROW_UPDATE" | "ROW_DELETE" | string;
  resource_group: string;
  resource_id: number;
  record_type: string | null;
  record_key: string | number | null;
  source_record_id: number | null;
  data: Record<string, unknown> | null;
  snapshot_url: string | null;
};

export type QfSyncPage = {
  sync_until_sequence: number | null;
  has_more: boolean;
  next_page_url: string | null;
  next_sync_token: string | null;
  mutations: QfMutation[];
};

export type QfSnapshot = {
  resource_group: string;
  resource_id: number;
  schema_version: number;
  sync_sequence: number;
  records: Record<string, unknown>[];
};

export type QfFont = { status: 304 } | { status: 200; bytes: Uint8Array; etag: string | null };

export type QfReciter = { id: number; name: string; style: string | null };

/** What the sync and the Super Admin pages need from Quran Foundation (a fake replaces it in tests). */
export interface QuranFoundationClient {
  /** First page of a sync: bootstrap when there is no token yet. */
  sync(resource: string, token: string | null): Promise<QfSyncPage>;
  /** A following page (`next_page_url`, as given). */
  syncPage(nextPageUrl: string): Promise<QfSyncPage>;
  snapshot(snapshotUrl: string): Promise<QfSnapshot>;
  /** The colour font of one Mus-haf page; 304 when `etag` still matches. */
  pageFont(page: number, etag: string | null): Promise<QfFont>;
  chapterReciters(): Promise<QfReciter[]>;
}

export class QuranFoundationError extends Error {
  constructor(readonly code: string) {
    super(`Quran Foundation: ${code}`);
  }
}

/** Mushaf 19 = "QCF V4 Tajweed", the Madina 15-line print with tajwid colours. */
export const QF_MUSHAF_ID = 19;
export const QF_CORE_RESOURCE = "quran_core:1";
export const QF_MUSHAF_RESOURCE = `mushafs:${QF_MUSHAF_ID}`;
export const qfRecitationResource = (recitationId: number) => `chapter_recitations:${recitationId}`;
const SCOPES = "content.quran.read content.sync.read content.audio.read";
/** Font files: the COLRv1 build (colour glyphs drawn by the browser). */
export const qfFontUrl = (page: number) => `https://verses.quran.foundation/fonts/quran/hafs/v4/colrv1/woff2/p${page}.woff2`;

/**
 * Hosts our server may fetch Qur'an audio from on a listener's behalf. A synced audio URL on any
 * other host is refused, so a bad row can never make the server call an arbitrary address.
 */
export const QF_AUDIO_HOSTS: readonly string[] = ["download.quranicaudio.com", "audio.qurancdn.com", "verses.quran.foundation"];

export function isAllowedAudioUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && QF_AUDIO_HOSTS.includes(u.hostname);
  } catch {
    return false;
  }
}

function endpoints(env: "production" | "prelive") {
  return env === "prelive"
    ? { auth: "https://prelive-oauth2.quran.foundation", api: "https://apis-prelive.quran.foundation/content" }
    : { auth: "https://oauth2.quran.foundation", api: "https://apis.quran.foundation/content" };
}

let cachedToken: { value: string; expiresAt: number; clientId: string } | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createQuranFoundationClient(): QuranFoundationClient {
  const env = getQuranFoundationEnv();
  const { auth, api } = endpoints(env.QURAN_FOUNDATION_ENV);

  async function token(force = false): Promise<string> {
    const now = Date.now();
    if (!force && cachedToken && cachedToken.clientId === env.QURAN_FOUNDATION_CLIENT_ID && cachedToken.expiresAt - 60_000 > now) return cachedToken.value;
    const basic = Buffer.from(`${env.QURAN_FOUNDATION_CLIENT_ID}:${env.QURAN_FOUNDATION_CLIENT_SECRET}`).toString("base64");
    const res = await fetch(`${auth}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${basic}` },
      body: `grant_type=client_credentials&scope=${encodeURIComponent(SCOPES)}`,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new QuranFoundationError(`token_${res.status}`);
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new QuranFoundationError("token_missing");
    cachedToken = { value: body.access_token, expiresAt: now + (body.expires_in ?? 3600) * 1000, clientId: env.QURAN_FOUNDATION_CLIENT_ID };
    return cachedToken.value;
  }

  /** GET with the content token: a fresh token once on 401, bounded backoff with jitter on 429/5xx. */
  async function getJson<T>(pathOrUrl: string, timeoutMs: number): Promise<T> {
    const url = pathOrUrl.startsWith("https://") ? pathOrUrl : `${api}${pathOrUrl}`;
    if (!url.startsWith(`${api}/`)) throw new QuranFoundationError("bad_url");
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, {
        headers: { "x-auth-token": await token(), "x-client-id": env.QURAN_FOUNDATION_CLIENT_ID, accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return (await res.json()) as T;
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        await token(true);
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await sleep(2 ** attempt * 1000 + Math.random() * 500);
        continue;
      }
      throw new QuranFoundationError(`http_${res.status}`);
    }
  }

  return {
    async sync(resource, syncToken) {
      const q = syncToken ? `sync_token=${encodeURIComponent(syncToken)}` : "bootstrap=true";
      const body = await getJson<{ sync: QfSyncPage }>(`/api/v4/resources/sync?${q}&per_page=100&resources=${encodeURIComponent(resource)}`, 60_000);
      return body.sync;
    },
    async syncPage(nextPageUrl) {
      if (!nextPageUrl.startsWith("/api/v4/resources/sync?")) throw new QuranFoundationError("bad_url");
      return (await getJson<{ sync: QfSyncPage }>(nextPageUrl, 60_000)).sync;
    },
    async snapshot(snapshotUrl) {
      if (!snapshotUrl.startsWith("/api/v4/resources/snapshots/")) throw new QuranFoundationError("bad_url");
      return getJson<QfSnapshot>(snapshotUrl, 240_000);
    },
    async pageFont(page, etag) {
      const res = await fetch(qfFontUrl(page), { headers: etag ? { "if-none-match": etag } : {}, signal: AbortSignal.timeout(30_000) });
      if (res.status === 304) return { status: 304 };
      if (!res.ok) throw new QuranFoundationError(`font_${res.status}`);
      return { status: 200, bytes: new Uint8Array(await res.arrayBuffer()), etag: res.headers.get("etag") };
    },
    async chapterReciters() {
      const body = await getJson<{ reciters: { id: number; name: string; style?: { name?: string } | null }[] }>(
        "/api/v4/resources/chapter_reciters?language=en",
        30_000,
      );
      return body.reciters.map((r) => ({ id: r.id, name: r.name, style: r.style?.name ?? null }));
    },
  };
}
