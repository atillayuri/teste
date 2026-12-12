import { createHash } from 'node:crypto'
import { sql } from './db'

/** Shared rate limit stored in Postgres so every instance sees the same counters. */
export async function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ ok: true } | { ok: false; retryAfterSec: number }> {
  const hashed = createHash('sha256').update(key).digest('hex')
  const resetAt = new Date(Date.now() + windowMs).toISOString()
  try {
    const rows = await sql<{ count: number; reset_at: string | Date }>(
      `insert into rate_limits (key, count, reset_at)
       values ($1, 1, $2)
       on conflict (key) do update set
         count = case
           when rate_limits.reset_at <= now() then 1
           else rate_limits.count + 1
         end,
         reset_at = case
           when rate_limits.reset_at <= now() then excluded.reset_at
           else rate_limits.reset_at
         end
       returning count, reset_at`,
      [hashed, resetAt],
    )
    const row = rows[0]
    if (!row) return { ok: true }
    if (row.count > limit) {
      const reset = new Date(row.reset_at).getTime()
      return {
        ok: false,
        retryAfterSec: Math.max(1, Math.ceil((reset - Date.now()) / 1000)),
      }
    }
    return { ok: true }
  } catch {
    return { ok: false, retryAfterSec: 30 }
  }
}

export function clientKey(request: Request, route: string): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  const realIp = request.headers.get('x-real-ip')?.trim()
  const ip = forwarded || realIp || 'unknown'
  return `${route}:${ip}`
}
