import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { najikiConfig, verifyNajikiWebhook } from '@/lib/najiki'
import { applyPaymentOutcome } from '@/lib/billingServer'

export const runtime = 'nodejs'

// POST /api/billing/webhook — Na'jiki outbound payment notifications.
// No session: authenticity comes from the HMAC signature
// (X-Najiki-Signature: t=<ms>,v=<hmac>, ±5min replay window), verified
// against the RAW body before anything is written. Application URL +
// webhook path are configured in najiki (baseUrl + webhookPath).
// Fail-closed: without NAJIKI_WEBHOOK_SECRET we reject everything.
export async function POST(request) {
  const rawBody = await request.text()
  const { webhookSecret } = najikiConfig()
  if (!webhookSecret) {
    return NextResponse.json({ error: 'Webhook secret not configured.' }, { status: 503 })
  }

  const ok = verifyNajikiWebhook({
    secret: webhookSecret,
    rawBody,
    timestampHeader: request.headers.get('x-najiki-timestamp'),
    signatureHeader: request.headers.get('x-najiki-signature')
  })
  if (!ok) {
    return NextResponse.json({ error: 'Invalid signature.' }, { status: 401 })
  }

  let payload
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const reference = payload?.reference
  if (!reference) {
    return NextResponse.json({ error: 'Missing payment reference.' }, { status: 400 })
  }

  const admin = createAdminClient()
  const result = await applyPaymentOutcome(admin, {
    reference,
    outcome: payload.status,
    payload
  })

  // Transient bookkeeping failures should be retried by najiki. Unknown or
  // duplicate deliveries are acked below; terminal events make replays safe.
  if (
    ['subscription_update_failed', 'subscription_fetch_failed', 'event_update_failed', 'event_create_failed'].includes(
      result.reason
    )
  ) {
    return NextResponse.json(
      { received: false, applied: false, reason: result.reason, error: result.error || null },
      { status: 503 }
    )
  }

  // Ack even unknown/duplicate deliveries: najiki retries non-2xx with
  // backoff, and applyPaymentOutcome is idempotent, so duplicates are safe.
  return NextResponse.json({
    received: true,
    applied: Boolean(result.applied),
    duplicate: Boolean(result.duplicate),
    reason: result.reason || null
  })
}
