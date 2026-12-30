'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import GoogleAuthButton from '@/components/GoogleAuthButton'

function friendlyError(message) {
  const m = String(message || '')
  if (/invalid login credentials/i.test(m)) {
    return 'Hmm, that email and password didn’t match. Check them over and have another go.'
  }
  if (/email not confirmed/i.test(m)) {
    return 'Your email isn’t confirmed yet — please check your inbox, then sign in again.'
  }
  if (/rate limit|too many/i.test(m)) {
    return 'Too many tries just now — take a breath and try again in a minute.'
  }
  return m
}

export default function LoginForm({ nextPath = '/app' }) {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function onSubmit(e) {
    e.preventDefault()
    setError('')
    setBusy(true)
    const supabase = createClient()

    const { data, error: signInError } = await supabase.auth.signInWithPassword({ email, password })
    if (signInError) {
      setError(friendlyError(signInError.message))
      setBusy(false)
      return
    }

    // Make sure a profile row exists (created lazily on first sign-in).
    if (data.user) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('id')
        .eq('id', data.user.id)
        .maybeSingle()
      if (!profile) {
        await supabase.from('profiles').insert({
          id: data.user.id,
          email: data.user.email,
          full_name: data.user.user_metadata?.full_name || null
        })
      }
    }

    router.push(nextPath || '/app')
    router.refresh()
  }

  return (
    <form onSubmit={onSubmit}>
      {error && <div className="alert alert-error">{error}</div>}
      <label className="field">
        <span>Email</span>
        <input
          className="input"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@yourchurch.org"
        />
      </label>
      <label className="field">
        <span className="field-head">
          Password
          <button
            type="button"
            className="pw-toggle"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
          >
            {showPassword ? 'Hide' : 'Show'}
          </button>
        </span>
        <input
          className="input"
          type={showPassword ? 'text' : 'password'}
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="••••••••"
        />
      </label>
      <button type="submit" className="btn btn-gold" disabled={busy} style={{ width: '100%' }}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
      <div className="auth-divider" aria-hidden="true"><span>or</span></div>
      <GoogleAuthButton nextPath={nextPath} onError={setError} />
    </form>
  )
}
