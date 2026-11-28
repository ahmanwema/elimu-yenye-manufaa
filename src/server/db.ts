import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { getServerEnv } from "@/env";

// Prisma connects with a database role that BYPASSES Row Level Security.
// Every Prisma query that touches tenant or personal data must go through the
// authorization layer in src/server/authz first. See docs/system/security.md §2.1.

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

// Interactive transactions (e.g. accepting an invitation, ~7 statements) must survive real
// network latency to the database. Measured 2026-10-13 from the development machine to
// Supabase eu-central-1: ~230 ms per round trip, which exceeded Prisma's 5 s default.
export const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 20_000 } as const;

/**
 * Connections ONE server instance may open (node-postgres pool `max`, default 10). On Vercel many
 * instances run at once and each has its own pool, so the Supabase pooler's client limit (15 in
 * session mode) was exhausted by a single page that runs its queries in parallel (2026-11-28).
 * Keep this small and point DATABASE_URL at the TRANSACTION pooler (port 6543), where a
 * connection is held only for one query or one transaction. Every statement here is
 * transaction-scoped (FOR UPDATE inside $transaction), which transaction mode supports.
 */
export function poolMax(value = process.env.DB_POOL_MAX): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 20 ? n : 3;
}

export function getDb(): PrismaClient {
  if (!globalForPrisma.prisma) {
    const adapter = new PrismaPg({
      connectionString: getServerEnv().DATABASE_URL,
      max: poolMax(),
      // The transaction pooler closes connections that sit idle; a pooled client it already
      // closed fails the next query with P1017 "Server has closed the connection" (seen
      // 2026-11-28). Release idle clients well before that, and fail fast when connecting.
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    });
    globalForPrisma.prisma = new PrismaClient({ adapter, transactionOptions: TRANSACTION_OPTIONS });
  }
  return globalForPrisma.prisma;
}
