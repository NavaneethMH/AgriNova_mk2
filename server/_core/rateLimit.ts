import { TRPCError } from "@trpc/server";

/**
 * Tiny fixed-window rate limiter kept in memory.
 *
 * Why: some actions cost real money or grow the database on every call
 * (LLM recommendations, weather and satellite refreshes). Without a limit a
 * single logged-in user could call them in a loop.
 *
 * Note: the counts live in this process only. If you run several server
 * instances, each one keeps its own counts (good enough for an MVP).
 */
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

/** Throws a TOO_MANY_REQUESTS tRPC error when the caller is over the limit. */
export function enforceRateLimit(key: string, limit: number, windowMs: number) {
  const { allowed, retryAfterMs } = checkRateLimit(key, limit, windowMs);
  if (!allowed) {
    const seconds = Math.ceil(retryAfterMs / 1000);
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: `Too many requests. Please wait ${seconds} seconds and try again.`,
    });
  }
}

function pruneExpired(now: number) {
  buckets.forEach((bucket, key) => {
    if (bucket.resetAt <= now) buckets.delete(key);
  });
  // Still full (all keys active)? Drop everything rather than grow without bound.
  if (buckets.size >= MAX_TRACKED_KEYS) buckets.clear();
}

/** Test helper. */
export function resetRateLimits() {
  buckets.clear();
}
