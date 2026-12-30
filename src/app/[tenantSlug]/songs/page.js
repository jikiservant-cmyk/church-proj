import SongsPanel from '@/components/SongsPanel'
import { requireTenant } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export default async function SongsPage({ params }) {
  const { tenantSlug } = await params
  const { user, tenant, role } = await requireTenant(tenantSlug)
  return (
    <SongsPanel
      tenant={tenant}
      role={role}
      user={{ id: user.id, email: user.email }}
    />
  )
}
