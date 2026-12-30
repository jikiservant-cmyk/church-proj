'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { passwordError } from '@/lib/passwordPolicy'
import GoogleAuthButton from '@/components/GoogleAuthButton'

export default function SignupForm() {
  const router = useRouter()
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  async function onSubmit(e) {
    e.preventDefault()
    setError('')
    setNotice('')
    if (password !== confirm) {
      setError('Passwords do not match.')
      return
    }
    const pwError = passwordError(password)
    if (pwError) {
      setError(pwError)
      return
    }
    setBusy(true)
    try {
      // Server-side signup: public Auth API signups are disabled, and this
      // endpoint enforces the password policy + rate limits before creating
      // the account (and sets session cookies if it can sign in at once).
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ email, password, fullName })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `Could not create account (${res.status})`)
      if (data.requiresEmailConfirmation) {
        setNotice('Account created. Check your email and confirm your address, then sign in.')
        setBusy(false)
        return
      }
      router.push('/app')
      router.refresh()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit}>
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-info">{notice}</div>}
      <label className="field">
        <span>Full name</span>
        <input
          className="input"
          type="text"
          autoComplete="name"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder="e.g. Grace Nakato"
        />
      </label>
      <label className="field">
        <span>Email</span>
        <input
          className="input"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@church.org"
        />
      </label>
      <div className="form-row">
        <label className="field">
          <span>Password</span>
          <input
            className="input"
            type="password"
            required
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="12+ characters (letters + numbers)"
          />
        </label>
        <label className="field">
          <span>Confirm password</span>
          <input
            className="input"
            type="password"
            required
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </label>
      </div>
      <button type="submit" className="btn btn-gold" disabled={busy} style={{ width: '100%' }}>
        {busy ? 'Creating account…' : 'Create account'}
      </button>
      <div className="auth-divider" aria-hidden="true"><span>or</span></div>
      <GoogleAuthButton nextPath="/app" label="Sign up with Google" onError={setError} />
      <p className="muted small" style={{ marginTop: 16 }}>
        Already have an account? <Link href="/login">Sign in</Link>
      </p>
    </form>
  )
}
