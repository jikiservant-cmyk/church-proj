import { redirect } from 'next/navigation'
import { createClient, getUser } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { isPlatformAdmin } from '@/lib/platformAdmin'
import PlatformBilling from '@/components/PlatformBilling'

export const dynamic = 'force-dynamic'

// Platform-owner billing control room. Server-side gate: signed-in platform
// admins only (platform_admins table or PLATFORM_ADMIN_EMAILS env). All
// data/actions still go through the /api/platform/billing routes, which
// re-check on every request.
export default async function PlatformBillingPage() {
  const supabase = await createClient()
  const user = await getUser(supabase)
  if (!user) redirect('/login?next=%2Fplatform%2Fbilling')

  let admin = null
  try {
    admin = createAdminClient()
  } catch (_) {}
  if (!admin || !(await isPlatformAdmin(admin, user))) redirect('/app')

  return (
    <main className="container page">
      <PlatformBilling adminEmail={user.email || ''} />
    </main>
  )
}
