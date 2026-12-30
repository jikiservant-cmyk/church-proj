import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { authenticateRequest } from '@/lib/provision'
import { createAdminClient } from '@/lib/supabase/admin'
import { ADMIN_ROLES } from '@/lib/tenant'
import {
  createNajikiPayment,
  najikiConfigured,
  NAJIKI_APPLICATION_CODE,
  NAJIKI_SUBSCRIPTION_TYPE
} from '@/lib/najiki'
import { ensureSubscription, normalizeNajikiStatus, applyPaymentOutcome, minorFor, getDbPlan } from '@/lib/billingServer'

export const runtime = 'nodejs'

// POST /api/billing/checkout { tenantId, plan, phoneNumber }
// Owner/admin only. Free plan activates instantly; paid plans create a
// Na'jiki payment intent (platform-fee 'SUBSCRIPTION') and settle via webhook.
export async function POST(request) {
  let body
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const { tenantId, plan: planId, phoneNumber } = body || {}
  if (!tenantId) return NextResponse.json({ error: 'tenantId is required.' }, { status: 400 })
  if (!planId || typeof planId !== 'string') {
    return NextResponse.json({ error: 'Unknown plan.' }, { status: 400 })
  }

  const { supabase, user } = await authenticateRequest(request)
  if (!user) return NextResponse.json({ error: 'You must be signed in.' }, { status: 401 })

  const { data: member } = await supabase
    .from('tenant_members')
    .select('role')
    .eq('tenant_id', tenantId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!member) {
    return NextResponse.json({ error: 'You are not a member of this church.' }, { status: 403 })
  }
  if (!ADMIN_ROLES.includes(member.role)) {
    return NextResponse.json(
      { error: 'Only church owners/admins can manage billing.' },
      { status: 403 }
    )
  }

  const admin = createAdminClient()
  const subscription = await ensureSubscription(admin, tenantId)
  // Price/period come from the DB catalogue (billing_plans); unknown or
    // inactive plans are rejected here, after auth + role checks.
    const plan = await getDbPlan(admin, planId)
    if (!plan) {
      return NextResponse.json({ error: 'Unknown plan.' }, { status: 400 })
    }
  const now = new Date().toISOString()

  // Free plan: no gateway call, activate immediately.
  if (plan.amountMajor === 0) {
    const { data: updated } = await admin
      .from('subscriptions')
      .update({
        plan: 'free',
        status: 'active',
        provider: 'manual',
        cancel_at_period_end: false,
        updated_at: now
      })
      .eq('id', subscription.id)
      .select('*')
      .maybeSingle()
    return NextResponse.json({ ok: true, plan: 'free', status: 'active', subscription: updated })
  }

  if (!najikiConfigured()) {
    return NextResponse.json(
      {
        error:
          'Mobile-money billing is not connected yet (NAJIKI_BASE_URL / NAJIKI_API_KEY missing on the server). Free plan stays active meanwhile.',
        code: 'billing_not_configured'
      },
      { status: 503 }
    )
  }

  const phone = String(phoneNumber || '').replace(/[^\d+]/g, '')
  if (!/^\+?\d{9,15}$/.test(phone)) {
    return NextResponse.json(
      { error: 'Enter a valid mobile-money phone number (e.g. 0772123456).' },
      { status: 400 }
    )
  }

  const { data: tenant } = await admin
    .from('tenants')
    .select('slug,name')
    .eq('id', tenantId)
    .maybeSingle()

  // Platform-fee subscription: deliberately NO tenantCode — najiki settles
  // 'SUBSCRIPTION' types with platform credentials and never credits a
  // tenant wallet. Our subscription UUID rides along as externalEntityId.
  const { status: gwStatus, data } = await createNajikiPayment({
    applicationCode: NAJIKI_APPLICATION_CODE,
    paymentTypeCode: NAJIKI_SUBSCRIPTION_TYPE,
    externalEntityId: subscription.id,
    amount: plan.amountMajor,
    currency: plan.currency,
    phoneNumber: phone,
    idempotencyKey: `cp-${subscription.id}-${plan.id}-${randomUUID()}`,
    description: `Church Projection ${plan.name} subscription (${tenant?.name || tenantId})`,
    metadata: {
      tenantId,
      tenantSlug: tenant?.slug || null,
      plan: plan.id,
      subscriptionId: subscription.id
    }
  })

  if (gwStatus !== 200 || !data?.reference) {
    const msg = String(data?.error || 'The payment gateway rejected the request.')
    if (msg.includes('Invalid or inactive tenant')) {
      return NextResponse.json(
        {
          error:
            'Billing tenant is not provisioned in the payment gateway yet. Contact platform support.',
          code: 'tenant_not_provisioned'
        },
        { status: 503 }
      )
    }
    return NextResponse.json(
      { error: msg, code: 'gateway_error', gatewayStatus: gwStatus },
      { status: gwStatus === 400 ? 400 : 502 }
    )
  }

  const reference = data.reference
  const outcome = normalizeNajikiStatus(data.status)
  const { data: event } = await admin
    .from('billing_events')
    .insert({
      tenant_id: tenantId,
      subscription_id: subscription.id,
      najiki_reference: reference,
      plan: plan.id,
      event_type: 'payment',
      status: outcome === 'success' ? 'success' : outcome === 'failed' ? 'failed' : 'pending',
      amount_minor: minorFor(plan.amountMajor, plan.currency),
      currency: plan.currency,
      phone_number: phone,
      payload: data
    })
    .select('*')
    .maybeSingle()

  await admin
    .from('subscriptions')
    .update({ last_payment_reference: reference, updated_at: now })
    .eq('id', subscription.id)

  // Rare but possible: provider settled synchronously during creation.
  if (outcome === 'success' && event) {
    await applyPaymentOutcome(admin, { reference, outcome: data.status, payload: data })
  }

  return NextResponse.json({ reference, status: outcome, plan: plan.id })
}
