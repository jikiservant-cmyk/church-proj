import { NextResponse } from 'next/server'
import { authenticateRequest } from '@/lib/provision'
import { createAdminClient } from '@/lib/supabase/admin'
import { ADMIN_ROLES } from '@/lib/tenant'
import { getNajikiPayment, najikiConfigured } from '@/lib/najiki'
import { applyPaymentOutcome } from '@/lib/billingServer'

export const runtime = 'nodejs'

// GET /api/billing/status?tenantId=&reference=
// Polling fallback for the webhook: asks najiki for the payment state and
// applies the outcome idempotently (same code path as the webhook).
export async function GET(request) {
  const url = new URL(request.url)
  const tenantId = url.searchParams.get('tenantId')
  const reference = url.searchParams.get('reference')
  if (!tenantId || !reference) {
    return NextResponse.json({ error: 'tenantId and reference are required.' }, { status: 400 })
  }

  const { supabase, user } = await authenticateRequest(request)
  if (!user) return NextResponse.json({ error: 'You must be signed in.' }, { status: 401 })

  const { data: member } = await supabase
    .from('tenant_members')
    .select('role')
    .eq('tenant_id', tenantId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!member || !ADMIN_ROLES.includes(member.role)) {
    return NextResponse.json({ error: 'Billing is limited to church owners/admins.' }, { status: 403 })
  }

  const admin = createAdminClient()
  let { data: event } = await admin
    .from('billing_events')
    .select('*')
    .eq('najiki_reference', reference)
    .maybeSingle()
  if (!event || event.tenant_id !== tenantId) {
    return NextResponse.json({ error: 'Unknown payment reference for this church.' }, { status: 404 })
  }

  if (event.status === 'pending' && najikiConfigured()) {
    try {
      const { status: gwStatus, data } = await getNajikiPayment(reference)
      if (gwStatus === 200 && data?.status) {
        await applyPaymentOutcome(admin, { reference, outcome: data.status, payload: data })
        const { data: fresh } = await admin
          .from('billing_events')
          .select('*')
          .eq('id', event.id)
          .maybeSingle()
        if (fresh) event = fresh
      }
    } catch (_) {
      // Gateway hiccup — fall through and report the local event state.
    }
  }

  const { data: subscription } = await admin
    .from('subscriptions')
    .select('*')
    .eq('tenant_id', tenantId)
    .maybeSingle()

  return NextResponse.json({ reference, status: event.status, plan: event.plan, subscription })
}
