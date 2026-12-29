type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 5000;
const RATE_LIMIT_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY NOT NULL, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)";

function evictIfNeeded(now: number) {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [bucketKey, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(bucketKey);
  }
  while (buckets.size >= MAX_BUCKETS) {
    // Map iterates in insertion order; drop the oldest entry instead of
    // clearing every bucket (which used to reset all limits at once).
    const oldestKey = buckets.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    buckets.delete(oldestKey);
  }
}

/** Per-isolate sliding-window limiter. Only a fallback when D1 is unavailable. */
export function allowRequest(key: string, limit: number, windowMs: number) {
  if (limit <= 0) return true;
  const now = Date.now();
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    evictIfNeeded(now);
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (existing.count >= limit) return false;
  existing.count += 1;
  return true;
}

let rateTableReady: Promise<void> | null = null;
const knownDatabases = new WeakSet<object>();

async function ensureRateLimitTable(db: D1Database) {
  if (knownDatabases.has(db)) return;
  if (!rateTableReady) {
    rateTableReady = db.prepare(RATE_LIMIT_TABLE_DDL).run().then(() => undefined).catch(error => {
      rateTableReady = null;
      throw error;
    });
  }
  await rateTableReady;
  knownDatabases.add(db);
}

/** Shared fixed-window limiter backed by D1 so limits hold across Worker isolates. */
export async function allowRequestShared(
  db: D1Database | null | undefined,
  key: string,
  limit: number,
  windowMs: number,
) {
  if (limit <= 0) return true;
  if (!db) return allowRequest(key, limit, windowMs);
  try {
    await ensureRateLimitTable(db);
    const now = Date.now();
    const resetAt = now + windowMs;
    const row = await db.prepare(
      `INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at <= ? THEN excluded.reset_at ELSE rate_limits.reset_at END
       RETURNING count, reset_at`,
    ).bind(key, resetAt, now, now).first<{ count: number; reset_at: number }>();
    if (Math.random() < 0.01) {
      await db.prepare("DELETE FROM rate_limits WHERE reset_at < ?").bind(now - 86_400_000).run().catch(() => undefined);
    }
    return Number(row?.count ?? 0) <= limit;
  } catch {
    return allowRequest(key, limit, windowMs);
  }
}

/**
 * Prefer Cloudflare's trusted header. The X-Forwarded-For fallback only applies
 * when cf-connecting-ip is absent (local dev or a non-Cloudflare proxy).
 */
export function clientIp(request: Request) {
  const cf = request.headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}
