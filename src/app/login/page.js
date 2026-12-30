import { redirect } from 'next/navigation'
import Link from 'next/link'
import Logo from '@/components/Logo'
import LoginForm from '@/components/LoginForm'
import { createClient, getUser } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

function safeNextPath(raw) {
  try {
    const url = new URL(String(raw || '/app'), 'http://local.invalid')
    if (url.origin !== 'http://local.invalid') return '/app'
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return '/app'
  }
}

export default async function LoginPage({ searchParams }) {
  const params = await searchParams
  const nextPath = safeNextPath(params?.next)
  const authError = params?.error === 'google'

  const supabase = await createClient()
  const user = await getUser(supabase)
  if (user) redirect(nextPath)

  return (
    <div className="login-page">
      <main className="login-card" aria-labelledby="login-title">
        <div className="login-logo">
          <Logo href="/login" />
        </div>

        <h1 id="login-title" className="login-title">Sign in</h1>

        {authError && (
          <div className="alert alert-error login-alert">
            Google sign-in didn’t finish. Please try again, or use your email and password.
          </div>
        )}

        <LoginForm nextPath={nextPath} />

        <p className="login-note">
          New here? <Link href="/signup">Sign up</Link>
        </p>
      </main>
    </div>
  )
}
