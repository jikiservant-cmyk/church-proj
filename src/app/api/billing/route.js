import { NextResponse } from 'next/server'
import { authenticateRequest } from '@/lib/provision'
import { createAdminClient } from '@/lib/supabase/admin'
import { ADMIN_ROLES } from '@/lib/tenant'
import { najikiConfigured } from '@/lib/najiki'
import { ensureSubscription, listDbPlans } from '@/lib/billingServer'

export const runtime = 'nodejs'

// GET /api/billing?tenantId= — subscription + recent payments + plan catalogue
// + whether the gateway is connected, for the Billing page. Owner/admin only.
export async function GET(request) {
  const tenantId = new URL(request.url).searchParams.get('tenantId')
  if (!tenantId) {
    return NextResponse.json({ error: 'tenantId is required.' }, { status: 400 })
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
  const subscription = await ensureSubscription(admin, tenantId)
  const { data: events } = await admin
    .from('billing_events')
    .select('id, najiki_reference, plan, status, amount_minor, currency, created_at')
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .limit(10)

  return NextResponse.json({
    subscription,
    events: events || [],
    configured: najikiConfigured(),
    plans: await listDbPlans(admin)
  })
}
