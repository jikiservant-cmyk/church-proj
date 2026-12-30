import { redirect } from 'next/navigation'
import Logo from '@/components/Logo'
import JoinChurch from '@/components/JoinChurch'
import { createClient, getUser } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export default async function JoinPage({ params }) {
  const { token } = await params

  const supabase = await createClient()
  const user = await getUser(supabase)
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(`/join/${token}`)}`)
  }

  return (
    <div className="container">
      <header className="site-nav">
        <Logo href="/app" />
        <span className="muted small">{user.email}</span>
      </header>
      <main className="auth-wrap">
        <div className="card auth-card">
          <h1>You&apos;re invited</h1>
          <p className="muted">Join a church team on Church Projection.</p>
          <JoinChurch token={token} />
        </div>
      </main>
    </div>
  )
}
