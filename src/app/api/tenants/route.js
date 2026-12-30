import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { ensureProfile, authenticateRequest, ALLOWED_LANGUAGES } from '@/lib/provision'
import { slugify } from '@/lib/tenant'

export const runtime = 'nodejs'

// POST /api/tenants — provision a new church (tenant) for the signed-in user.
// Creates: tenant + free subscription + owner membership + default display +
// idle projection state. Uses the service-role client after verifying the
// caller's session, because the very first owner membership cannot be created
// through RLS (there is no admin yet).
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

  const name = String(body.name || '').trim()
  if (name.length < 2) {
    return NextResponse.json({ error: 'Church name is required.' }, { status: 400 })
  }

  const timezone = String(body.timezone || 'Africa/Kampala').trim() || 'Africa/Kampala'
  const defaultLanguage = ALLOWED_LANGUAGES.includes(body.defaultLanguage)
    ? body.defaultLanguage
    : 'lug'
  const secondaryLanguage = ALLOWED_LANGUAGES.includes(body.secondaryLanguage)
    ? body.secondaryLanguage
    : 'eng'

  let admin
  try {
    admin = createAdminClient()
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }

  let tenant = null
  try {
    await ensureProfile(admin, user)

    const baseSlug = slugify(body.slug) || slugify(name)
    if (!baseSlug) {
      return NextResponse.json(
        { error: 'Could not generate a URL from that name. Try a simpler name.' },
        { status: 400 }
      )
    }

    const RESERVED_SLUGS = [
      'login', 'signup', 'onboarding', 'app', 'join', 'api',
      'display', 'control', 'songs', 'settings', 'auth', 'platform'
    ]
    if (RESERVED_SLUGS.includes(baseSlug)) {
      return NextResponse.json(
        { error: `"${baseSlug}" is reserved by the system. Please add a word to your church name.` },
        { status: 400 }
      )
    }

    // Insert the tenant, adding a suffix if the slug is taken.
    let slug = baseSlug
    for (let attempt = 0; attempt < 6 && !tenant; attempt++) {
      const { data, error } = await admin
        .from('tenants')
        .insert({
          name,
          slug,
          timezone,
          default_language: defaultLanguage,
          secondary_language: secondaryLanguage === defaultLanguage ? null : secondaryLanguage,
          settings: { source: 'next_onboarding', created_by: user.id }
        })
        .select('*')
        .single()
      if (!error) {
        tenant = data
        break
      }
      if (error.code === '23505') {
        slug = `${baseSlug}-${Math.random().toString(36).slice(2, 7)}`
        continue
      }
      throw error
    }
    if (!tenant) throw new Error('Could not create the church URL. Please try again.')

    const fail = async (step, error) => {
      // Roll back the tenant (cascades to everything created below).
      await admin.from('tenants').delete().eq('id', tenant.id)
      throw new Error(`${step}: ${error.message}`)
    }

    const { error: subError } = await admin.from('subscriptions').insert({
      tenant_id: tenant.id,
      plan: 'free',
      status: 'active',
      provider: 'manual'
    })
    if (subError) await fail('subscription', subError)

    const { error: memberError } = await admin.from('tenant_members').insert({
      tenant_id: tenant.id,
      user_id: user.id,
      role: 'owner'
    })
    if (memberError) await fail('owner membership', memberError)

    const { data: display, error: displayError } = await admin
      .from('displays')
      .insert({
        tenant_id: tenant.id,
        name: 'Main Projector',
        location: 'Main Sanctuary',
        is_default: true
      })
      .select('*')
      .single()
    if (displayError) await fail('default display', displayError)

    const { error: stateError } = await admin.from('projection_states').insert({
      tenant_id: tenant.id,
      display_id: display.id,
      mode: 'idle',
      payload: {},
      updated_by: user.id
    })
    if (stateError) await fail('projection state', stateError)

    await admin.from('projection_history').insert({
      tenant_id: tenant.id,
      user_id: user.id,
      action: 'tenant.created',
      entity_type: 'tenant',
      entity_id: tenant.id,
      payload: { slug: tenant.slug }
    })

    return NextResponse.json({ tenant, role: 'owner' }, { status: 201 })
  } catch (e) {
    return NextResponse.json(
      { error: `Church setup failed — ${e.message}` },
      { status: 500 }
    )
  }
}
