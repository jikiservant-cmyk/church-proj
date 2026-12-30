'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { getDisplayTheme } from '@/lib/displayThemes'
import { getFontStack, normalizeDisplaySettings } from '@/lib/displaySettings'

const LANG_LABELS = {
  lug: 'Luganda',
  eng: 'English',
  sw: 'Kiswahili',
  run: 'Runyankole',
  nyn: 'Runyoro',
  ach: 'Acholi',
  teo: 'Teso',
  lgg: 'Lugbara'
}

function loadStateFor(supabase, tenantId, displayId) {
  let q = supabase
    .from('projection_states')
    .select('*')
    .eq('tenant_id', tenantId)
    .order('updated_at', { ascending: false })
    .limit(1)
  q = displayId ? q.eq('display_id', displayId) : q.is('display_id', null)
  return q.maybeSingle()
}

export default function DisplayScreen({ tenant, initialDisplayId = '', variant = 'page' }) {
  const embedded = variant === 'embedded'
  const supabase = useMemo(() => createClient(), [])
  const [displays, setDisplays] = useState([])
  const [displayId, setDisplayId] = useState(initialDisplayId || '')
  const [displaysReady, setDisplaysReady] = useState(false)
  const [current, setCurrent] = useState(null)
  const [now, setNow] = useState(Date.now())
  const loadsRef = useRef(0)

  const firstLabel = LANG_LABELS[tenant.default_language] || 'Luganda'
  const secondLabel = LANG_LABELS[tenant.secondary_language] || 'English'

  // Load displays, pick the requested/default one.
  useEffect(() => {
    let active = true
    supabase
      .from('displays')
      .select('*')
      .eq('tenant_id', tenant.id)
      .order('created_at')
      .then(({ data }) => {
        if (!active) return
        const list = data || []
        setDisplays(list)
        if (!initialDisplayId && list.length) {
          const def = list.find((d) => d.is_default) || list[0]
          setDisplayId(def.id)
        }
        setDisplaysReady(true)
      })
    return () => {
      active = false
    }
  }, [supabase, tenant.id, initialDisplayId])

  // Embedded (console projector preview): follow the parent's selected display.
  useEffect(() => {
    if (initialDisplayId) setDisplayId(initialDisplayId)
  }, [initialDisplayId])

  // Subscribe + load state for the selected display.
  useEffect(() => {
    if (!displaysReady) return
    let active = true
    const loadSeq = ++loadsRef.current

    async function load() {
      const { data } = await loadStateFor(supabase, tenant.id, displayId || null)
      if (active && loadsRef.current === loadSeq) setCurrent(data || null)
    }
    load()

    const channel = supabase
      .channel(`display-${tenant.id}-${displayId || 'default'}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'projection',
          table: 'projection_states',
          filter: `tenant_id=eq.${tenant.id}`
        },
        (payload) => {
          const row = payload.new
          if (row && (row.display_id || null) === (displayId || null)) {
            setCurrent(row)
          }
        }
      )
      .subscribe()

    const poll = setInterval(load, 3000)
    return () => {
      active = false
      supabase.removeChannel(channel)
      clearInterval(poll)
    }
  }, [supabase, tenant.id, displayId, displaysReady])

  // Tick for countdown mode.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  async function goFullscreen() {
    try {
      await document.documentElement.requestFullscreen()
    } catch (_) {
      // Autoplay/fullscreen may be blocked until a user gesture — button click is one.
    }
  }

  const mode = current?.mode || 'idle'
  const p = current?.payload || {}
  const theme = getDisplayTheme(p.theme)
  const ds = normalizeDisplaySettings(p.displaySettings || tenant.settings?.display)
  const fontStack = getFontStack(ds.fontFamily)
  // Size unit: vh on the full Display screen; container-relative units in the
  // embedded 16:9 console frame (1vh of a 16:9 pane ≈ 0.5625cqw).
  const u = (vh, scale = 1) =>
    embedded ? `${(vh * scale * 0.5625).toFixed(2)}cqw` : `${(vh * scale).toFixed(2)}vh`

  let body
  if (mode === 'scripture') {
    body = (
      <div className="scripture">
        <div className="ref" style={{ color: theme.accent, fontSize: u(3.2, ds.scriptureScale) }}>{p.reference}</div>
        <div className="two-col">
          <div>
            <div className="lang-label" style={{ fontSize: u(2, ds.scriptureScale) }}>{firstLabel}</div>
            <div className="lug-text" style={{ fontSize: u(4.3, ds.scriptureScale), lineHeight: ds.lineHeight }}>{p.luganda}</div>
          </div>
          <div>
            <div className="lang-label" style={{ fontSize: u(2, ds.scriptureScale) }}>{secondLabel}</div>
            <div className="eng-text" style={{ fontSize: u(3.4, ds.scriptureScale), lineHeight: ds.lineHeight }}>{p.english}</div>
          </div>
        </div>
      </div>
    )
  } else if (mode === 'lyrics') {
    const lines = p.lines || []
    const idx = Math.min(p.index || 0, Math.max(lines.length - 1, 0))
    const engLine = (p.englishLines || [])[idx] || ''
    body = (
      <div>
        <div className="song-title" style={{ color: theme.accent, fontSize: u(2.6, ds.lyricsScale) }}>{p.title}</div>
        <div className="lyric-line" style={{ fontSize: u(7, ds.lyricsScale) }}>{lines[idx] || ''}</div>
        {engLine && <div className="lyric-line-eng" style={{ fontSize: u(3.1, ds.lyricsScale) }}>{engLine}</div>}
        {lines[idx + 1] && <div className="lyric-next" style={{ fontSize: u(2.6, ds.lyricsScale) }}>{lines[idx + 1]}</div>}
        <div className="lyric-progress">
          {lines.length ? `${idx + 1} / ${lines.length}` : ''}
        </div>
      </div>
    )
  } else if (mode === 'announcement') {
    body = (
      <div>
        {p.title && <div className="announce-title" style={{ color: theme.accent, fontSize: u(5, ds.announcementScale) }}>{p.title}</div>}
        {p.body && <div className="announce-body" style={{ fontSize: u(3.6, ds.announcementScale), lineHeight: ds.lineHeight }}>{p.body}</div>}
      </div>
    )
  } else if (mode === 'countdown') {
    const endsAt = p.endsAt ? new Date(p.endsAt).getTime() : 0
    const remaining = Math.max(0, Math.floor((endsAt - now) / 1000))
    const mm = String(Math.floor(remaining / 60)).padStart(2, '0')
    const ss = String(remaining % 60).padStart(2, '0')
    body = (
      <div>
        {p.title && <div className="song-title" style={{ fontSize: u(2.6, ds.announcementScale) }}>{p.title}</div>}
        <div className="countdown-big" style={{ fontSize: u(16, ds.announcementScale) }}>
          {mm}:{ss}
        </div>
      </div>
    )
  } else if (mode === 'media' && p.url) {
    body = p.mediaType === 'video' ? (
      <video src={p.url} autoPlay muted loop controls style={{ maxWidth: '92vw', maxHeight: '86vh' }} />
    ) : (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={p.url} alt="" style={{ maxWidth: '92vw', maxHeight: '86vh', objectFit: 'contain' }} />
    )
  } else if (mode === 'blank') {
    body = <div />
  } else {
    body = (
      <div>
        <div className="idle-logo" aria-hidden="true">
          <svg width="120" height="120" viewBox="0 0 24 24" fill="none" stroke={theme.accent} strokeWidth="1.6" strokeLinecap="round" style={{ margin: '0 auto' }}>
            <path d="M12 2v20" />
            <path d="M5 8h14" />
          </svg>
        </div>
        <div style={{ fontSize: u(3.4), fontWeight: 800 }}>{tenant.name}</div>
        <div className="idle-sub">
          Waiting for projection… use the Control console to project scripture or worship lyrics.
        </div>
      </div>
    )
  }

  const rootStyle =
    mode === 'lyrics' && p.backgroundUrl
      ? {
          backgroundImage: `linear-gradient(rgba(3,6,12,0.60), rgba(3,6,12,0.72)), url(${JSON.stringify(
            p.backgroundUrl
          )})`,
          backgroundSize: 'cover',
          backgroundPosition: 'center'
        }
      : { background: theme.background }

  return (
    <div
      className={`display-root${embedded ? ' display-embedded' : ''}`}
      style={{
        ...rootStyle,
        fontFamily: fontStack,
        textAlign: ds.align === 'left' ? 'left' : 'center'
      }}
    >
      {mode === 'lyrics' && p.backgroundAttribution && (
        <div className="display-attribution">{p.backgroundAttribution}</div>
      )}
      <div className="display-toolbar">
        {!embedded && displays.length > 1 && (
          <select
            className="input"
            style={{ width: 'auto', padding: '6px 9px', fontSize: 13 }}
            value={displayId}
            onChange={(e) => setDisplayId(e.target.value)}
            aria-label="Display"
          >
            {displays.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="btn btn-ghost" onClick={goFullscreen}>
          ⛶ Fullscreen
        </button>
        {!embedded && (
          <Link href={`/${tenant.slug}/control`} className="btn btn-ghost">
            Back to control
          </Link>
        )}
      </div>
      {body}
    </div>
  )
}
