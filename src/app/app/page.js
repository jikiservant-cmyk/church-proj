import Link from 'next/link'
import { redirect } from 'next/navigation'
import Logo from '@/components/Logo'
import { createClient, getUser, getMemberships } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

// /app — route the signed-in user to their church workspace.
export default async function AppIndexPage() {
  const supabase = await createClient()
  const user = await getUser(supabase)
  if (!user) redirect('/login?next=%2Fapp')

  const memberships = await getMemberships(supabase, user.id)

  if (memberships.length === 0) redirect('/onboarding')
  if (memberships.length === 1) redirect(`/${memberships[0].tenant.slug}`)

  return (
    <div className="container" style={{ maxWidth: 760 }}>
      <header className="site-nav">
        <Logo href="/app" />
        <span className="muted small">{user.email}</span>
      </header>
      <main className="page">
        <h1>Choose a church</h1>
        <p className="muted">You belong to {memberships.length} churches. Pick one to open:</p>
        {memberships.map((m) => (
          <div key={m.tenant.id} className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div>
              <strong style={{ fontSize: 18 }}>{m.tenant.name}</strong>
              <span className="badge badge-gold">{m.role}</span>
              <div className="muted small">/{m.tenant.slug}</div>
            </div>
            <Link href={`/${m.tenant.slug}`} className="btn btn-gold">
              Open →
            </Link>
          </div>
        ))}
        <Link href="/onboarding" className="btn btn-ghost">
          + Create another church
        </Link>
      </main>
    </div>
  )
}
