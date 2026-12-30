// Tiny in-memory fixed-window rate limiter for server route handlers.
// Per-process only (single Node server): good enough for abuse damping on
// the AI/signup endpoints; swap for a shared store (Upstash/Redis) if the
// app is ever scaled to multiple instances.
const buckets = new Map()

export function rateLimit(key, limit, windowMs) {
  const now = Date.now()
  if (buckets.size > 10000) {
    for (const [k, entry] of buckets) {
      if (entry.resetAt <= now) buckets.delete(k)
    }
  }
  let entry = buckets.get(key)
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs }
    buckets.set(key, entry)
  }
  if (entry.count >= limit) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) }
  }
  entry.count += 1
  return { ok: true, remaining: limit - entry.count, retryAfter: 0 }
}

export function rateLimitedResponse(result, message = 'Too many requests. Please wait a moment and try again.') {
  return {
    ok: false,
    retryAfter: result.retryAfter,
    message
  }
}

export function clientIp(request) {
  const forwarded = request.headers.get('x-forwarded-for') || ''
  const first = forwarded.split(',')[0].trim()
  return first || request.headers.get('x-real-ip') || 'unknown'
}
