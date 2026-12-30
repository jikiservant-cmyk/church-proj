'use client'

import { useState } from 'react'
import Link from 'next/link'

export default function JoinChurch({ token }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null) // { slug, tenantName, role }

  async function accept() {
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/invitations/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || `Could not accept invitation (${res.status})`)
        setBusy(false)
        return
      }
      setDone(data)
    } catch (e) {
      setError(e.message)
    }
    setBusy(false)
  }

  if (done) {
    return (
      <div>
        <div className="alert alert-success">
          Welcome to <strong>{done.tenantName}</strong> as {done.role}!
        </div>
        {done.slug && (
          <Link href={`/${done.slug}`} className="btn btn-gold">
            Open your church
          </Link>
        )}
      </div>
    )
  }

  return (
    <div>
      {error && <div className="alert alert-error">{error}</div>}
      <p className="muted">
        Accept this invitation to join the church team with the role assigned to you.
        Your account will be added to that church only — other churches can&apos;t see your data.
      </p>
      <button type="button" className="btn btn-gold" onClick={accept} disabled={busy}>
        {busy ? 'Joining…' : 'Accept invitation & join church'}
      </button>
    </div>
  )
}
