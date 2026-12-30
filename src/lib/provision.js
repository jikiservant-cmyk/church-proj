import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { createClient as createCookieClient } from '@/lib/supabase/server'

// SERVER-ONLY helpers (used by Admin-client route handlers in /api/*).
// Do not import from Client Components.

export async function ensureProfile(admin, user) {
  const fullName =
    user.user_metadata?.full_name ||
    user.user_metadata?.name ||
    (user.email ? user.email.split('@')[0] : null)

  const { error } = await admin
    .from('profiles')
    .upsert(
      {
        id: user.id,
        email: user.email || null,
        full_name: fullName
      },
      { onConflict: 'id' }
    )
  if (error) throw error
}

export const ALLOWED_LANGUAGES = ['lug', 'eng', 'sw', 'run', 'nyn', 'ach', 'teo', 'lgg']

// Authenticate an API request:
// 1) `Authorization: Bearer <user JWT>` (desktop/mobile/API clients), else
// 2) the Supabase cookie session (browser app).
// Returns { supabase, user } where supabase runs with the user's JWT so RLS applies.
export async function authenticateRequest(request) {
  const header =
    request.headers.get('authorization') || request.headers.get('Authorization')
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : ''

  if (token && !token.startsWith('sb_publishable_')) {
    const client = createSupabaseClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      {
        db: { schema: 'projection' },
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false }
      }
    )
    const { data, error } = await client.auth.getUser(token)
    if (!error && data?.user) {
      return { supabase: client, user: data.user }
    }
    // Invalid/expired bearer token — fall through to cookie session.
  }

  const supabase = await createCookieClient()
  const { data } = await supabase.auth.getUser()
  return { supabase, user: data?.user ?? null }
}
