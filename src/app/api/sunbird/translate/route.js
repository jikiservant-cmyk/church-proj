import { NextResponse } from 'next/server'
import { authenticateRequest, ALLOWED_LANGUAGES } from '@/lib/provision'
import { WRITE_ROLES } from '@/lib/tenant'
import { rateLimit } from '@/lib/rateLimit'

export const runtime = 'nodejs'
export const maxDuration = 60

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

// POST /api/sunbird/translate { text, sourceLanguage, targetLanguage, tenantId }
export async function POST(request) {
  const token = process.env.SUNBIRD_API_TOKEN
  if (!token || token.includes('PASTE_YOUR')) {
    return NextResponse.json(
      {
        error:
          'Sunbird is not configured yet. Add SUNBIRD_API_TOKEN to .env.local, then restart the server.'
      },
      { status: 503 }
    )
  }

  const { supabase, user } = await authenticateRequest(request)
  if (!user) {
    return NextResponse.json({ error: 'You must be signed in.' }, { status: 401 })
  }

  let body
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const text = String(body.text || '').trim()
  if (!text) {
    return NextResponse.json({ error: 'Nothing to translate.' }, { status: 400 })
  }
  if (text.length > 5000) {
    return NextResponse.json({ error: 'Text is too long to translate at once.' }, { status: 413 })
  }

  const source = ALLOWED_LANGUAGES.includes(body.sourceLanguage || body.source_language)
    ? body.sourceLanguage || body.source_language
    : 'lug'
  const target = ALLOWED_LANGUAGES.includes(body.targetLanguage || body.target_language)
    ? body.targetLanguage || body.target_language
    : 'eng'

  const tenantId = body.tenantId ? String(body.tenantId) : null
  if (!(await requireWriteMembership(supabase, user.id, tenantId))) {
    return NextResponse.json(
      { error: `Your role cannot use AI translation for this church.` },
      { status: 403 }
    )
  }

  // Per-user quota so a compromised/staff account cannot drain the platform
  // Sunbird balance in a burst. Auto dual-language worship transcription
  // peaks around 60/min, so these ceilings sit well above live use.
  const quota = rateLimit(`$sunbird-translate:` + user.id, 120, 60 * 1000)
  if (!quota.ok) {
    return NextResponse.json(
      { error: 'AI usage limit reached for a minute — please wait and try again.' },
      { status: 429, headers: { 'Retry-After': String(quota.retryAfter || 60) } }
    )
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 55_000)
  try {
    // Current endpoint (the old /tasks/nllb_translate now returns 405).
    const res = await fetch('https://api.sunbird.ai/tasks/translate', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        text,
        source_language: source,
        target_language: target
      }),
      signal: controller.signal
    })

    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 500)
      return NextResponse.json(
        { error: `Sunbird translation failed (${res.status}). ${detail}` },
        { status: res.status >= 500 ? 502 : res.status }
      )
    }

    const data = await res.json().catch(() => ({}))
    const translation = String(
      data.output?.translated_text ||
        data.translated_text ||
        data.translation ||
        (typeof data.text === 'string' ? data.text : '') ||
        (typeof data.output === 'string' ? data.output : '') ||
        ''
    ).trim()

    return NextResponse.json({ translation, sourceLanguage: source, targetLanguage: target })
  } catch (e) {
    if (e.name === 'AbortError') {
      return NextResponse.json({ error: 'Sunbird took too long to respond.' }, { status: 504 })
    }
    return NextResponse.json({ error: `Translation error: ${e.message}` }, { status: 500 })
  } finally {
    clearTimeout(timeout)
  }
}
