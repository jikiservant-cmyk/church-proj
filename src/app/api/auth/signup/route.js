import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { ensureProfile } from '@/lib/provision'
import { passwordError } from '@/lib/passwordPolicy'
import { rateLimit, clientIp } from '@/lib/rateLimit'

export const runtime = 'nodejs'

// POST /api/auth/signup { email, password, fullName }
// The ONLY public account-creation path: Supabase project signups are
// disabled, so nobody can bypass this endpoint's password policy or
// rate limits by calling the Auth API directly. Email confirmation is OFF
// (project mailer_autoconfirm=true, per owner decision), so accounts are
// created pre-confirmed via the service-role Admin API and signed in
// immediately — the browser lands in the app with session cookies.
export async function POST(request) {
  let body
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const email = String(body?.email || '').trim().toLowerCase()
  const fullName = String(body?.fullName || '').trim().slice(0, 120) || null
  const password = String(body?.password || '')

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 })
  }
  const pwError = passwordError(password)
  if (pwError) {
    return NextResponse.json({ error: pwError }, { status: 400 })
  }

  const ip = clientIp(request)
  const byEmail = rateLimit(`signup-email:${email}`, 5, 15 * 60 * 1000)
  const byIp = rateLimit(`signup-ip:${ip}`, 20, 60 * 60 * 1000)
  if (!byEmail.ok || !byIp.ok) {
    const retryAfter = Math.max(byEmail.retryAfter || 0, byIp.retryAfter || 0)
    return NextResponse.json(
      { error: 'Too many signup attempts. Please wait a moment and try again.' },
      { status: 429, headers: { 'Retry-After': String(retryAfter || 60) } }
    )
  }

  let admin
  try {
    admin = createAdminClient()
  } catch (e) {
    return NextResponse.json({ error: 'Signup is temporarily unavailable.' }, { status: 503 })
  }

  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: {
      // Lands in public.admin_profiles via the auth sync trigger.
      app_type: 'church_projection',
      role: 'admin',
      full_name: fullName
    }
  })

  if (error || !data?.user) {
    const message = String(error?.message || 'Could not create the account.')
    if (/already|registered|exists/i.test(message)) {
      return NextResponse.json(
        { error: 'An account with that email already exists. Try signing in instead.' },
        { status: 409 }
      )
    }
    return NextResponse.json({ error: message }, { status: 400 })
  }

  const userId = data.user.id

  // Sign in right away so the browser gets session cookies and can continue
  // straight to onboarding (no email confirmation step).
  try {
    const supabase = await createClient()
    const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
      email,
      password
    })
    if (!signInError && signInData?.user) {
      await ensureProfile(admin, signInData.user).catch(() => {})
      return NextResponse.json({ ok: true, userId, requiresEmailConfirmation: false }, { status: 201 })
    }
  } catch (_) {
    // Fall through to the confirmation-required response.
  }

  return NextResponse.json({ ok: true, userId, requiresEmailConfirmation: true }, { status: 201 })
}
