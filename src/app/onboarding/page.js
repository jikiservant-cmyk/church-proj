import Link from 'next/link'
import { redirect } from 'next/navigation'
import Logo from '@/components/Logo'
import OnboardingForm from '@/components/OnboardingForm'
import { createClient, getUser, getMemberships } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export default async function OnboardingPage() {
  const supabase = await createClient()
  const user = await getUser(supabase)
  if (!user) redirect('/login?next=%2Fonboarding')

  const memberships = await getMemberships(supabase, user.id)

  return (
    <div className="container" style={{ maxWidth: 760 }}>
      <header className="site-nav">
        <Logo href="/app" />
        <span className="muted small">{user.email}</span>
      </header>
      <main className="page">
        <h1>Create a church</h1>
        <p className="muted">
          This creates a private workspace for your church — its own songs, verses, displays, team
          and subscription. You&apos;ll be the <strong>owner</strong>.
        </p>

        {memberships.length > 0 && (
          <div className="card">
            <h3>Churches you already belong to</h3>
            {memberships.map((m) => (
              <div key={m.tenant.id} className="list-row">
                <span>
                  <strong>{m.tenant.name}</strong>{' '}
                  <span className="badge">{m.role}</span>
                </span>
                <Link href={`/${m.tenant.slug}`} className="btn btn-ghost btn-sm">
                  Open →
                </Link>
              </div>
            ))}
          </div>
        )}

        <div className="card">
          <OnboardingForm />
        </div>
      </main>
    </div>
  )
}
