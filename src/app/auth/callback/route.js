import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { ensureProfile } from '@/lib/provision'

export const runtime = 'nodejs'

function safeNextPath(raw) {
  try {
    const url = new URL(String(raw || '/app'), 'http://local.invalid')
    if (url.origin !== 'http://local.invalid') return '/app'
    if (url.pathname.startsWith('/auth/callback')) return '/app'
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return '/app'
  }
}

// OAuth return point (Google today; other providers later if enabled).
// Exchanges the PKCE code for a session in httpOnly cookies, makes sure a
// profile row exists just like first email/password sign-in, then lands the
// person where they were headed.
export async function GET(request) {
  const url = new URL(request.url)
  const code = url.searchParams.get('code')
  const nextPath = safeNextPath(url.searchParams.get('next'))
  const failed = () => NextResponse.redirect(new URL('/login?error=google', url.origin))

  if (!code) return failed()

  const supabase = await createClient()
  const { data, error } = await supabase.auth.exchangeCodeForSession(code)
  if (error || !data?.user) return failed()

  try {
    const admin = createAdminClient()
    await ensureProfile(admin, data.user)
  } catch {
    // The session is valid; profile creation is retried lazily elsewhere.
  }

  return NextResponse.redirect(new URL(nextPath, url.origin))
}
