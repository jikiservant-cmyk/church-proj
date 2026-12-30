'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { PLANS, PLAN_LIST, formatMoney } from '@/lib/billing'
import { ADMIN_ROLES } from '@/lib/tenant'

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

const STATUS_STYLES = {
  active: { background: '#14532d', color: '#bbf7d0' },
  trialing: { background: '#713f12', color: '#fde68a' },
  past_due: { background: '#7f1d1d', color: '#fecaca' },
  cancelled: { background: '#334155', color: '#e2e8f0' },
  pending: { background: '#713f12', color: '#fde68a' },
  success: { background: '#14532d', color: '#bbf7d0' },
  failed: { background: '#7f1d1d', color: '#fecaca' }
}

export default function BillingPanel({ tenant, role }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [phone, setPhone] = useState('')
  const [busyPlan, setBusyPlan] = useState('')
  const [pendingRef, setPendingRef] = useState('')
  const pollRef = useRef(null)
  const isAdmin = ADMIN_ROLES.includes(role)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/billing?tenantId=${tenant.id}`, { credentials: 'same-origin' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `Could not load billing (${res.status})`)
      setData(json)
      return json
    } catch (e) {
      setError(e.message)
      return null
    }
  }, [tenant.id])

  useEffect(() => {
    load()
  }, [load])

  useEffect(
    () => () => {
      if (pollRef.current) clearInterval(pollRef.current)
    },
    []
  )

  function startPolling(reference) {
    if (pollRef.current) clearInterval(pollRef.current)
    setPendingRef(reference)
    const started = Date.now()
    pollRef.current = setInterval(async () => {
      try {
        const res = await fetch(
          `/api/billing/status?tenantId=${tenant.id}&reference=${encodeURIComponent(reference)}`,
          { credentials: 'same-origin' }
        )
        const json = await res.json().catch(() => ({}))
        if (json.status === 'success') {
          clearInterval(pollRef.current)
          pollRef.current = null
          setPendingRef('')
          setBusyPlan('')
          setNotice('Payment confirmed — your plan is active. Thank you!')
          load()
        } else if (json.status === 'failed') {
          clearInterval(pollRef.current)
          pollRef.current = null
          setPendingRef('')
          setBusyPlan('')
          setError('Payment did not complete. Please try again or use a different number.')
          load()
        } else if (Date.now() - started > 120000) {
          clearInterval(pollRef.current)
          pollRef.current = null
          setPendingRef('')
          setBusyPlan('')
          setNotice(
            'Still waiting for confirmation from the payment gateway. If you approved on your phone, refresh in a moment — confirmation also arrives automatically by webhook.'
          )
          load()
        }
      } catch (_) {}
    }, 4000)
  }

  async function checkout(plan) {
    setError('')
    setNotice('')
    if (
      plan.amountMajor > 0 &&
      !/^\+?\d{9,15}$/.test(phone.replace(/[^\d+]/g, ''))
    ) {
      setError('Enter a valid mobile-money phone number (e.g. 0772123456).')
      return
    }
    setBusyPlan(plan.id)
    try {
      const res = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ tenantId: tenant.id, plan: plan.id, phoneNumber: phone })
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `Checkout failed (${res.status})`)
      if (plan.amountMajor === 0) {
        setNotice('You are on the Free plan.')
        setBusyPlan('')
        load()
        return
      }
      if (json.status === 'success') {
        setNotice('Payment confirmed — your plan is active. Thank you!')
        setBusyPlan('')
        load()
        return
      }
      setNotice('Approve the mobile-money prompt on your phone to complete payment…')
      startPolling(json.reference)
    } catch (e) {
      setError(e.message)
      setBusyPlan('')
    }
  }

  const sub = data?.subscription
  // DB-backed catalogue from the overview API wins; code defaults are the
  // pre-load fallback so the page renders identically before fetch returns.
  const planList = Array.isArray(data?.plans) && data.plans.length ? data.plans : PLAN_LIST
  const plansById = Object.fromEntries(planList.map((p) => [p.id, p]))
  const currentPlan = sub ? plansById[sub.plan] || PLANS[sub.plan] || PLANS.free : PLANS.free
  const configured = data?.configured

  return (
    <div>
      <h1>💳 Billing</h1>
      <p className="muted">
        Subscription for {tenant.name}. Payments are collected through the Na'jiki gateway
        (mobile money).
      </p>
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-info">{notice}</div>}

      {!data ? (
        <p className="muted">Loading billing…</p>
      ) : (
        <>
          <section className="card" style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0 }}>Current plan: {currentPlan.name}</h2>
              <span className="badge" style={STATUS_STYLES[sub?.status] || {}}>
                {sub?.status || '—'}
              </span>
              <span className="muted small">via {sub?.provider || '—'}</span>
            </div>
            <p className="muted small" style={{ marginTop: 8 }}>
              Period: {fmtDate(sub?.current_period_start)} → {fmtDate(sub?.current_period_end)}
              {sub?.last_payment_reference && (
                <>
                  {' '}
                  · Last payment: <code>{sub.last_payment_reference}</code>
                </>
              )}
            </p>
            {!configured && (
              <div className="alert alert-info" style={{ marginTop: 10 }}>
                Mobile-money payments are being connected by the platform admin (Na'jiki
                gateway). The Free plan stays active meanwhile — paid checkout switches on
                automatically once connected.
              </div>
            )}
            {!isAdmin && (
              <p className="muted small">
                Only church owners/admins can manage billing. Operators and viewers can view
                this page.
              </p>
            )}
            {pendingRef && (
              <p className="muted small">
                ⏳ Waiting for payment confirmation… reference <code>{pendingRef}</code>
              </p>
            )}
          </section>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))',
              gap: 14,
              marginBottom: 20
            }}
          >
            {planList.map((plan) => {
              const isCurrent = sub?.plan === plan.id
              return (
                <section
                  key={plan.id}
                  className="card"
                  style={isCurrent ? { outline: '2px solid #f5b921' } : {}}
                >
                  <h3 style={{ marginTop: 0 }}>{plan.name}</h3>
                  <div style={{ fontSize: 22, fontWeight: 800 }}>
                    {plan.amountMajor === 0
                      ? 'Free'
                      : formatMoney(plan.amountMajor, plan.currency)}
                    {plan.amountMajor > 0 && (
                      <span className="muted small"> / {plan.periodDays} days</span>
                    )}
                    {plan.maxDisplays != null && (
                      <span className="muted small"> · up to {plan.maxDisplays} displays</span>
                    )}
                  </div>
                  <p className="muted small">{plan.blurb}</p>
                  {plan.amountMajor > 0 && isAdmin && !isCurrent && (
                    <label className="field">
                      <span>Mobile money number</span>
                      <input
                        className="input"
                        inputMode="tel"
                        placeholder="0772123456"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        disabled={!!busyPlan}
                      />
                    </label>
                  )}
                  {isCurrent ? (
                    <button type="button" className="btn" disabled>
                      Current plan
                    </button>
                  ) : plan.amountMajor === 0 ? (
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={!isAdmin || !!busyPlan}
                      onClick={() => checkout(plan)}
                    >
                      {busyPlan === plan.id ? 'Switching…' : 'Switch to Free'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      disabled={!isAdmin || !configured || !!busyPlan}
                      onClick={() => checkout(plan)}
                      title={!configured ? 'Payments not connected yet' : ''}
                    >
                      {busyPlan === plan.id
                        ? 'Waiting for confirmation…'
                        : 'Pay with Mobile Money'}
                    </button>
                  )}
                </section>
              )
            })}
          </div>

          <section className="card">
            <h2 style={{ marginTop: 0 }}>Recent payments</h2>
            {(data.events || []).length === 0 ? (
              <p className="muted">No payments yet.</p>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', padding: '6px 8px' }}>Date</th>
                    <th style={{ textAlign: 'left', padding: '6px 8px' }}>Plan</th>
                    <th style={{ textAlign: 'left', padding: '6px 8px' }}>Amount</th>
                    <th style={{ textAlign: 'left', padding: '6px 8px' }}>Status</th>
                    <th style={{ textAlign: 'left', padding: '6px 8px' }}>Reference</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.events || []).map((ev) => (
                    <tr key={ev.id} style={{ borderTop: '1px solid #223254' }}>
                      <td style={{ padding: '6px 8px' }}>{fmtDate(ev.created_at)}</td>
                      <td style={{ padding: '6px 8px' }}>{ev.plan || '—'}</td>
                      <td style={{ padding: '6px 8px' }}>
                        {formatMoney(ev.amount_minor, ev.currency)}
                      </td>
                      <td style={{ padding: '6px 8px' }}>
                        <span className="badge" style={STATUS_STYLES[ev.status] || {}}>
                          {ev.status}
                        </span>
                      </td>
                      <td style={{ padding: '6px 8px' }}>
                        <code style={{ fontSize: 12 }}>{ev.najiki_reference || '—'}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <button type="button" className="btn-ghost" style={{ marginTop: 12 }} onClick={load}>
              ↻ Refresh
            </button>
          </section>
        </>
      )}
    </div>
  )
}
