import { createBrowserClient } from '@supabase/ssr'

export const SCHEMA = 'projection'

// Route the browser client's auth-cookie storage through our same-origin
// endpoint so the Supabase session cookies are set/read server-side with
// httpOnly=true (document.cookie can never create an httpOnly cookie).
// Server Components, middleware and API routes read the same cookies
// directly. In non-browser (prerender) runtimes this is a no-op, matching
// @supabase/ssr's default behaviour there.
function authCookiesAdapter() {
  return {
    async getAll() {
      if (typeof window === 'undefined') return []
      try {
        const res = await fetch('/api/auth/session-cookies', { credentials: 'same-origin' })
        if (!res.ok) return []
        const data = await res.json()
        return Array.isArray(data?.cookies) ? data.cookies : []
      } catch {
        return []
      }
    },
    async setAll(cookiesToSet) {
      if (typeof window === 'undefined') return
      try {
        await fetch('/api/auth/session-cookies', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cookies: cookiesToSet })
        })
      } catch {
        // Session persistence is best-effort here; the in-memory session
        // returned by the auth call still works for this page load.
      }
    }
  }
}

export function createClient() {
  const secure =
    typeof window !== 'undefined' && window.location.protocol === 'https:'
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      db: { schema: SCHEMA },
      cookies: authCookiesAdapter(),
      cookieOptions: {
        path: '/',
        sameSite: 'lax',
        httpOnly: true,
        secure,
        // Bound the lifetime of a stolen session cookie; refresh rotation
        // still keeps active users signed in within this window.
        maxAge: 7 * 24 * 60 * 60
      }
    }
  )
}
