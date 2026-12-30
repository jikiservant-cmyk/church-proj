import { headers } from 'next/headers'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import Logo from '@/components/Logo'
import TenantShell from '@/components/TenantShell'
import { createClient, getUser, getMemberships } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export default async function TenantLayout({ params, children }) {
  const { tenantSlug } = await params
  const pathname = (await headers()).get('x-pathname') || `/${tenantSlug}`

  const supabase = await createClient()
  const user = await getUser(supabase)
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(pathname)}`)
  }

  const memberships = await getMemberships(supabase, user.id)
  const membership = memberships.find((m) => m.tenant.slug === tenantSlug)

  if (!membership) {
    return (
      <div className="container" style={{ maxWidth: 760 }}>
        <header className="site-nav">
          <Logo href="/app" />
          <span className="muted small">{user.email}</span>
        </header>
        <main className="page">
          <h1>No access to “/{tenantSlug}”</h1>
          <p className="muted">
            You&apos;re signed in, but you&apos;re not a member of this church. If someone invited
            you, open the invite link they sent you.
          </p>
          {memberships.length > 0 ? (
            <div className="card">
              <h3>Churches you belong to</h3>
              {memberships.map((m) => (
                <div key={m.tenant.id} className="list-row">
                  <span>
                    <strong>{m.tenant.name}</strong> <span className="badge">{m.role}</span>
                  </span>
                  <Link href={`/${m.tenant.slug}`} className="btn btn-gold btn-sm">
                    Open →
                  </Link>
                </div>
              ))}
            </div>
          ) : (
            <p>
              <Link href="/onboarding" className="btn btn-gold">
                Create your own church
              </Link>
            </p>
          )}
        </main>
      </div>
    )
  }

  // The projector Display route renders bare full-screen — no app shell.
  if (pathname.endsWith('/display')) {
    return <>{children}</>
  }

  return (
    <TenantShell
      tenant={membership.tenant}
      role={membership.role}
      userEmail={user.email}
      memberships={memberships}
    >
      {children}
    </TenantShell>
  )
}
