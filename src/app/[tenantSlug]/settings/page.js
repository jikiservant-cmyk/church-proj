import SettingsPanel from '@/components/SettingsPanel'
import { requireTenant } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export default async function SettingsPage({ params }) {
  const { tenantSlug } = await params
  const { user, tenant, role } = await requireTenant(tenantSlug)
  return (
    <SettingsPanel
      tenant={tenant}
      role={role}
      user={{ id: user.id, email: user.email }}
    />
  )
}
