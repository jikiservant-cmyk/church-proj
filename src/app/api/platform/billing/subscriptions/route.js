import { NextResponse } from 'next/server'
import { requirePlatformAdmin } from '@/lib/platformAdmin'
import { ensureSubscription } from '@/lib/billingServer'

export const runtime = 'nodejs'

// POST /api/platform/billing/subscriptions — platform-operator actions on a
// church's subscription: grant a plan, extend days, suspend (past_due),
// cancel, or reset to Free. Takes effect immediately (the display-limit
// trigger and transcribe gate both read the effective plan from the DB).
// Body: { tenantId, action: 'grant'|'extend'|'suspend'|'cancel'|'reset_free', planId?, days? }
export async function POST(request) {
  const { admin, error } = await requirePlatformAdmin(request)
  if (error) return NextResponse.json({ error: error.message }, { status: error.status })

  let body
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const tenantId = String(body?.tenantId || '').trim()
  const action = String(body?.action || '').trim()
  if (!tenantId) return NextResponse.json({ error: 'tenantId is required.' }, { status: 400 })
  if (!['grant', 'extend', 'suspend', 'cancel', 'reset_free'].includes(action)) {
    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
  }

  try {
    const { data: tenant } = await admin
      .from('tenants')
      .select('id, name, slug')
      .eq('id', tenantId)
      .maybeSingle()
    if (!tenant) return NextResponse.json({ error: 'Church not found.' }, { status: 404 })

    const sub = await ensureSubscription(admin, tenantId)
    const now = new Date()
    const nowIso = now.toISOString()
    let patch = { updated_at: nowIso }

    if (action === 'grant') {
      const planId = String(body?.planId || '').trim()
      const { data: planRow } = await admin
        .from('billing_plans')
        .select('*')
        .eq('plan_id', planId)
        .eq('is_active', true)
        .maybeSingle()
      if (!planRow) {
        return NextResponse.json({ error: 'Choose an active plan to grant.' }, { status: 400 })
      }
      let days = Math.trunc(Number(body?.days))
      if (!Number.isFinite(days) || days <= 0) days = Number(planRow.period_days) || 30
      if (days > 3650) days = 3650
      const stillActiveSamePlan =
        sub.status === 'active' &&
        sub.plan === planId &&
        sub.current_period_end &&
        new Date(sub.current_period_end) > now
      const base = stillActiveSamePlan ? new Date(sub.current_period_end) : now
      const end = new Date(base.getTime() + days * 86400000)
      patch = {
        ...patch,
        plan: planId,
        status: 'active',
        provider: 'manual',
        current_period_start: stillActiveSamePlan ? sub.current_period_start : nowIso,
        current_period_end: end.toISOString(),
        cancel_at_period_end: false
      }
    } else if (action === 'extend') {
      let days = Math.trunc(Number(body?.days))
      if (!Number.isFinite(days) || days <= 0 || days > 3650) {
        return NextResponse.json({ error: 'Days must be 1-3650.' }, { status: 400 })
      }
      const base =
        sub.current_period_end && new Date(sub.current_period_end) > now
          ? new Date(sub.current_period_end)
          : now
      const end = new Date(base.getTime() + days * 86400000)
      patch = {
        ...patch,
        current_period_end: end.toISOString(),
        status:
          sub.status === 'past_due' || sub.status === 'cancelled' ? 'active' : sub.status
      }
    } else if (action === 'suspend') {
      patch = { ...patch, status: 'past_due' }
    } else if (action === 'cancel') {
      patch = { ...patch, status: 'cancelled' }
    } else if (action === 'reset_free') {
      patch = {
        ...patch,
        plan: 'free',
        status: 'active',
        provider: 'manual',
        current_period_end: null,
        cancel_at_period_end: false
      }
    }

    const { data: updated, error: updateError } = await admin
      .from('subscriptions')
      .update(patch)
      .eq('id', sub.id)
      .select('*')
      .maybeSingle()
    if (updateError) throw updateError
    return NextResponse.json({ ok: true, subscription: updated })
  } catch (e) {
    console.error('platform subscription action failed', e)
    return NextResponse.json({ error: 'Could not update the subscription.' }, { status: 500 })
  }
}
