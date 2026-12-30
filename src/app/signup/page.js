import { redirect } from 'next/navigation'
import Logo from '@/components/Logo'
import SignupForm from '@/components/SignupForm'
import { createClient, getUser } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export default async function SignupPage() {
  const supabase = await createClient()
  const user = await getUser(supabase)
  if (user) redirect('/app')

  return (
    <div className="container">
      <header className="site-nav">
        <Logo />
      </header>
      <main className="auth-wrap">
        <div className="card auth-card">
          <h1>Create your account</h1>
          <p className="muted">
            One account can run many churches. After signup you&apos;ll set up your first church
            and become its owner.
          </p>
          <SignupForm />
        </div>
      </main>
    </div>
  )
}
