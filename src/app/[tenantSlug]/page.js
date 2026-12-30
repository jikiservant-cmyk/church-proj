import Link from 'next/link'
import ServicesPanel from '@/components/ServicesPanel'
import { requireTenant } from '@/lib/supabase/server'
import { ROLE_LABELS } from '@/lib/tenant'

export const dynamic = 'force-dynamic'

async function countRows(supabase, table, apply) {
  let q = supabase.from(table).select('*', { count: 'exact', head: true })
  if (apply) q = apply(q)
  const { count } = await q
  return count || 0
}

function payloadSummary(current) {
  if (!current) return null
  const p = current.payload || {}
  if (current.mode === 'scripture') return p.reference || 'Scripture'
  if (current.mode === 'lyrics') return p.title || 'Lyrics'
  if (current.mode === 'announcement') return p.title || p.body || 'Announcement'
  return current.mode
}

export default async function TenantDashboardPage({ params }) {
  const { tenantSlug } = await params
  const { supabase, user, tenant, role } = await requireTenant(tenantSlug)

  const [songCount, verseCount, serviceCount, displayCount, transcriptCount] =
    await Promise.all([
      countRows(supabase, 'songs', (q) => q.eq('tenant_id', tenant.id)),
      countRows(supabase, 'bible_verses', (q) => q.eq('tenant_id', tenant.id)),
      countRows(supabase, 'services', (q) => q.eq('tenant_id', tenant.id)),
      countRows(supabase, 'displays', (q) => q.eq('tenant_id', tenant.id)),
      countRows(supabase, 'transcripts', (q) => q.eq('tenant_id', tenant.id))
    ])

  const { data: displays } = await supabase
    .from('displays')
    .select('*')
    .eq('tenant_id', tenant.id)
    .order('created_at')
  const defaultDisplay = displays?.find((d) => d.is_default) || displays?.[0] || null

  let currentState = null
  if (defaultDisplay) {
    const { data } = await supabase
      .from('projection_states')
      .select('*')
      .eq('tenant_id', tenant.id)
      .eq('display_id', defaultDisplay.id)
      .maybeSingle()
    currentState = data
  }

  const { data: history } = await supabase
    .from('projection_history')
    .select('*')
    .eq('tenant_id', tenant.id)
    .order('created_at', { ascending: false })
    .limit(8)

  return (
    <div>
      <div className="tenant-title">
        <h1>{tenant.name}</h1>
        <span className="badge badge-gold">{ROLE_LABELS[role] || role}</span>
      </div>
      <p className="muted">
        /{tenant.slug} · {tenant.timezone} · service language{' '}
        <strong>{(tenant.default_language || 'lug').toUpperCase()}</strong>
        {tenant.secondary_language
          ? ` + ${tenant.secondary_language.toUpperCase()} on screen`
          : ''}
      </p>

      <div className="btn-row">
        <Link href={`/${tenant.slug}/control`} className="btn btn-gold">
          Open Control console
        </Link>
        <Link href={`/${tenant.slug}/display`} className="btn btn-ghost">
          Open Display ⛶
        </Link>
        <Link href={`/${tenant.slug}/songs`} className="btn btn-ghost">
          Songs &amp; setlists
        </Link>
        <Link href={`/${tenant.slug}/settings`} className="btn btn-ghost">
          Settings &amp; team
        </Link>
      </div>

      <div className="grid-stats">
        <div className="stat">
          <div className="num">{songCount}</div>
          <div className="lbl">Songs</div>
        </div>
        <div className="stat">
          <div className="num">{serviceCount}</div>
          <div className="lbl">Services</div>
        </div>
        <div className="stat">
          <div className="num">{displayCount}</div>
          <div className="lbl">Displays</div>
        </div>
        <div className="stat">
          <div className="num">{transcriptCount}</div>
          <div className="lbl">Transcripts saved</div>
        </div>
      </div>

      <div className="grid-2">
        <section className="card console-panel">
          <h2>On screen now</h2>
          {currentState ? (
            <div>
              <p style={{ marginBottom: 6 }}>
                <span className="badge badge-gold">{currentState.mode}</span>{' '}
                <strong>{payloadSummary(currentState)}</strong>
              </p>
              <p className="muted small">
                {defaultDisplay?.name} · updated{' '}
                {new Date(currentState.updated_at).toLocaleString()} · v{currentState.version}
              </p>
              <p className="muted small" style={{ marginBottom: 0 }}>
                Your church also has {verseCount} custom verse(s) plus the shared global Luganda +
                English library.
              </p>
            </div>
          ) : (
            <p className="muted">
              Nothing is being projected on the default display yet. Open the Control console to
              send scripture or lyrics.
            </p>
          )}
        </section>

        <section className="card console-panel amber">
          <h2>Recent activity</h2>
          {history?.length ? (
            history.map((h) => (
              <div key={h.id} className="list-row">
                <span>
                  <strong>{h.action}</strong>
                  {h.payload?.reference ? ` — ${h.payload.reference}` : ''}
                  {h.payload?.title ? ` — ${h.payload.title}` : ''}
                </span>
                <span className="muted small">{new Date(h.created_at).toLocaleString()}</span>
              </div>
            ))
          ) : (
            <p className="muted">No activity yet — projections will be logged here.</p>
          )}
        </section>
      </div>

      <ServicesPanel tenant={tenant} role={role} user={{ id: user.id, email: user.email }} />
    </div>
  )
}
