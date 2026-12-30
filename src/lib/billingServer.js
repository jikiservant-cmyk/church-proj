// Server-side billing bookkeeping shared by the billing routes + webhook.
// All writes go through the service-role admin client AFTER the route has
// authenticated the caller and checked their tenant role (owner/admin).
import { getPlan, PLANS, PLAN_LIST } from './billing'

export function normalizeNajikiStatus(status) {
  const s = String(status || '').toLowerCase()
  if (['success', 'completed', 'settled', 'paid'].includes(s)) return 'success'
  if (['failed', 'cancelled', 'canceled', 'error', 'rejected', 'expired'].includes(s)) return 'failed'
  return 'pending'
}

// UGX has no minor unit (najiki money.ts): minor == major there. We store
// minor units for other currencies so amounts stay exact integers.
export function minorFor(amountMajor, currency = 'UGX') {
  const n = Number(amountMajor || 0)
  return String(currency || 'UGX').toUpperCase() === 'UGX' ? Math.round(n) : Math.round(n * 100)
}

// --- DB-backed plan catalogue (projection.billing_plans) ---
// Prices/periods are read from the DB so they can be changed with no
// deploy. The code constants in lib/billing.js are the fallback if the
// table/row is unavailable. Returns null for an unknown plan id.
function rowToPlan(row) {
  if (!row || !row.plan_id) return null
  return {
    id: row.plan_id,
    name: row.name || row.plan_id,
    amountMajor: Number(row.amount_major || 0),
    currency: row.currency || 'UGX',
    periodDays: Number(row.period_days || 0),
    maxDisplays: row.max_displays == null ? null : Number(row.max_displays),
    allowAutoListen: row.allow_auto_listen !== false,
    blurb: row.blurb || ''
  }
}

export async function getDbPlan(admin, planId) {
  const id = String(planId || '')
  try {
    const { data } = await admin
      .from('billing_plans')
      .select('*')
      .eq('plan_id', id)
      .eq('is_active', true)
      .maybeSingle()
    const fromDb = rowToPlan(data)
    if (fromDb) return fromDb
  } catch (_) {}
  return PLANS[id] || null
}

// The plan a church effectively gets RIGHT NOW: its subscribed plan while
// the subscription is active/trialing and inside its paid period; otherwise
// the Free plan row (expired/past-due/cancelled/missing subscriptions
// downgrade to Free — projection is never hard-locked, paid extras are).
// Mirrors projection.effective_plan_id() used by the display-limit trigger.
export async function getEffectivePlan(admin, tenantId) {
  const freePlan = (await getDbPlan(admin, 'free')) || getPlan('free')
  try {
    const { data: sub } = await admin
      .from('subscriptions')
      .select('*')
      .eq('tenant_id', tenantId)
      .maybeSingle()
    if (!sub) return { plan: freePlan, downgraded: false, subscription: null }
    const valid =
      ['active', 'trialing'].includes(sub.status) &&
      (!sub.current_period_end || new Date(sub.current_period_end) > new Date())
    if (!valid) {
      return { plan: freePlan, downgraded: sub.plan !== 'free', subscription: sub }
    }
    const plan = (await getDbPlan(admin, sub.plan)) || freePlan
    return { plan, downgraded: false, subscription: sub }
  } catch (_) {
    return { plan: freePlan, downgraded: false, subscription: null }
  }
}

export async function listDbPlans(admin) {
  try {
    const { data, error } = await admin
      .from('billing_plans')
      .select('*')
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
    if (!error && data && data.length) return data.map(rowToPlan).filter(Boolean)
  } catch (_) {}
  return PLAN_LIST
}

// One subscription row per tenant (unique tenant_id). Create the free/trial
// row on first billing access so the rest of the flow can assume it exists.
export async function ensureSubscription(admin, tenantId) {
  const { data: existing } = await admin
    .from('subscriptions')
    .select('*')
    .eq('tenant_id', tenantId)
    .maybeSingle()
  if (existing) return existing
  const { data, error } = await admin
    .from('subscriptions')
    .upsert(
      { tenant_id: tenantId, plan: 'free', status: 'trialing', provider: 'manual' },
      { onConflict: 'tenant_id' }
    )
    .select('*')
    .maybeSingle()
  if (error) throw error
  return data
}

// Apply a payment outcome exactly once. Safe from both the webhook and the
// status poll: terminal events short-circuit, so replays never double-extend
// a subscription period.
export async function applyPaymentOutcome(admin, { reference, outcome, payload }) {
  const status = normalizeNajikiStatus(outcome)
  let { data: event } = await admin
    .from('billing_events')
    .select('*')
    .eq('najiki_reference', reference)
    .maybeSingle()

  if (!event) {
    // Webhook beat our checkout response — reconstruct the event from the
    // payload (externalEntityId is our subscription UUID by design).
    const subscriptionId = payload?.externalEntityId || null
    if (!subscriptionId) return { applied: false, reason: 'unknown_reference' }
    const { data: sub } = await admin
      .from('subscriptions')
      .select('*')
      .eq('id', subscriptionId)
      .maybeSingle()
    if (!sub) return { applied: false, reason: 'unknown_subscription' }
    const { data: created, error } = await admin
      .from('billing_events')
      .insert({
        tenant_id: sub.tenant_id,
        subscription_id: sub.id,
        najiki_reference: reference,
        plan: payload?.metadata?.plan || null,
        event_type: 'payment',
        status: 'pending',
        amount_minor: payload?.amount != null ? minorFor(payload.amount, payload.currency) : null,
        currency: payload?.currency || 'UGX',
        payload: payload || null
      })
      .select('*')
      .maybeSingle()
    if (error) return { applied: false, reason: 'event_create_failed', error: error.message }
    event = created
  }

  if (event.status === 'success' || event.status === 'failed') {
    return { applied: false, duplicate: true, event }
  }

  const now = new Date()
  if (status === 'pending') {
    await admin
      .from('billing_events')
      .update({ status: 'pending', payload: payload || event.payload, updated_at: now.toISOString() })
      .eq('id', event.id)
    return { applied: false, event }
  }

  if (status === 'failed') {
    const { error: subError } = await admin
      .from('subscriptions')
      .update({
        status: 'past_due',
        last_payment_reference: reference,
        updated_at: now.toISOString()
      })
      .eq('id', event.subscription_id)
    if (subError) {
      return { applied: false, reason: 'subscription_update_failed', error: subError.message, event }
    }
    const { error: eventError } = await admin
      .from('billing_events')
      .update({ status: 'failed', payload: payload || event.payload, updated_at: now.toISOString() })
      .eq('id', event.id)
    if (eventError) {
      return { applied: false, reason: 'event_update_failed', error: eventError.message, event }
    }
    return { applied: true, event }
  }

  // success — activate/extend the subscription period from the later of
  // now vs the current period end (renewals stack, never shrink).
  const plan =
    (await getDbPlan(admin, event.plan || payload?.metadata?.plan || 'starter')) ||
    getPlan('starter')
  const { data: sub, error: subFetchError } = await admin
    .from('subscriptions')
    .select('*')
    .eq('id', event.subscription_id)
    .maybeSingle()
  if (subFetchError) {
    return { applied: false, reason: 'subscription_fetch_failed', error: subFetchError.message, event }
  }
  if (!sub) return { applied: false, reason: 'unknown_subscription', event }

  // If a previous attempt already wrote this very payment onto the
  // subscription (e.g. the event update below failed), do not extend twice.
  const alreadyApplied =
    sub.last_payment_reference === reference &&
    sub.plan === plan.id &&
    sub.status === 'active' &&
    Boolean(sub.current_period_end)

  if (!alreadyApplied) {
    const prevEnd = sub?.current_period_end ? new Date(sub.current_period_end) : null
    const stillActive = Boolean(prevEnd && prevEnd > now && sub?.plan === plan.id)
    const base = stillActive ? prevEnd : now
    const end = new Date(base.getTime() + (plan.periodDays || 30) * 86400000)
    const { error: subUpdateError } = await admin
      .from('subscriptions')
      .update({
        plan: plan.id,
        status: 'active',
        provider: 'najiki',
        provider_subscription_id: payload?.tenantCode || sub?.provider_subscription_id || null,
        najiki_tenant_code: payload?.tenantCode || sub?.najiki_tenant_code || null,
        last_payment_reference: reference,
        current_period_start: stillActive ? sub.current_period_start : now.toISOString(),
        current_period_end: end.toISOString(),
        cancel_at_period_end: false,
        updated_at: now.toISOString()
      })
      .eq('id', event.subscription_id)
    if (subUpdateError) {
      // Leave the event pending so the webhook/poll can retry; never mark a
      // payment successful when the subscription itself was not updated.
      return {
        applied: false,
        reason: 'subscription_update_failed',
        error: subUpdateError.message,
        event
      }
    }
  }

  const { error: eventUpdateError } = await admin
    .from('billing_events')
    .update({ status: 'success', payload: payload || event.payload, updated_at: now.toISOString() })
    .eq('id', event.id)
  if (eventUpdateError) {
    return { applied: false, reason: 'event_update_failed', error: eventUpdateError.message, event }
  }
  return { applied: true, event }
}
