import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { authenticateRequest } from '@/lib/provision'
import { WRITE_ROLES } from '@/lib/tenant'
import { sanitizeChurchPrefs, normalizeChurchPrefs } from '@/lib/churchPrefs'

export const runtime = 'nodejs'

// POST /api/tenants/prefs — save per-church preferences (mic languages,
// projector theme, default lyric background, mic source type) into
// tenants.settings.prefs.
//
// Tenant settings are admin-only under RLS, but operators/pastors must be
// able to save their working defaults. So this route verifies the session
// and a write-role membership server-side, then merge-writes the settings
// JSON with the service client. Only whitelisted keys/values are accepted
// (sanitizeChurchPrefs); viewers/read-only members get 403.
export async function POST(request) {
  const { user } = await authenticateRequest(request)
  if (!user) {
    return NextResponse.json({ error: 'You must be signed in.' }, { status: 401 })
  }

  let body
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const tenantId = String(body?.tenantId || '').trim()
  if (!tenantId) {
    return NextResponse.json({ error: 'tenantId is required.' }, { status: 400 })
  }

  const prefs = sanitizeChurchPrefs(body?.prefs)
  if (!Object.keys(prefs).length) {
    return NextResponse.json({ error: 'No valid preferences supplied.' }, { status: 400 })
  }

  let admin
  try {
    admin = createAdminClient()
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }

  try {
    // Caller must be a write-role member of this church.
    const { data: member } = await admin
      .from('tenant_members')
      .select('role')
      .eq('tenant_id', tenantId)
      .eq('user_id', user.id)
      .maybeSingle()
    if (!member) {
      return NextResponse.json({ error: 'You are not a member of this church.' }, { status: 403 })
    }
    if (!WRITE_ROLES.includes(member.role)) {
      return NextResponse.json(
        { error: 'Your role cannot change church defaults.' },
        { status: 403 }
      )
    }

    const { data: tenant, error: readError } = await admin
      .from('tenants')
      .select('settings')
      .eq('id', tenantId)
      .maybeSingle()
    if (readError) throw readError
    if (!tenant) {
      return NextResponse.json({ error: 'Church not found.' }, { status: 404 })
    }

    const settings = tenant.settings && typeof tenant.settings === 'object' ? tenant.settings : {}
    const merged = {
      ...settings,
      prefs: { ...(settings.prefs || {}), ...prefs }
    }

    const { error: updateError } = await admin
      .from('tenants')
      .update({ settings: merged })
      .eq('id', tenantId)
    if (updateError) throw updateError

    return NextResponse.json({ ok: true, prefs: normalizeChurchPrefs(merged) })
  } catch (e) {
    console.error('tenants/prefs failed', e)
    return NextResponse.json({ error: 'Could not save church preferences.' }, { status: 500 })
  }
}
