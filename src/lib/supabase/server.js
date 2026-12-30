import { createServerClient } from '@supabase/ssr'
import { cookies, headers } from 'next/headers'

export const SCHEMA = 'projection'

// Cookie-based Supabase client for Server Components, Server Actions and
// Route Handlers. RLS applies with the signed-in user's JWT.
export async function createClient() {
  const cookieStore = await cookies()
  const hdrs = await headers()
  const host = hdrs.get('host') || ''
  const isLocalHost =
    host.startsWith('localhost') || host.startsWith('127.0.0.1') || host.startsWith('[::1]')
  const secure = !isLocalHost

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      db: { schema: SCHEMA },
      cookieOptions: {
        path: '/',
        sameSite: 'lax',
        httpOnly: true,
        secure,
        maxAge: 7 * 24 * 60 * 60
      },
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch {
            // Called from a Server Component — session refresh happens in
            // middleware, so this can be safely ignored.
          }
        }
      }
    }
  )
}

export async function getUser(supabase) {
  const { data } = await supabase.auth.getUser()
  return data?.user ?? null
}

// All churches (tenants) the user belongs to, with their role in each.
export async function getMemberships(supabase, userId) {
  const { data, error } = await supabase
    .from('tenant_members')
    .select('role, joined_at, tenant_id, tenants:tenant_id (*)')
    .eq('user_id', userId)
    .order('joined_at', { ascending: true })
  if (error) return []
  return (data || []).map((m) => ({
    tenant: m.tenants,
    role: m.role,
    joined_at: m.joined_at,
    tenant_id: m.tenant_id
  })).filter((m) => m.tenant)
}

export async function getMembershipForSlug(supabase, userId, slug) {
  const memberships = await getMemberships(supabase, userId)
  return memberships.find((m) => m.tenant.slug === slug) || null
}

// For tenant pages: signed-in user + membership are mandatory.
// Redirects to /login (no session) or /app (not a member of this church).
export async function requireTenant(slug) {
  const { redirect } = await import('next/navigation')
  const supabase = await createClient()
  const user = await getUser(supabase)
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(`/${slug}`)}`)
  }
  const membership = await getMembershipForSlug(supabase, user.id, slug)
  if (!membership) {
    redirect('/app')
  }
  return {
    supabase,
    user,
    membership,
    tenant: membership.tenant,
    role: membership.role
  }
}
