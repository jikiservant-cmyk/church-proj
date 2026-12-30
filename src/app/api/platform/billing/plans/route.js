import { NextResponse } from 'next/server'
import { requirePlatformAdmin } from '@/lib/platformAdmin'

export const runtime = 'nodejs'

// POST /api/platform/billing/plans — create or edit one billing_plans row.
// This is the "subscription laws" editor: price, period, display limit and
// auto-listen inclusion take effect immediately everywhere (checkout reads
// the DB price, the displays trigger reads max_displays, the transcribe
// route reads allow_auto_listen). Platform admins only.
export async function POST(request) {
  const { admin, error } = await requirePlatformAdmin(request)
  if (error) return NextResponse.json({ error: error.message }, { status: error.status })

  let body
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const b = body || {}

  const planId = String(b.planId || '').trim().toLowerCase()
  if (!/^[a-z][a-z0-9_-]{1,39}$/.test(planId)) {
    return NextResponse.json(
      { error: 'Plan ID must start with a letter and contain only lowercase letters, digits, - or _ (2-40 chars).' },
      { status: 400 }
    )
  }
  const name = String(b.name || '').trim().slice(0, 80)
  if (!name) return NextResponse.json({ error: 'Plan name is required.' }, { status: 400 })

  const amountMajor = Number(b.amountMajor)
  if (!Number.isFinite(amountMajor) || amountMajor < 0) {
    return NextResponse.json({ error: 'Price must be 0 or more.' }, { status: 400 })
  }
  const currency = String(b.currency || 'UGX').trim().toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) {
    return NextResponse.json({ error: 'Currency must be a 3-letter code (e.g. UGX).' }, { status: 400 })
  }
  const periodDays = Math.trunc(Number(b.periodDays))
  if (!Number.isFinite(periodDays) || periodDays < 0 || periodDays > 3650) {
    return NextResponse.json({ error: 'Period days must be 0-3650.' }, { status: 400 })
  }
  let maxDisplays = null
  if (b.maxDisplays !== null && b.maxDisplays !== undefined && String(b.maxDisplays).trim() !== '') {
    maxDisplays = Math.trunc(Number(b.maxDisplays))
    if (!Number.isFinite(maxDisplays) || maxDisplays < 0) {
      return NextResponse.json({ error: 'Max displays must be blank (unlimited) or 0 or more.' }, { status: 400 })
    }
  }
  const sortOrder = Math.trunc(Number(b.sortOrder || 0))
  if (!Number.isFinite(sortOrder)) {
    return NextResponse.json({ error: 'Sort order must be a number.' }, { status: 400 })
  }

  const row = {
    plan_id: planId,
    name,
    amount_major: amountMajor,
    currency,
    period_days: periodDays,
    max_displays: maxDisplays,
    allow_auto_listen: b.allowAutoListen !== false,
    blurb: String(b.blurb || '').trim().slice(0, 300),
    sort_order: sortOrder,
    is_active: b.isActive !== false,
    updated_at: new Date().toISOString()
  }

  try {
    const { data, error: upsertError } = await admin
      .from('billing_plans')
      .upsert(row, { onConflict: 'plan_id' })
      .select('*')
      .maybeSingle()
    if (upsertError) throw upsertError
    return NextResponse.json({
      ok: true,
      plan: {
        id: data.plan_id,
        name: data.name,
        amountMajor: Number(data.amount_major || 0),
        currency: data.currency,
        periodDays: Number(data.period_days || 0),
        maxDisplays: data.max_displays == null ? null : Number(data.max_displays),
        allowAutoListen: data.allow_auto_listen !== false,
        blurb: data.blurb || '',
        sortOrder: Number(data.sort_order || 0),
        isActive: data.is_active !== false
      }
    })
  } catch (e) {
    console.error('platform plan save failed', e)
    return NextResponse.json({ error: 'Could not save the plan.' }, { status: 500 })
  }
}
