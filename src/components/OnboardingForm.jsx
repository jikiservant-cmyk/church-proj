'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { slugify } from '@/lib/tenant'

const LANGUAGES = [
  ['lug', 'Luganda'],
  ['eng', 'English'],
  ['sw', 'Kiswahili'],
  ['run', 'Runyankole'],
  ['nyn', 'Runyoro'],
  ['ach', 'Acholi'],
  ['teo', 'Teso'],
  ['lgg', 'Lugbara']
]

const TIMEZONES = ['Africa/Kampala', 'Africa/Nairobi', 'Africa/Dar_es_Salaam', 'Africa/Kigali', 'Africa/Juba', 'Europe/London', 'America/New_York']

export default function OnboardingForm() {
  const router = useRouter()
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [slugTouched, setSlugTouched] = useState(false)
  const [timezone, setTimezone] = useState('Africa/Kampala')
  const [defaultLanguage, setDefaultLanguage] = useState('lug')
  const [secondaryLanguage, setSecondaryLanguage] = useState('eng')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function onNameChange(value) {
    setName(value)
    if (!slugTouched) setSlug(slugify(value))
  }

  async function onSubmit(e) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/tenants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, slug, timezone, defaultLanguage, secondaryLanguage })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || `Setup failed (${res.status})`)
        setBusy(false)
        return
      }
      router.push(`/${data.tenant.slug}`)
      router.refresh()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit}>
      {error && <div className="alert alert-error">{error}</div>}
      <label className="field">
        <span>Church name</span>
        <input
          className="input"
          required
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder="e.g. Grace Church Kampala"
        />
      </label>
      <label className="field">
        <span>Church URL (slug)</span>
        <input
          className="input"
          required
          value={slug}
          onChange={(e) => {
            setSlugTouched(true)
            setSlug(e.target.value)
          }}
          placeholder="grace-church-kampala"
        />
        <span className="muted small" style={{ textTransform: 'none' }}>
          Your church lives at /{slug || 'your-church'}/ — lowercase letters, numbers and hyphens.
        </span>
      </label>
      <div className="form-row">
        <label className="field">
          <span>Timezone</span>
          <select className="input" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {TIMEZONES.map((tz) => (
              <option key={tz} value={tz}>{tz}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Service language</span>
          <select className="input" value={defaultLanguage} onChange={(e) => setDefaultLanguage(e.target.value)}>
            {LANGUAGES.map(([code, label]) => (
              <option key={code} value={code}>{label}</option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        <span>Second language on screen</span>
        <select className="input" value={secondaryLanguage} onChange={(e) => setSecondaryLanguage(e.target.value)}>
          {LANGUAGES.map(([code, label]) => (
            <option key={code} value={code}>{label}</option>
          ))}
        </select>
      </label>
      <button type="submit" className="btn btn-gold" disabled={busy}>
        {busy ? 'Setting up your church…' : 'Create my church'}
      </button>
    </form>
  )
}
