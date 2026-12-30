import { NextResponse } from 'next/server'
import { authenticateRequest, ALLOWED_LANGUAGES } from '@/lib/provision'
import { WRITE_ROLES } from '@/lib/tenant'
import { rateLimit } from '@/lib/rateLimit'
import { createAdminClient } from '@/lib/supabase/admin'
import { getEffectivePlan } from '@/lib/billingServer'

export const runtime = 'nodejs'
export const maxDuration = 60

const MAX_BYTES = 25 * 1024 * 1024 // Sunbird limit

async function requireWriteMembership(supabase, userId, tenantId) {
  // A tenant context is mandatory: without one, any signed-in account could
  // spend the platform Sunbird quota. Viewers (display-only) are excluded too.
  if (!tenantId) return false
  const { data } = await supabase
    .from('tenant_members')
    .select('role')
    .eq('tenant_id', tenantId)
    .eq('user_id', userId)
    .maybeSingle()
  return Boolean(data && WRITE_ROLES.includes(data.role))
}

// POST /api/sunbird/transcribe  (multipart: audio file, language, tenantId)
// The Sunbird token never leaves the server.
export async function POST(request) {
  const token = process.env.SUNBIRD_API_TOKEN
  if (!token || token.includes('PASTE_YOUR')) {
    return NextResponse.json(
      {
        error:
          'Sunbird is not configured yet. Add SUNBIRD_API_TOKEN to .env.local (token from api.sunbird.ai), then restart the server. Manual verse search still works.'
      },
      { status: 503 }
    )
  }

  const { supabase, user } = await authenticateRequest(request)
  if (!user) {
    return NextResponse.json({ error: 'You must be signed in.' }, { status: 401 })
  }

  let form
  try {
    form = await request.formData()
  } catch {
    return NextResponse.json({ error: 'Expected an audio upload.' }, { status: 400 })
  }

  const audio = form.get('audio')
  if (!audio || typeof audio === 'string') {
    return NextResponse.json({ error: 'Missing audio file.' }, { status: 400 })
  }
  if (audio.size > MAX_BYTES) {
    return NextResponse.json({ error: 'Audio clip is too large (max 25MB).' }, { status: 413 })
  }

  const language = ALLOWED_LANGUAGES.includes(form.get('language'))
    ? form.get('language')
    : 'lug'
  const tenantId = form.get('tenantId') ? String(form.get('tenantId')) : null

  if (!(await requireWriteMembership(supabase, user.id, tenantId))) {
    return NextResponse.json(
      { error: `Your role cannot use AI transcription for this church.` },
      { status: 403 }
    )
  }

  // Subscription gate: AI auto-listen follows the church's effective plan
  // row (expired/past-due subscriptions downgrade to Free allowances).
  const { plan: effectivePlan } = await getEffectivePlan(createAdminClient(), tenantId)
  if (effectivePlan && effectivePlan.allowAutoListen === false) {
    return NextResponse.json(
      {
        error: `AI auto-listen is not included in the ${effectivePlan.name} plan. Upgrade on the Billing page to enable it.`
      },
      { status: 403 }
    )
  }

  // Per-user quota so a compromised/staff account cannot drain the platform
  // Sunbird balance in a burst. Auto dual-language worship transcription
  // peaks around 60/min, so these ceilings sit well above live use.
  const quota = rateLimit(`$sunbird-transcribe:` + user.id, 180, 60 * 1000)
  if (!quota.ok) {
    return NextResponse.json(
      { error: 'AI usage limit reached for a minute — please wait and try again.' },
      { status: 429, headers: { 'Retry-After': String(quota.retryAfter || 60) } }
    )
  }

  const upstream = new FormData()
  upstream.append('audio', audio, audio.name || 'chunk.wav')
  upstream.append('language', language)

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 55_000)
  try {
    const res = await fetch('https://api.sunbird.ai/tasks/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: upstream,
      signal: controller.signal
    })

    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 500)
      return NextResponse.json(
        { error: `Sunbird transcription failed (${res.status}). ${detail}` },
        { status: res.status >= 500 ? 502 : res.status }
      )
    }

    const data = await res.json().catch(() => ({}))
    const text = (
      data.audio_transcription ||
      data.text ||
      (Array.isArray(data.segments)
        ? data.segments.map((s) => s.text || '').join(' ')
        : '') ||
      data.transcription ||
      ''
    ).trim()

    return NextResponse.json({ text, language })
  } catch (e) {
    if (e.name === 'AbortError') {
      return NextResponse.json({ error: 'Sunbird took too long to respond.' }, { status: 504 })
    }
    return NextResponse.json({ error: `Transcription error: ${e.message}` }, { status: 500 })
  } finally {
    clearTimeout(timeout)
  }
}
