import { createClient as createSupabaseClient } from '@supabase/supabase-js'

export const SCHEMA = 'projection'

// SERVER ONLY. Bypasses RLS with the service_role key — used exclusively in
// Route Handlers for tenant provisioning and invitation acceptance, after
// the caller's session and permissions have been verified server-side.
// Never import this from a Client Component.
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const secret =
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !secret) {
    throw new Error(
      'SUPABASE_SECRET_KEY is not configured on the server (.env.local).'
    )
  }

  return createSupabaseClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
    db: { schema: SCHEMA }
  })
}
