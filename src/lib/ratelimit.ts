/**
 * Rate limiting: one DB-backed fixed-window limiter for every route.
 *
 * The one API is checkWindowRateLimit({ key, max, windowMs }): at most
 * `max` calls per fixed window of `windowMs` milliseconds for `key`.
 * checkIpRateLimit(req, { scope, max, windowMs }) is the same limiter
 * keyed by caller identity, for public form routes such as packet
 * intake. checkMcpRateLimit(req) applies the MCP daily per-caller plus
 * global caps on top of the same counter store.
 *
 * Identity: x-real-ip when present, else the rightmost
 * x-forwarded-for entry (the hop closest to this server, which a client
 * cannot forge by prepending entries), else a single shared
 * "unknown-shared" bucket. The leftmost x-forwarded-for entry is never
 * used: it is the client-forgeable end. Identity and keys are stored
 * only as sha256 hashes, never as raw IP addresses or user ids. Note
 * that x-real-ip is only trustworthy when the platform sets it and the
 * app is not directly reachable; if the app is ever directly reachable,
 * per-caller identity is forgeable and only a global cap protects quota.
 *
 * Storage: when DATABASE_URL is set, counters live in Neon Postgres
 * table rate_limit_buckets (created if not exists; moving it into the
 * schema and migrations is pending with the schema owner) and increment
 * atomically, so limits hold across instances and restarts.
 *
 * Degraded mode, deliberate and documented: when DATABASE_URL is not
 * set, counters are in-memory and therefore BEST EFFORT ONLY (each
 * instance keeps its own count, a restart resets it), reported as
 * backend "memory-best-effort". Database errors FAIL OPEN onto the
 * in-memory counters rather than taking the routes down with the
 * database. The tradeoff: during a database outage on a multi-instance
 * deployment, the effective cap is the per-instance cap multiplied by
 * the instance count. That is bounded, logged, and reported as
 * degraded in the result metadata. Fail-closed would be more
 * deterministic and worse product behavior for these routes.
 *
 * Compatibility shim: the legacy synchronous
 * checkRateLimit(key, maxRequests, windowMs) boolean form remains only
 * because src/app/api/checkout/route.ts (commerce-owned) and
 * src/app/api/templates/draft/route.ts (parallel workstream) still call
 * it. It counts in the shared in-memory store only, so it is
 * per-instance. Once those callers migrate to
 * `await checkWindowRateLimit({ key, max, windowMs })`, delete the
 * string overload. The Request overload delegates to checkMcpRateLimit
 * for the MCP route. New callers must use checkWindowRateLimit or
 * checkIpRateLimit.
 */
import { createHash } from "node:crypto";
import { neon } from "@neondatabase/serverless";

export type RateLimitBackend = "neon" | "memory-best-effort";

export interface WindowRateLimitResult {
  allowed: boolean;
  /** Calls left in this window after this one; 0 when blocked. */
  remaining: number;
  /** Count in this window including this call. Blocked calls count. */
  count: number;
  max: number;
  windowMs: number;
  /** Epoch milliseconds when this fixed window ends. */
  resetAt: number;
  backend: RateLimitBackend;
  /** True when the database path failed and memory counters were used. */
  degraded: boolean;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Calls left today under the tighter of the two caps. */
  remaining: number;
  /** Which cap decided the outcome; "none" when allowed. */
  scope: "per-caller" | "global" | "none";
  perCallerCap: number;
  globalCap: number;
  backend: RateLimitBackend;
  /** True when the database path failed and memory counters were used. */
  degraded: boolean;
  /** UTC date (YYYY-MM-DD) the counters belong to. */
  day: string;
}

function envCap(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function rateLimitCaps(): { perCallerCap: number; globalCap: number } {
  // MCP_DAILY_CAP is the legacy alias for MCP_ANON_DAILY_CAP. It is kept
  // so an existing deployment setting only the old name does not
  // silently change cap; remove it once the deployed env is confirmed
  // to use MCP_ANON_DAILY_CAP.
  const perCallerCap = process.env.MCP_ANON_DAILY_CAP
    ? envCap("MCP_ANON_DAILY_CAP", 25)
    : envCap("MCP_DAILY_CAP", 25);
  return { perCallerCap, globalCap: envCap("MCP_GLOBAL_DAILY_CAP", 500) };
}

/**
 * Caller identity for rate limiting. Never trust this for auth; it only
 * decides which abuse bucket a request counts against. x-real-ip first,
 * else the rightmost x-forwarded-for entry, else a shared bucket. The
 * leftmost entry is client-forgeable and is never used.
 */
export function callerIdentity(req: Request): string {
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real.slice(0, 128);
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1].slice(0, 128);
  }
  return "unknown-shared";
}

export function hashRateLimitKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

// ---------------------------------------------------------------------------
// Counter store: one increment primitive, Neon-backed with a documented
// fail-open-to-memory degraded mode (see header).
// ---------------------------------------------------------------------------

interface MemoryBucket {
  count: number;
  expiresAt: number;
}

const memoryBuckets = new Map<string, MemoryBucket>();

function memoryIncrement(bucketKey: string, expiresAt: number): number {
  const now = Date.now();
  if (memoryBuckets.size > 10000) {
    for (const [k, b] of memoryBuckets) {
      if (b.expiresAt <= now) memoryBuckets.delete(k);
    }
  }
  const existing = memoryBuckets.get(bucketKey);
  if (!existing || existing.expiresAt <= now) {
    memoryBuckets.set(bucketKey, { count: 1, expiresAt });
    return 1;
  }
  existing.count += 1;
  return existing.count;
}

type Sql = ReturnType<typeof neon>;
let sqlClient: Sql | null = null;
let tableReady: Promise<void> | null = null;

function getSql(): Sql {
  if (!sqlClient) sqlClient = neon(process.env.DATABASE_URL as string);
  return sqlClient;
}

async function ensureTable(sql: Sql): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS rate_limit_buckets (
          bucket_key text PRIMARY KEY,
          day text NOT NULL,
          count integer NOT NULL DEFAULT 0,
          updated_at timestamptz NOT NULL DEFAULT now()
        )`;
    })().catch((err) => {
      tableReady = null;
      throw err;
    });
  }
  await tableReady;
}

async function dbIncrement(sql: Sql, bucketKey: string, day: string): Promise<number> {
  const rows = (await sql`
    INSERT INTO rate_limit_buckets (bucket_key, day, count)
    VALUES (${bucketKey}, ${day}, 1)
    ON CONFLICT (bucket_key)
    DO UPDATE SET count = rate_limit_buckets.count + 1, updated_at = now()
    RETURNING count`) as Array<{ count: number }>;
  return rows[0]?.count ?? 1;
}

interface IncrementOutcome {
  count: number;
  backend: RateLimitBackend;
  degraded: boolean;
}

async function incrementBucket(
  bucketKey: string,
  day: string,
  expiresAt: number
): Promise<IncrementOutcome> {
  if (process.env.DATABASE_URL) {
    try {
      const sql = getSql();
      await ensureTable(sql);
      const count = await dbIncrement(sql, bucketKey, day);
      return { count, backend: "neon", degraded: false };
    } catch (err) {
      // Fail open onto in-memory counters (see header). Log the failure
      // class only; never log caller identity or keys.
      console.error(
        "[ratelimit] database path failed, using best-effort memory counters:",
        err instanceof Error ? err.message : "unknown error"
      );
      return {
        count: memoryIncrement(bucketKey, expiresAt),
        backend: "memory-best-effort",
        degraded: true,
      };
    }
  }
  return {
    count: memoryIncrement(bucketKey, expiresAt),
    backend: "memory-best-effort",
    degraded: false,
  };
}

// ---------------------------------------------------------------------------
// The one limiter API: key, max, window.
// ---------------------------------------------------------------------------

export interface WindowRateLimitOptions {
  /** Bucket identity, for example "bid-kits:<userId>". Hashed at rest. */
  key: string;
  /** Maximum allowed calls per window. Must be a positive integer. */
  max: number;
  /** Fixed window length in milliseconds. Must be positive. */
  windowMs: number;
}

function validateWindowOptions(opts: WindowRateLimitOptions): void {
  if (!opts.key) throw new RangeError("rate limit key must not be empty");
  if (!Number.isInteger(opts.max) || opts.max < 1) {
    throw new RangeError("rate limit max must be a positive integer");
  }
  if (!Number.isFinite(opts.windowMs) || opts.windowMs < 1) {
    throw new RangeError("rate limit windowMs must be positive");
  }
}

function windowBucket(opts: WindowRateLimitOptions, now: number) {
  const windowStart = Math.floor(now / opts.windowMs) * opts.windowMs;
  return {
    bucketKey: `rl:${hashRateLimitKey(opts.key)}:${opts.windowMs}:${windowStart}`,
    day: new Date(windowStart).toISOString().slice(0, 10),
    resetAt: windowStart + opts.windowMs,
  };
}

/**
 * Fixed-window rate limit: at most `max` calls per `windowMs` for
 * `key`, DB-backed when DATABASE_URL is set, fail-open-to-memory when
 * the database path fails (see header). Blocked calls still count
 * against the window.
 */
export async function checkWindowRateLimit(
  opts: WindowRateLimitOptions
): Promise<WindowRateLimitResult> {
  validateWindowOptions(opts);
  const { bucketKey, day, resetAt } = windowBucket(opts, Date.now());
  const outcome = await incrementBucket(bucketKey, day, resetAt);
  const allowed = outcome.count <= opts.max;
  return {
    allowed,
    remaining: allowed ? opts.max - outcome.count : 0,
    count: outcome.count,
    max: opts.max,
    windowMs: opts.windowMs,
    resetAt,
    backend: outcome.backend,
    degraded: outcome.degraded,
  };
}

/**
 * IP-keyed form for public routes. Identity is x-real-ip, else the
 * rightmost x-forwarded-for entry, else a shared bucket (never the
 * forgeable leftmost entry), and is hashed at rest.
 *
 * Packet intake (commerce-owned) should replace its local limiter with:
 *   const rl = await checkIpRateLimit(req, {
 *     scope: "packet-intake", max: 5, windowMs: 3_600_000,
 *   });
 *   if (!rl.allowed) return 429 response;
 */
export async function checkIpRateLimit(
  req: Request,
  opts: { scope: string; max: number; windowMs: number }
): Promise<WindowRateLimitResult> {
  if (!opts.scope) throw new RangeError("rate limit scope must not be empty");
  return checkWindowRateLimit({
    key: `${opts.scope}:${callerIdentity(req)}`,
    max: opts.max,
    windowMs: opts.windowMs,
  });
}

// ---------------------------------------------------------------------------
// MCP daily caps: per-caller plus global, on the same counter store. The
// per-caller bucket is incremented first; a caller already over cap does
// not consume global budget. Blocked calls still count against the
// bucket that blocked them.
// ---------------------------------------------------------------------------

export async function checkMcpRateLimit(req: Request): Promise<RateLimitResult> {
  const caps = rateLimitCaps();
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const expiresAt = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const callerKey = `mcp:caller:${hashRateLimitKey(callerIdentity(req))}:${day}`;
  const globalKey = `mcp:global:${day}`;

  const caller = await incrementBucket(callerKey, day, expiresAt);
  const backend = caller.backend;
  const degraded = caller.degraded;
  if (caller.count > caps.perCallerCap) {
    return { allowed: false, remaining: 0, scope: "per-caller", ...caps, backend, degraded, day };
  }
  const global = await incrementBucket(globalKey, day, expiresAt);
  if (global.count > caps.globalCap) {
    return {
      allowed: false,
      remaining: 0,
      scope: "global",
      ...caps,
      backend: global.backend,
      degraded: degraded || global.degraded,
      day,
    };
  }
  return {
    allowed: true,
    remaining: Math.min(caps.perCallerCap - caller.count, caps.globalCap - global.count),
    scope: "none",
    ...caps,
    backend: global.backend,
    degraded: degraded || global.degraded,
    day,
  };
}

/** Request form: MCP daily per-caller plus global caps. */
export function checkRateLimit(req: Request): Promise<RateLimitResult> {
  return checkMcpRateLimit(req);
}
