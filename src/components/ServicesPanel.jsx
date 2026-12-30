'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { canWrite } from '@/lib/tenant'

const TYPES = ['sunday', 'midweek', 'prayer', 'crusade', 'wedding', 'funeral', 'conference', 'service', 'other']

export default function ServicesPanel({ tenant, role, user }) {
  const supabase = useMemo(() => createClient(), [])
  const writable = canWrite(role)
  const [services, setServices] = useState([])
  const [title, setTitle] = useState('')
  const [type, setType] = useState('sunday')
  const [when, setWhen] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const { data } = await supabase
      .from('services')
      .select('*')
      .eq('tenant_id', tenant.id)
      .order('scheduled_at', { ascending: false })
      .limit(20)
    setServices(data || [])
  }, [supabase, tenant.id])

  useEffect(() => {
    load()
  }, [load])

  async function create(e) {
    e.preventDefault()
    setError('')
    const { error: insertError } = await supabase.from('services').insert({
      tenant_id: tenant.id,
      title: title.trim(),
      service_type: type,
      scheduled_at: when ? new Date(when).toISOString() : null,
      status: 'scheduled',
      created_by: user.id
    })
    if (insertError) setError(insertError.message)
    else {
      setTitle('')
      setWhen('')
      load()
    }
  }

  async function setStatus(service, status) {
    const { error: updateError } = await supabase
      .from('services')
      .update({ status })
      .eq('id', service.id)
    if (updateError) setError(updateError.message)
    else load()
  }

  async function remove(service) {
    if (!window.confirm(`Delete "${service.title}"?`)) return
    await supabase.from('services').delete().eq('id', service.id)
    load()
  }

  return (
    <section className="card">
      <h2>Services</h2>
      {error && <div className="alert alert-error">{error}</div>}
      {writable ? (
        <form onSubmit={create} className="inline-form" style={{ marginBottom: 12 }}>
          <label className="field grow" style={{ marginBottom: 0 }}>
            <span>Service title</span>
            <input className="input" required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Sunday Service" />
          </label>
          <label className="field" style={{ marginBottom: 0 }}>
            <span>Type</span>
            <select className="input" value={type} onChange={(e) => setType(e.target.value)}>
              {TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </label>
          <label className="field" style={{ marginBottom: 0 }}>
            <span>When</span>
            <input className="input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-gold btn-sm">Add service</button>
        </form>
      ) : (
        <p className="muted small">Viewers can&apos;t create services.</p>
      )}

      {services.length === 0 && <p className="muted">No services yet.</p>}
      {services.map((s) => (
        <div key={s.id} className="list-row">
          <div>
            <strong>{s.title}</strong>
            <span className={`badge ${s.status === 'live' ? 'badge-red' : s.status === 'ended' ? '' : 'badge-blue'}`}>
              {s.status}
            </span>
            <div className="muted small">
              {s.service_type}
              {s.scheduled_at ? ` · ${new Date(s.scheduled_at).toLocaleString()}` : ''}
            </div>
          </div>
          {writable && (
            <div className="row-actions">
              {s.status !== 'live' && (
                <button type="button" className="btn btn-gold btn-sm" onClick={() => setStatus(s, 'live')}>
                  Go live
                </button>
              )}
              {s.status === 'live' && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStatus(s, 'ended')}>
                  End service
                </button>
              )}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(s)}>
                Delete
              </button>
            </div>
          )}
        </div>
      ))}
    </section>
  )
}
