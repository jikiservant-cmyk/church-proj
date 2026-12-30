'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import Logo from './Logo'
import { createClient } from '@/lib/supabase/client'
import { ROLE_LABELS } from '@/lib/tenant'

export default function TenantShell({ tenant, role, userEmail, memberships = [], children }) {
  const pathname = usePathname()
  const router = useRouter()
  const base = `/${tenant.slug}`

  const nav = [
    { href: base, label: 'Overview', exact: true },
    { href: `${base}/control`, label: 'Control' },
    { href: `${base}/display`, label: 'Display' },
    { href: `${base}/songs`, label: 'Songs' },
    { href: `${base}/billing`, label: 'Billing' },
    { href: `${base}/settings`, label: 'Settings' }
  ]

  async function signOut() {
    const supabase = createClient()
    await supabase.auth.signOut()
    router.push('/login')
    router.refresh()
  }

  return (
    <div className="shell">
      <header className="shell-top">
        <div className="container shell-top-inner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
            <Logo href="/app" />
            <nav className="shell-nav" aria-label="Church">
              {nav.map((item) => {
                const active = item.exact ? pathname === item.href : pathname.startsWith(item.href)
                return (
                  <Link key={item.href} href={item.href} className={active ? 'active' : ''}>
                    {item.label}
                  </Link>
                )
              })}
            </nav>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {memberships.length > 1 && (
              <select
                className="input"
                style={{ width: 'auto', padding: '7px 10px', fontSize: 13 }}
                value={tenant.slug}
                onChange={(e) => router.push(`/${e.target.value}`)}
                aria-label="Switch church"
              >
                {memberships.map((m) => (
                  <option key={m.tenant.id} value={m.tenant.slug}>
                    {m.tenant.name}
                  </option>
                ))}
              </select>
            )}
            <span className="badge badge-gold" title={`Your role: ${ROLE_LABELS[role] || role}`}>
              {ROLE_LABELS[role] || role}
            </span>
            <span className="user-chip">{userEmail}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={signOut}>
              Sign out
            </button>
          </div>
        </div>
        <div className="console-menubar">
          <div className="container console-menubar-inner">
            <Link href={`${base}/control#reference-panel`}>📖 Reference</Link>
            <Link href={`${base}/control#theme-deck`}>🎨 Themes</Link>
            <Link href={`${base}/control#browser-panel`}>🔍 Browser</Link>
            <Link href={`${base}/songs`}>🎶 Songs</Link>
            <Link href={`${base}/settings`}>⚙ Options · Configure</Link>
            <span style={{ marginLeft: 'auto' }} className="muted">
              {(tenant.default_language || 'lug').toUpperCase()}
              {tenant.secondary_language ? ` + ${tenant.secondary_language.toUpperCase()}` : ''} · /
              {tenant.slug}
            </span>
          </div>
        </div>
      </header>

      <main className="shell-main">
        <div className="container">{children}</div>
      </main>

      <footer className="shell-foot">
        <div className="container">
          {tenant.name} · <span className="muted">/{tenant.slug}</span> · Next.js + Supabase
          <span className="muted"> (projection schema)</span>
        </div>
      </footer>
    </div>
  )
}
