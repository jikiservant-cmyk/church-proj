'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { isAdmin, ROLE_LABELS } from '@/lib/tenant'
import {
  ALIGN_OPTIONS,
  FONT_OPTIONS,
  LINE_HEIGHT_OPTIONS,
  SCALE_OPTIONS,
  getFontStack,
  normalizeDisplaySettings
} from '@/lib/displaySettings'
import { normalizeChurchPrefs, normalizeMicLanguages, languageLabel } from '@/lib/churchPrefs'

const ROLES = ['owner', 'admin', 'operator', 'pastor', 'viewer']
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

function randomInviteToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  let binary = ''
  bytes.forEach((b) => {
    binary += String.fromCharCode(b)
  })
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export default function SettingsPanel({ tenant, role, user }) {
  const supabase = useMemo(() => createClient(), [])
  const router = useRouter()
  const admin = isAdmin(role)

  const [members, setMembers] = useState([])
  const [invitations, setInvitations] = useState([])
  const [displays, setDisplays] = useState([])
  const [subscription, setSubscription] = useState(null)

  const [name, setName] = useState(tenant.name)
  const [timezone, setTimezone] = useState(tenant.timezone || 'Africa/Kampala')
  const [defaultLanguage, setDefaultLanguage] = useState(tenant.default_language || 'lug')
  const [secondaryLanguage, setSecondaryLanguage] = useState(tenant.secondary_language || 'eng')
  const [logoUrl, setLogoUrl] = useState(tenant.logo_url || '')

  const [displaySettings, setDisplaySettings] = useState(() =>
    normalizeDisplaySettings(tenant.settings?.display)
  )
  const setDisplay = (patchObj) => setDisplaySettings((ds) => ({ ...ds, ...patchObj }))
  const churchPrefs = normalizeChurchPrefs(tenant.settings)
  const micLanguages = normalizeMicLanguages(tenant)

  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState('operator')
  const [copiedId, setCopiedId] = useState('')
  const [createdInviteLink, setCreatedInviteLink] = useState('')

  const [newDisplayName, setNewDisplayName] = useState('')
  const [newDisplayLocation, setNewDisplayLocation] = useState('')
  const [newDisplayDefault, setNewDisplayDefault] = useState(false)

  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const [m, inv, disp, sub] = await Promise.all([
      supabase
        .from('tenant_members')
        .select('*, profiles:user_id (id, email, full_name)')
        .eq('tenant_id', tenant.id)
        .order('joined_at'),
      supabase
        .from('invitations')
        .select('id, tenant_id, email, role, invited_by, expires_at, accepted_at, created_at')
        .eq('tenant_id', tenant.id)
        .order('created_at', { ascending: false }),
      supabase.from('displays').select('*').eq('tenant_id', tenant.id).order('created_at'),
      supabase.from('subscriptions').select('*').eq('tenant_id', tenant.id).maybeSingle()
    ])
    if (m.data) setMembers(m.data)
    if (inv.data) setInvitations(inv.data)
    if (disp.data) setDisplays(disp.data)
    if (sub.data) setSubscription(sub.data)
  }, [supabase, tenant.id])

  useEffect(() => {
    load()
  }, [load])

  async function saveChurch(e) {
    e.preventDefault()
    setError('')
    const { error: updateError } = await supabase
      .from('tenants')
      .update({
        name: name.trim(),
        timezone,
        default_language: defaultLanguage,
        secondary_language: secondaryLanguage || null,
        logo_url: logoUrl.trim() || null
      })
      .eq('id', tenant.id)
    if (updateError) setError(`Save failed: ${updateError.message}`)
    else {
      setStatus('Church settings saved.')
      router.refresh()
    }
  }

  async function saveDisplaySettings(e) {
    e.preventDefault()
    setError('')
    const clean = normalizeDisplaySettings(displaySettings)
    // Merge into the existing settings JSON so other keys are preserved.
    const { data: cur } = await supabase
      .from('tenants')
      .select('settings')
      .eq('id', tenant.id)
      .maybeSingle()
    const { error: updateError } = await supabase
      .from('tenants')
      .update({ settings: { ...(cur?.settings || {}), display: clean } })
      .eq('id', tenant.id)
    if (updateError) setError(`Save display settings failed: ${updateError.message}`)
    else {
      setDisplaySettings(clean)
      setStatus('Display settings saved. New projections will use these fonts and sizes.')
      router.refresh()
    }
  }

  async function unsetDefaultDisplays() {
    await supabase
      .from('displays')
      .update({ is_default: false })
      .eq('tenant_id', tenant.id)
      .eq('is_default', true)
  }

  async function addDisplay(e) {
    e.preventDefault()
    setError('')
    if (newDisplayDefault) await unsetDefaultDisplays()
    const { error: insertError } = await supabase.from('displays').insert({
      tenant_id: tenant.id,
      name: newDisplayName.trim(),
      location: newDisplayLocation.trim() || null,
      is_default: newDisplayDefault
    })
    if (insertError) setError(insertError.message)
    else {
      setNewDisplayName('')
      setNewDisplayLocation('')
      setNewDisplayDefault(false)
      load()
    }
  }

  async function makeDefault(display) {
    setError('')
    await unsetDefaultDisplays()
    const { error: updateError } = await supabase
      .from('displays')
      .update({ is_default: true })
      .eq('id', display.id)
    if (updateError) setError(updateError.message)
    else load()
  }

  async function deleteDisplay(display) {
    if (!window.confirm(`Delete display "${display.name}"? Its live screen state will be removed.`)) return
    await supabase.from('displays').delete().eq('id', display.id)
    load()
  }

  async function updateMemberRole(member, newRole) {
    setError('')
    const { error: updateError } = await supabase
      .from('tenant_members')
      .update({ role: newRole })
      .eq('tenant_id', tenant.id)
      .eq('user_id', member.user_id)
    if (updateError) setError(updateError.message)
    else {
      setStatus('Member role updated.')
      load()
    }
  }

  async function removeMember(member) {
    if (!window.confirm(`Remove ${member.profiles?.email || 'this member'} from this church?`)) return
    const { error: deleteError } = await supabase
      .from('tenant_members')
      .delete()
      .eq('tenant_id', tenant.id)
      .eq('user_id', member.user_id)
    if (deleteError) setError(deleteError.message)
    else load()
  }

  async function sendInvite(e) {
    e.preventDefault()
    setError('')
    setCreatedInviteLink('')
    // Only the SHA-256 hash is stored; the plaintext link is shown once here.
    const token = randomInviteToken()
    const tokenHash = await sha256Hex(token)
    const { error: insertError } = await supabase.from('invitations').insert({
      tenant_id: tenant.id,
      email: inviteEmail.trim().toLowerCase(),
      role: inviteRole,
      invited_by: user.id,
      token_hash: tokenHash,
      expires_at: new Date(Date.now() + 7 * 86400000).toISOString()
    })
    if (insertError) setError(`Invite failed: ${insertError.message}`)
    else {
      setCreatedInviteLink(`${window.location.origin}/join/${token}`)
      setInviteEmail('')
      setStatus('Invitation created — copy the one-time join link below and send it to the invited person.')
      load()
    }
  }

  async function copyCreatedInviteLink() {
    try {
      await navigator.clipboard.writeText(createdInviteLink)
      setCopiedId('created')
      setTimeout(() => setCopiedId(''), 2000)
    } catch (_) {
      setError('Copy failed — select the link above and copy it manually.')
    }
  }

  async function revokeInvite(invite) {
    await supabase.from('invitations').delete().eq('id', invite.id)
    load()
  }

  const pendingInvites = invitations.filter((i) => !i.accepted_at)

  return (
    <div>
      <h1>Settings</h1>
      <p className="muted">{tenant.name} · /{tenant.slug}</p>
      {error && <div className="alert alert-error">⚠ {error}</div>}
      {status && !error && <div className="alert alert-success">{status}</div>}

      <section className="card">
        <h2>Church profile</h2>
        {!admin && <p className="muted small">Only owners/admins can change church settings.</p>}
        <form onSubmit={saveChurch}>
          <div className="form-row">
            <label className="field">
              <span>Name</span>
              <input className="input" required value={name} onChange={(e) => setName(e.target.value)} disabled={!admin} />
            </label>
            <label className="field">
              <span>URL slug (fixed)</span>
              <input className="input" value={tenant.slug} disabled />
            </label>
          </div>
          <div className="form-row">
            <label className="field">
              <span>Timezone</span>
              <input className="input" value={timezone} onChange={(e) => setTimezone(e.target.value)} disabled={!admin} />
            </label>
            <label className="field">
              <span>Logo URL (optional)</span>
              <input className="input" value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} placeholder="https://…" disabled={!admin} />
            </label>
          </div>
          <div className="form-row">
            <label className="field">
              <span>Service language</span>
              <select className="input" value={defaultLanguage} onChange={(e) => setDefaultLanguage(e.target.value)} disabled={!admin}>
                {LANGUAGES.map(([code, label]) => (
                  <option key={code} value={code}>{label}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Second language</span>
              <select className="input" value={secondaryLanguage} onChange={(e) => setSecondaryLanguage(e.target.value)} disabled={!admin}>
                {LANGUAGES.map(([code, label]) => (
                  <option key={code} value={code}>{label}</option>
                ))}
              </select>
            </label>
          </div>
          <button type="submit" className="btn btn-gold" disabled={!admin}>
            Save settings
          </button>
        </form>
      </section>

      <section className="card" id="display-settings">
        <h2>Display &amp; fonts</h2>
        <p className="muted small">
          How text looks on the projector — font, sizes, spacing and alignment for scripture, song
          lyrics and announcements. Applies to every display in this church the next time something
          is projected.
        </p>
        {!admin && (
          <p className="muted small">Only owners/admins can change display settings.</p>
        )}
        <form onSubmit={saveDisplaySettings}>
          <div className="form-row">
            <label className="field">
              <span>Font</span>
              <select
                className="input"
                value={displaySettings.fontFamily}
                disabled={!admin}
                onChange={(e) => setDisplay({ fontFamily: e.target.value })}
              >
                {FONT_OPTIONS.map((f) => (
                  <option key={f.id} value={f.id} style={{ fontFamily: f.stack }}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Text alignment</span>
              <select
                className="input"
                value={displaySettings.align}
                disabled={!admin}
                onChange={(e) => setDisplay({ align: e.target.value })}
              >
                {ALIGN_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="form-row">
            <label className="field">
              <span>Scripture size</span>
              <select
                className="input"
                value={displaySettings.scriptureScale}
                disabled={!admin}
                onChange={(e) => setDisplay({ scriptureScale: Number(e.target.value) })}
              >
                {SCALE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Song lyrics size</span>
              <select
                className="input"
                value={displaySettings.lyricsScale}
                disabled={!admin}
                onChange={(e) => setDisplay({ lyricsScale: Number(e.target.value) })}
              >
                {SCALE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Announcement size</span>
              <select
                className="input"
                value={displaySettings.announcementScale}
                disabled={!admin}
                onChange={(e) => setDisplay({ announcementScale: Number(e.target.value) })}
              >
                {SCALE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="field">
            <span>Line spacing</span>
            <select
              className="input"
              value={displaySettings.lineHeight}
              disabled={!admin}
              onChange={(e) => setDisplay({ lineHeight: Number(e.target.value) })}
            >
              {LINE_HEIGHT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>

          <div
            className="font-preview"
            style={{
              fontFamily: getFontStack(displaySettings.fontFamily),
              textAlign: displaySettings.align
            }}
          >
            <div style={{ fontSize: 19 * displaySettings.scriptureScale, fontWeight: 800 }}>
              Yokaana 3:16
            </div>
            <div
              style={{
                fontSize: 21 * displaySettings.scriptureScale,
                lineHeight: displaySettings.lineHeight
              }}
            >
              Kubanga Katonda bwe yayagalira ensi, n’awa Omwana we yekka…
            </div>
            <div
              style={{
                fontSize: 22 * displaySettings.lyricsScale,
                fontWeight: 700,
                marginTop: 10
              }}
            >
              Tukutendereze Katonda wange
            </div>
            <div
              style={{
                fontSize: 18 * displaySettings.lyricsScale,
                fontStyle: 'italic',
                color: '#aebfd1'
              }}
            >
              We praise our God always
            </div>
            <div
              style={{
                fontSize: 19 * displaySettings.announcementScale,
                fontWeight: 800,
                marginTop: 10
              }}
            >
              Karibu — Welcome to church
            </div>
          </div>

          <button type="submit" className="btn btn-gold" disabled={!admin}>
            Save display settings
          </button>
        </form>
      </section>

      <section className="card" id="church-defaults">
        <h2>Church defaults</h2>
        <p className="muted small">
          Working defaults that belong to this church and follow every operator on any laptop.
          Set pastor mic language, projector theme and audio source type from the Control screen,
          and worship mic language and lyric background from the Songs screen. The audio
          <em> device </em> itself stays per-laptop, since hardware differs by machine.
        </p>
        <p style={{ margin: '6px 0' }}>
          <strong>Pastor mic language:</strong>{' '}
          {churchPrefs.pastorLang === 'auto'
            ? `Auto (${micLanguages.map(languageLabel).join(' + ')})`
            : languageLabel(churchPrefs.pastorLang)}
        </p>
        <p style={{ margin: '6px 0' }}>
          <strong>Worship mic language:</strong>{' '}
          {churchPrefs.worshipLang === 'auto'
            ? `Auto (${micLanguages.map(languageLabel).join(' + ')})`
            : languageLabel(churchPrefs.worshipLang)}
        </p>
        <p style={{ margin: '6px 0' }}>
          <strong>Projector theme:</strong> {churchPrefs.displayTheme}
        </p>
        <p style={{ margin: '6px 0' }}>
          <strong>Mic source type:</strong>{' '}
          {churchPrefs.micSourceType === 'direct'
            ? 'Mixer / direct line'
            : churchPrefs.micSourceType === 'room'
              ? 'Room mic'
              : 'Not set yet (laptop default)'}
        </p>
      </section>

      <section className="card">
        <h2>Displays / projectors</h2>
        {displays.map((d) => (
          <div key={d.id} className="list-row">
            <div>
              <strong>{d.name}</strong>
              {d.is_default && <span className="badge badge-gold">default</span>}
              {d.location && <div className="muted small">{d.location}</div>}
            </div>
            {admin && (
              <div className="row-actions">
                {!d.is_default && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => makeDefault(d)}>
                    Make default
                  </button>
                )}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => deleteDisplay(d)}>
                  Delete
                </button>
              </div>
            )}
          </div>
        ))}
        {admin && (
          <form onSubmit={addDisplay} className="inline-form" style={{ marginTop: 16 }}>
            <label className="field grow" style={{ marginBottom: 0 }}>
              <span>Display name</span>
              <input className="input" required value={newDisplayName} onChange={(e) => setNewDisplayName(e.target.value)} placeholder="e.g. Overflow screen" />
            </label>
            <label className="field grow" style={{ marginBottom: 0 }}>
              <span>Location (optional)</span>
              <input className="input" value={newDisplayLocation} onChange={(e) => setNewDisplayLocation(e.target.value)} placeholder="e.g. Youth hall" />
            </label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', paddingBottom: 10 }}>
              <input type="checkbox" checked={newDisplayDefault} onChange={(e) => setNewDisplayDefault(e.target.checked)} />
              Default
            </label>
            <button type="submit" className="btn btn-gold btn-sm">Add display</button>
          </form>
        )}
      </section>

      <section className="card">
        <h2>Team &amp; roles</h2>
        {members.map((m) => (
          <div key={m.user_id} className="list-row">
            <div>
              <strong>{m.profiles?.full_name || m.profiles?.email || 'Member'}</strong>
              {m.user_id === user.id && <span className="badge badge-blue">you</span>}
              <div className="muted small">{m.profiles?.email}</div>
            </div>
            <div className="row-actions">
              {admin ? (
                <>
                  <select
                    className="input"
                    style={{ width: 'auto', padding: '6px 9px', fontSize: 13 }}
                    value={m.role}
                    onChange={(e) => updateMemberRole(m, e.target.value)}
                    aria-label="Role"
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => removeMember(m)}
                    disabled={m.user_id === user.id}
                  >
                    Remove
                  </button>
                </>
              ) : (
                <span className="badge">{ROLE_LABELS[m.role] || m.role}</span>
              )}
            </div>
          </div>
        ))}

        {admin && (
          <form onSubmit={sendInvite} className="inline-form" style={{ marginTop: 18 }}>
            <label className="field grow" style={{ marginBottom: 0 }}>
              <span>Invite by email</span>
              <input className="input" type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="teammate@church.org" />
            </label>
            <label className="field" style={{ marginBottom: 0 }}>
              <span>Role</span>
              <select className="input" value={inviteRole} onChange={(e) => setInviteRole(e.target.value)}>
                {ROLES.filter((r) => r !== 'owner').map((r) => (
                  <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                ))}
              </select>
            </label>
            <button type="submit" className="btn btn-gold btn-sm">Create invite</button>
          </form>
        )}

        {admin && createdInviteLink && (
          <div className="alert alert-info" style={{ marginTop: 14 }}>
            <div style={{ marginBottom: 6 }}>
              Join link — copy it now, it will not be shown again:
            </div>
            <code style={{ wordBreak: 'break-all' }}>{createdInviteLink}</code>{' '}
            <button type="button" className="btn btn-ghost btn-sm" onClick={copyCreatedInviteLink}>
              {copiedId === 'created' ? 'Copied ✓' : 'Copy'}
            </button>
          </div>
        )}

        {pendingInvites.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <div className="box-label">Pending invitations</div>
            {pendingInvites.map((inv) => (
              <div key={inv.id} className="list-row">
                <div>
                  <strong>{inv.email}</strong> <span className="badge">{inv.role}</span>
                  <div className="muted small">Expires {new Date(inv.expires_at).toLocaleString()}</div>
                </div>
                <div className="row-actions">
                  <span className="muted small">Link shown once at creation</span>
                  {admin && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => revokeInvite(inv)}>
                      Revoke
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <h2>Subscription</h2>
        {subscription ? (
          <div>
            <p style={{ marginBottom: 6 }}>
              <strong style={{ textTransform: 'capitalize' }}>{subscription.plan}</strong> plan
              <span className={`badge ${subscription.status === 'active' ? 'badge-green' : 'badge-red'}`}>
                {subscription.status}
              </span>
            </p>
            <p className="muted small" style={{ marginBottom: 0 }}>
              Provider: {subscription.provider}
              {subscription.current_period_end
                ? ` · current period ends ${new Date(subscription.current_period_end).toLocaleDateString()}`
                : ''}
              {' '}· Billing is managed server-side (provider webhooks land in the Next.js API routes).
            </p>
          </div>
        ) : (
          <p className="muted">Subscription details are visible to owners/admins only.</p>
        )}
      </section>
    </div>
  )
}
