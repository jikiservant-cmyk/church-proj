import BillingPanel from '@/components/BillingPanel'
import { requireTenant } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export default async function BillingPage({ params }) {
  const { tenantSlug } = await params
  const { user, tenant, role } = await requireTenant(tenantSlug)
  return (
    <BillingPanel
      tenant={tenant}
      role={role}
      user={{ id: user.id, email: user.email }}
    />
  )
}
