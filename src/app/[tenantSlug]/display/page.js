import DisplayScreen from '@/components/DisplayScreen'
import { requireTenant } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export default async function DisplayPage({ params, searchParams }) {
  const { tenantSlug } = await params
  const sp = await searchParams
  const { tenant } = await requireTenant(tenantSlug)
  return (
    <DisplayScreen
      tenant={tenant}
      initialDisplayId={typeof sp?.displayId === 'string' ? sp.displayId : ''}
    />
  )
}
