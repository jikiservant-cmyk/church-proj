// Server-side client for the Na'jiki payment gateway (partner APIs).
// Church Projection registers there as application 'church_projection'
// (same string as public.admin_profiles.app_type — one identity everywhere).
//
// Env (server-only, .env.local):
//   NAJIKI_BASE_URL        deployed gateway origin, no trailing slash
//   NAJIKI_API_KEY         partner application API key (shown once in najiki)
//   NAJIKI_WEBHOOK_SECRET  outbound signing secret configured for our application
//
// Never import this from client components.
import crypto from 'node:crypto'

export const NAJIKI_APPLICATION_CODE = 'church_projection'
// 'SUBSCRIPTION' is a platform-fee type in najiki (constants.ts
// PLATFORM_FEE_TYPES): settled money goes to platform credentials and is
// NEVER credited to a tenant wallet.
export const NAJIKI_SUBSCRIPTION_TYPE = 'SUBSCRIPTION'

export function najikiConfig() {
  return {
    baseUrl: (process.env.NAJIKI_BASE_URL || '').replace(/\/+$/, ''),
    apiKey: process.env.NAJIKI_API_KEY || '',
    webhookSecret: process.env.NAJIKI_WEBHOOK_SECRET || ''
  }
}

export function najikiConfigured() {
  const c = najikiConfig()
  return Boolean(c.baseUrl && c.apiKey)
}

async function najikiFetch(path, { method = 'GET', body } = {}) {
  const c = najikiConfig()
  const res = await fetch(`${c.baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${c.apiKey}`
    },
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

// Create a payment intent. 200 -> { paymentId, reference, status, credentialSource, ... }
export async function createNajikiPayment(payload) {
  return najikiFetch('/api/payments', { method: 'POST', body: payload })
}

// Poll a payment's status (scoped to our application by the API key).
export async function getNajikiPayment(reference) {
  return najikiFetch(`/api/payments/${encodeURIComponent(reference)}`)
}

// Mirror of najiki's verifyNotificationSignature
// (src/lib/notification-signature.ts): v = HMAC-SHA256(secret, "<ts>.<rawBody>"),
// header "t=<ms>,v=<hex>", reject when |now - ts| > 5 minutes. Constant-time.
export function verifyNajikiWebhook({ secret, rawBody, timestampHeader, signatureHeader, nowMs = Date.now() }) {
  if (!secret || !signatureHeader) return false
  const m = String(signatureHeader).match(/t=(\d+),v=([0-9a-fA-F]+)/)
  if (!m) return false
  const tsStr = String(timestampHeader || m[1])
  const ts = Number(tsStr)
  if (!Number.isFinite(ts)) return false
  if (Math.abs(nowMs - ts) > 5 * 60 * 1000) return false
  const expected = crypto.createHmac('sha256', secret).update(`${tsStr}.${rawBody}`).digest('hex')
  const a = Buffer.from(m[2].toLowerCase())
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}
