import ControlPanel from '@/components/ControlPanel'
import { requireTenant } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export default async function ControlPage({ params }) {
  const { tenantSlug } = await params
  const { user, tenant, role } = await requireTenant(tenantSlug)
  return (
    <ControlPanel
      tenant={tenant}
      role={role}
      user={{ id: user.id, email: user.email }}
    />
  )
}
