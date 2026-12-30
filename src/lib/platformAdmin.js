// Platform-operator gate for /platform/billing and its APIs.
//
// A platform admin is either:
//  - listed in the PLATFORM_ADMIN_EMAILS env var (comma-separated, server
//    env only — the bootstrap path), or
//  - present in projection.platform_admins (service-role managed).
//
// NOTE: public.admin_profiles is deliberately NOT used here — every church
// owner gets a row there (role 'admin' for their own church app), which is
// tenant admin, not platform operator.
import { authenticateRequest } from './provision'
import { createAdminClient } from './supabase/admin'

function envAdminEmails() {
  return (process.env.PLATFORM_ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

export async function isPlatformAdmin(admin, user) {
  if (!user) return false
  if (user.email && envAdminEmails().includes(String(user.email).toLowerCase())) return true
  try {
    const { data } = await admin
      .from('platform_admins')
      .select('user_id')
      .eq('user_id', user.id)
      .maybeSingle()
    return Boolean(data)
  } catch (_) {
    return false
  }
}

// For route handlers: returns { user, admin } or { error: { message, status } }.
export async function requirePlatformAdmin(request) {
  const { user } = await authenticateRequest(request)
  if (!user) return { error: { message: 'You must be signed in.', status: 401 } }
  let admin
  try {
    admin = createAdminClient()
  } catch (e) {
    return { error: { message: e.message, status: 500 } }
  }
  if (!(await isPlatformAdmin(admin, user))) {
    return { error: { message: 'Platform admin access required.', status: 403 } }
  }
  return { user, admin }
}
