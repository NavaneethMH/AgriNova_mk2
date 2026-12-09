import { TRPCError } from "@trpc/server";
import { eq, lt, sql } from "drizzle-orm";
import { rateLimitCounters } from "../../drizzle/schema";
import { getDb } from "../db";

/**
 * Fixed-window rate limiter.
 *
 * Why: some actions cost real money or grow the database on every call
 * (LLM recommendations, weather and satellite refreshes). Without a limit a
 * single logged-in user could call them in a loop.
 *
 * How: time is cut into windows (e.g. one hour). Each (action, user, window)
 * gets one counter row in the database. Every request adds 1 in a single
 * atomic SQL statement, so two servers (or two requests at the same moment)
 * can't both sneak past the limit. Because the counts live in the database,
 * a server restart does not reset them.
 *
 * If the database is unreachable we fall back to an in-memory counter, so the
 * limit still applies (per process) instead of silently switching off.
 */

// ---------- in-memory fallback ----------
type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();
const MAX_TRACKED_KEYS = 50_000;

export function checkRateLimit(key: string, limit: number, windowMs: number, now = Date.now()) {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size >= MAX_TRACKED_KEYS) pruneExpired(now);
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterMs: 0 };
  }
  if (bucket.count >= limit) {
    return { allowed: false, retryAfterMs: bucket.resetAt - now };
  }
  bucket.count += 1;
  return { allowed: true, retryAfterMs: 0 };
}

function pruneExpired(now: number) {
  buckets.forEach((bucket, key) => {
    if (bucket.resetAt <= now) buckets.delete(key);
  });
  if (buckets.size >= MAX_TRACKED_KEYS) buckets.clear();
}

// ---------- database-backed limiter ----------
let lastCleanupAt = 0;
const CLEANUP_EVERY_MS = 10 * 60 * 1_000;

/**
 * Atomically "take one ticket" from this window's counter.
 * Returns whether the request is allowed, or null if the DB is unavailable.
 *
 * A plain "add 1, then read" is not enough: when 20 requests arrive together,
 * each one may read the count after all 20 increments and they all get
 * refused. Instead we lock the row (SELECT ... FOR UPDATE) inside a
 * transaction, so requests for the same counter take turns.
 */
async function takeFromDatabase(key: string, limit: number, windowMs: number, now: number): Promise<{ allowed: boolean; resetAt: number } | null> {
  const db = await getDb();
  if (!db) return null;

  const windowIndex = Math.floor(now / windowMs);
  const resetAt = (windowIndex + 1) * windowMs;
  const bucketKey = `${key}:${windowMs}:${windowIndex}`.slice(0, 191);

  // Make sure the row exists (no-op if it already does).
  await db
    .insert(rateLimitCounters)
    .values({ bucketKey, hits: 0, expiresAt: new Date(resetAt) })
    .onDuplicateKeyUpdate({ set: { bucketKey: sql`${rateLimitCounters.bucketKey}` } });

  const allowed = await db.transaction(async tx => {
    const [row] = await tx
      .select({ hits: rateLimitCounters.hits })
      .from(rateLimitCounters)
      .where(eq(rateLimitCounters.bucketKey, bucketKey))
      .for("update");
    if ((row?.hits ?? 0) >= limit) return false;
    await tx
      .update(rateLimitCounters)
      .set({ hits: sql`${rateLimitCounters.hits} + 1` })
      .where(eq(rateLimitCounters.bucketKey, bucketKey));
    return true;
  });

  // Occasionally delete finished windows so the table stays small.
  if (now - lastCleanupAt > CLEANUP_EVERY_MS) {
    lastCleanupAt = now;
    db.delete(rateLimitCounters)
      .where(lt(rateLimitCounters.expiresAt, new Date(now)))
      .catch(error => console.warn("[RateLimit] cleanup failed", error));
  }

  return { allowed, resetAt };
}

export async function consumeRateLimit(key: string, limit: number, windowMs: number, now = Date.now()) {
  try {
    const result = await takeFromDatabase(key, limit, windowMs, now);
    if (result) return { allowed: result.allowed, retryAfterMs: result.allowed ? 0 : result.resetAt - now };
  } catch (error) {
    console.warn("[RateLimit] database counter failed; using in-memory fallback", error);
  }
  return checkRateLimit(key, limit, windowMs, now);
}

/** Throws a TOO_MANY_REQUESTS tRPC error when the caller is over the limit. */
export async function enforceRateLimit(key: string, limit: number, windowMs: number) {
  const { allowed, retryAfterMs } = await consumeRateLimit(key, limit, windowMs);
  if (!allowed) {
    const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: `Too many requests. Please wait ${seconds} seconds and try again.`,
    });
  }
}

/** Test helper. */
export function resetRateLimits() {
  buckets.clear();
  lastCleanupAt = 0;
}
