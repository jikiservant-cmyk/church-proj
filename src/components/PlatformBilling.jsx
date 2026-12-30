'use client'

import { useCallback, useEffect, useState } from 'react'

// Platform billing control room (platform owners only — the page and every
// API call are gated server-side by lib/platformAdmin.js).
// Edit plan "laws" (price / period / display limit / auto-listen / active),
// invent new plans, and grant/extend/suspend/reset any church's
// subscription. Everything reads from billing_plans + subscriptions at
// enforcement time, so changes apply instantly with no deploy.

function fmtDate(iso) {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    })
  } catch {
    return iso
  }
}

function draftFromPlan(p) {
  return {
    ...p,
    amountMajor: String(p.amountMajor),
    periodDays: String(p.periodDays),
    maxDisplays: p.maxDisplays == null ? '' : String(p.maxDisplays),
    sortOrder: String(p.sortOrder)
  }
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body)
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`)
  return json
}

export default function PlatformBilling({ adminEmail }) {
  const [plans, setPlans] = useState([])
  const [churches, setChurches] = useState([])
  const [drafts, setDrafts] = useState({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const [search, setSearch] = useState('')
  // Per-church action state
  const [grantPlan, setGrantPlan] = useState({})
  const [grantDays, setGrantDays] = useState({})
  // New-plan form
  const [newPlan, setNewPlan] = useState({
    planId: '',
    name: '',
    amountMajor: '0',
    currency: 'UGX',
    periodDays: '30',
    maxDisplays: '',
    allowAutoListen: true,
    blurb: '',
    sortOrder: '10',
    isActive: true
  })

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/platform/billing', { credentials: 'same-origin' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `Could not load (${res.status})`)
      setPlans(json.plans || [])
      setChurches(json.churches || [])
      const next = {}
      for (const p of json.plans || []) next[p.id] = draftFromPlan(p)
      setDrafts(next)
      setError('')
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  function setDraft(id, patch) {
    setDrafts((d) => ({ ...d, [id]: { ...d[id], ...patch } }))
  }

  async function savePlan(planId) {
    const d = drafts[planId]
    if (!d) return
    setBusy(`plan-${planId}`)
    setError('')
    setNotice('')
    try {
      await postJson('/api/platform/billing/plans', {
        planId,
        name: d.name,
        amountMajor: Number(d.amountMajor),
        currency: d.currency,
        periodDays: Number(d.periodDays),
        maxDisplays: d.maxDisplays === '' ? null : Number(d.maxDisplays),
        allowAutoListen: d.allowAutoListen,
        blurb: d.blurb,
        sortOrder: Number(d.sortOrder),
        isActive: d.isActive
      })
      setNotice(`Plan “${d.name}” saved — the new law is live everywhere immediately.`)
      await load()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy('')
    }
  }

  async function createPlan(e) {
    e.preventDefault()
    setBusy('new-plan')
    setError('')
    setNotice('')
    try {
      await postJson('/api/platform/billing/plans', {
        planId: newPlan.planId.trim().toLowerCase(),
        name: newPlan.name,
        amountMajor: Number(newPlan.amountMajor),
        currency: newPlan.currency,
        periodDays: Number(newPlan.periodDays),
        maxDisplays: newPlan.maxDisplays === '' ? null : Number(newPlan.maxDisplays),
        allowAutoListen: newPlan.allowAutoListen,
        blurb: newPlan.blurb,
        sortOrder: Number(newPlan.sortOrder),
        isActive: newPlan.isActive
      })
      setNotice(`New plan “${newPlan.planId}” created and live in the catalogue.`)
      setNewPlan({
        planId: '',
        name: '',
        amountMajor: '0',
        currency: 'UGX',
        periodDays: '30',
        maxDisplays: '',
        allowAutoListen: true,
        blurb: '',
        sortOrder: '10',
        isActive: true
      })
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy('')
    }
  }

  async function churchAction(tenantId, action, extra = {}) {
    setBusy(`church-${tenantId}-${action}`)
    setError('')
    setNotice('')
    try {
      await postJson('/api/platform/billing/subscriptions', {
        tenantId,
        action,
        ...extra
      })
      setNotice('Subscription updated — effective plan applies immediately.')
      await load()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy('')
    }
  }

  const visibleChurches = churches.filter((c) => {
    const q = search.trim().toLowerCase()
    return !q || c.name.toLowerCase().includes(q) || (c.slug || '').toLowerCase().includes(q)
  })
  const activePlans = plans.filter((p) => p.isActive)

  if (loading) return <p className="muted">Loading platform billing…</p>

  return (
    <>
      <h1>Platform billing control</h1>
      <p className="muted">
        Signed in as <strong>{adminEmail}</strong> (platform admin). These are the subscription
        laws for <em>every</em> church: editing a plan row changes prices, periods, display limits
        and auto-listen access everywhere instantly — no deploy. Grant/extend/suspend acts on one
        church immediately; expired or suspended subscriptions downgrade to the Free row.
      </p>
      {error && (
        <div className="alert alert-error" style={{ padding: 12, marginBottom: 12 }}>
          {error}
        </div>
      )}
      {notice && (
        <div className="alert alert-success" style={{ padding: 12, marginBottom: 12 }}>
          {notice}
        </div>
      )}

      <section className="card">
        <h2>Plans — the laws</h2>
        <p className="muted small">
          Max displays blank = unlimited. Untick <em>Active</em> to hide a plan from the catalogue
          (existing subscriptions on it keep working until their period ends, then downgrade to
          Free). Untick <em>Auto-listen</em> to switch off AI transcription for that plan.
        </p>
        {plans.map((plan) => {
          const d = drafts[plan.id]
          if (!d) return null
          return (
            <div key={plan.id} className="alert" style={{ padding: 14, marginBottom: 12 }}>
              <div className="btn-row" style={{ marginTop: 0 }}>
                <strong>
                  {plan.id} — {d.name}
                </strong>
                {!plan.isActive && <span className="badge badge-red">inactive</span>}
              </div>
              <div className="form-row">
                <label className="field">
                  <span>Name</span>
                  <input className="input" value={d.name} onChange={(e) => setDraft(plan.id, { name: e.target.value })} />
                </label>
                <label className="field">
                  <span>Price ({d.currency})</span>
                  <input className="input" type="number" min="0" step="any" value={d.amountMajor} onChange={(e) => setDraft(plan.id, { amountMajor: e.target.value })} />
                </label>
              </div>
              <div className="form-row">
                <label className="field">
                  <span>Currency</span>
                  <input className="input" maxLength={3} value={d.currency} onChange={(e) => setDraft(plan.id, { currency: e.target.value.toUpperCase() })} />
                </label>
                <label className="field">
                  <span>Period (days)</span>
                  <input className="input" type="number" min="0" step="1" value={d.periodDays} onChange={(e) => setDraft(plan.id, { periodDays: e.target.value })} />
                </label>
              </div>
              <div className="form-row">
                <label className="field">
                  <span>Max displays (blank = unlimited)</span>
                  <input className="input" type="number" min="0" step="1" placeholder="Unlimited" value={d.maxDisplays} onChange={(e) => setDraft(plan.id, { maxDisplays: e.target.value })} />
                </label>
                <label className="field">
                  <span>Sort order</span>
                  <input className="input" type="number" step="1" value={d.sortOrder} onChange={(e) => setDraft(plan.id, { sortOrder: e.target.value })} />
                </label>
              </div>
              <label className="field">
                <span>Blurb (shown on Billing page)</span>
                <input className="input" value={d.blurb} onChange={(e) => setDraft(plan.id, { blurb: e.target.value })} />
              </label>
              <div className="btn-row">
                <label className="muted small">
                  <input type="checkbox" checked={d.isActive} onChange={(e) => setDraft(plan.id, { isActive: e.target.checked })} /> Active
                </label>
                <label className="muted small">
                  <input type="checkbox" checked={d.allowAutoListen} onChange={(e) => setDraft(plan.id, { allowAutoListen: e.target.checked })} /> Auto-listen (AI transcription)
                </label>
                <button type="button" className="btn" disabled={busy === `plan-${plan.id}`} onClick={() => savePlan(plan.id)}>
                  {busy === `plan-${plan.id}` ? 'Saving…' : `Save ${plan.id} law`}
                </button>
              </div>
            </div>
          )
        })}
      </section>

      <section className="card">
        <h2>Invent a new plan</h2>
        <form onSubmit={createPlan}>
          <div className="form-row">
            <label className="field">
              <span>Plan ID (e.g. conference)</span>
              <input className="input" required value={newPlan.planId} onChange={(e) => setNewPlan({ ...newPlan, planId: e.target.value })} />
            </label>
            <label className="field">
              <span>Name</span>
              <input className="input" required value={newPlan.name} onChange={(e) => setNewPlan({ ...newPlan, name: e.target.value })} />
            </label>
          </div>
          <div className="form-row">
            <label className="field">
              <span>Price</span>
              <input className="input" type="number" min="0" step="any" value={newPlan.amountMajor} onChange={(e) => setNewPlan({ ...newPlan, amountMajor: e.target.value })} />
            </label>
            <label className="field">
              <span>Period (days)</span>
              <input className="input" type="number" min="0" step="1" value={newPlan.periodDays} onChange={(e) => setNewPlan({ ...newPlan, periodDays: e.target.value })} />
            </label>
          </div>
          <div className="form-row">
            <label className="field">
              <span>Max displays (blank = unlimited)</span>
              <input className="input" type="number" min="0" step="1" placeholder="Unlimited" value={newPlan.maxDisplays} onChange={(e) => setNewPlan({ ...newPlan, maxDisplays: e.target.value })} />
            </label>
            <label className="field">
              <span>Currency</span>
              <input className="input" maxLength={3} value={newPlan.currency} onChange={(e) => setNewPlan({ ...newPlan, currency: e.target.value.toUpperCase() })} />
            </label>
          </div>
          <label className="field">
            <span>Blurb</span>
            <input className="input" value={newPlan.blurb} onChange={(e) => setNewPlan({ ...newPlan, blurb: e.target.value })} />
          </label>
          <div className="btn-row">
            <label className="muted small">
              <input type="checkbox" checked={newPlan.allowAutoListen} onChange={(e) => setNewPlan({ ...newPlan, allowAutoListen: e.target.checked })} /> Auto-listen included
            </label>
            <label className="muted small">
              <input type="checkbox" checked={newPlan.isActive} onChange={(e) => setNewPlan({ ...newPlan, isActive: e.target.checked })} /> Active
            </label>
            <button type="submit" className="btn btn-gold" disabled={busy === 'new-plan'}>
              {busy === 'new-plan' ? 'Creating…' : 'Create plan'}
            </button>
          </div>
        </form>
      </section>

      <section className="card">
        <h2>Churches &amp; subscriptions</h2>
        <label className="field">
          <span>Search churches</span>
          <input className="input" placeholder="Church name or slug…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        {visibleChurches.map((c) => (
          <div key={c.tenantId} className="alert" style={{ padding: 12, marginBottom: 10 }}>
            <div className="btn-row" style={{ marginTop: 0 }}>
              <strong>{c.name}</strong>
              <span className="muted small">/{c.slug}</span>
              <span className="badge">
                {c.plan || 'no subscription'} · {c.status || '—'}
              </span>
              <span className="badge badge-gold">effective: {c.effectivePlan}</span>
              <span className="muted small">period ends {fmtDate(c.periodEnd)}</span>
            </div>
            <div className="btn-row">
              <select
                className="input"
                style={{ width: 'auto' }}
                aria-label={`Plan to grant ${c.name}`}
                value={grantPlan[c.tenantId] || activePlans.find((p) => p.id !== 'free')?.id || 'free'}
                onChange={(e) => setGrantPlan({ ...grantPlan, [c.tenantId]: e.target.value })}
              >
                {activePlans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.id})
                  </option>
                ))}
              </select>
              <input
                className="input"
                style={{ width: 110 }}
                type="number"
                min="1"
                placeholder="Days"
                aria-label={`Days to grant ${c.name}`}
                value={grantDays[c.tenantId] || ''}
                onChange={(e) => setGrantDays({ ...grantDays, [c.tenantId]: e.target.value })}
              />
              <button
                type="button"
                className="btn"
                disabled={busy.startsWith(`church-${c.tenantId}`)}
                onClick={() =>
                  churchAction(c.tenantId, 'grant', {
                    planId: grantPlan[c.tenantId] || activePlans.find((p) => p.id !== 'free')?.id || 'free',
                    days: grantDays[c.tenantId] ? Number(grantDays[c.tenantId]) : undefined
                  })
                }
              >
                Grant plan
              </button>
              <button
                type="button"
                className="btn-ghost btn btn-sm"
                disabled={busy.startsWith(`church-${c.tenantId}`)}
                onClick={() => churchAction(c.tenantId, 'extend', { days: 30 })}
              >
                Extend +30d
              </button>
              <button
                type="button"
                className="btn-ghost btn btn-sm"
                disabled={busy.startsWith(`church-${c.tenantId}`)}
                onClick={() => {
                  if (window.confirm(`Suspend ${c.name}? It downgrades to Free limits immediately.`)) {
                    churchAction(c.tenantId, 'suspend')
                  }
                }}
              >
                Suspend
              </button>
              <button
                type="button"
                className="btn-ghost btn btn-sm"
                disabled={busy.startsWith(`church-${c.tenantId}`)}
                onClick={() => {
                  if (window.confirm(`Reset ${c.name} to the Free plan?`)) {
                    churchAction(c.tenantId, 'reset_free')
                  }
                }}
              >
                Reset Free
              </button>
            </div>
          </div>
        ))}
        {!loading && visibleChurches.length === 0 && <p className="muted">No churches match.</p>}
      </section>
    </>
  )
}
