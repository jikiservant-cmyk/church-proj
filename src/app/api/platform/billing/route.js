import { NextResponse } from 'next/server'
import { requirePlatformAdmin } from '@/lib/platformAdmin'

export const runtime = 'nodejs'

// GET /api/platform/billing — platform-operator view: full plan catalogue
// (including inactive plans) + every church's subscription/effective plan.
export async function GET(request) {
  const { admin, error } = await requirePlatformAdmin(request)
  if (error) return NextResponse.json({ error: error.message }, { status: error.status })

  try {
    const { data: planRows, error: planError } = await admin
      .from('billing_plans')
      .select('*')
      .order('sort_order', { ascending: true })
    if (planError) throw planError

    const plans = (planRows || []).map((row) => ({
      id: row.plan_id,
      name: row.name,
      amountMajor: Number(row.amount_major || 0),
      currency: row.currency || 'UGX',
      periodDays: Number(row.period_days || 0),
      maxDisplays: row.max_displays == null ? null : Number(row.max_displays),
      allowAutoListen: row.allow_auto_listen !== false,
      blurb: row.blurb || '',
      sortOrder: Number(row.sort_order || 0),
      isActive: row.is_active !== false
    }))

    const [{ data: tenants }, { data: subs }] = await Promise.all([
      admin.from('tenants').select('id, name, slug').order('name').limit(200),
      admin.from('subscriptions').select('tenant_id, plan, status, current_period_end, provider')
    ])
    const subByTenant = new Map((subs || []).map((s) => [s.tenant_id, s]))
    const now = new Date()
    const churches = (tenants || []).map((t) => {
      const sub = subByTenant.get(t.id) || null
      const valid =
        sub &&
        ['active', 'trialing'].includes(sub.status) &&
        (!sub.current_period_end || new Date(sub.current_period_end) > now)
      return {
        tenantId: t.id,
        name: t.name,
        slug: t.slug,
        plan: sub ? sub.plan : null,
        status: sub ? sub.status : null,
        periodEnd: sub ? sub.current_period_end : null,
        provider: sub ? sub.provider : null,
        effectivePlan: valid ? sub.plan : 'free'
      }
    })

    return NextResponse.json({ plans, churches })
  } catch (e) {
    console.error('platform billing GET failed', e)
    return NextResponse.json({ error: 'Could not load platform billing data.' }, { status: 500 })
  }
}
