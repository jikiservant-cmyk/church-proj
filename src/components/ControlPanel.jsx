'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { startCapture } from '@/lib/audio'
import AudioInputPicker, { useAudioPrefs } from '@/components/AudioInputPicker'
import { normalizeChurchPrefs, saveChurchPrefs, normalizeMicLanguages, languageLabel } from '@/lib/churchPrefs'
import { rankVerses, searchVerses } from '@/lib/verseMatch'
import { saveProjectionState, logHistory } from '@/lib/projection'
import { canWrite } from '@/lib/tenant'
import { DISPLAY_THEMES, getDisplayTheme } from '@/lib/displayThemes'
import DisplayScreen from '@/components/DisplayScreen'
import QuickSongEntry from '@/components/QuickSongEntry'
import { normalizeDisplaySettings } from '@/lib/displaySettings'

export default function ControlPanel({ tenant, role, user }) {
  const supabase = useMemo(() => createClient(), [])
  const writable = canWrite(role)
  // Per-church defaults (tenants.settings.prefs) — hydration-safe because
  // the tenant prop is identical on server and client first render.
  const churchPrefs = normalizeChurchPrefs(tenant.settings)
  // This church's mic language pair (profile defaults) drives Auto mode
  // and the toggle labels instead of a fixed Luganda+English pair.
  const micLanguages = normalizeMicLanguages(tenant)

  const [displays, setDisplays] = useState([])
  const [displayId, setDisplayId] = useState('')
  const [services, setServices] = useState([])
  const [serviceId, setServiceId] = useState('')
  const [verses, setVerses] = useState([])

  const [recording, setRecording] = useState(false)
  const captureRef = useRef(null)
  // Mic/mixer input: source type ('room'|'direct'), deviceId, live level.
  // Remembered per laptop so a USB mixer/interface just works next Sunday.
  const [audioPrefs, setAudioPrefs] = useAudioPrefs(churchPrefs.micSourceType)
  const [audioLevel, setAudioLevel] = useState(null)
  function handleAudioPrefs(next) {
    const prevMode = audioPrefs.mode
    setAudioPrefs(next)
    if (writable && next.mode !== prevMode) {
      saveChurchPrefs(tenant.id, { micSourceType: next.mode })
    }
  }
  const [transcript, setTranscript] = useState('')
  const [transcriptLang, setTranscriptLang] = useState('')
  // Pastor mic language: 'auto' transcribes chunks in Luganda + English and
  // keeps whichever matches the verse library better. Per-church default.
  const [langMode, setLangMode] = useState(churchPrefs.pastorLang)
  const effectiveLangMode =
    langMode === 'auto' || micLanguages.includes(langMode) ? langMode : 'auto'
  const [english, setEnglish] = useState('')
  const [matches, setMatches] = useState([])
  const [manual, setManual] = useState('')
  const [manualResults, setManualResults] = useState([])
  const [annTitle, setAnnTitle] = useState('')
  const [annBody, setAnnBody] = useState('')
  const [status, setStatus] = useState('Ready. Pick a display, then start listening or search a verse.')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  // BibleShow-style deck: projector theme + Reference/Browser (bible_texts)
  const [themeId, setThemeId] = useState(churchPrefs.displayTheme)
  const [translations, setTranslations] = useState([])
  const [lugTranslationId, setLugTranslationId] = useState('')
  const [engTranslationId, setEngTranslationId] = useState('')
  const [books, setBooks] = useState([])
  const [refBookId, setRefBookId] = useState(43) // John / Yokaana
  const [refChapter, setRefChapter] = useState(3)
  const [refVerse, setRefVerse] = useState(16)
  const [verseOptions, setVerseOptions] = useState([])
  const [refPreview, setRefPreview] = useState(null) // { lug, eng, reference }

  const sourceLang = tenant.default_language || 'lug'
  const targetLang = tenant.secondary_language || 'eng'
  const selectedDisplay = displays.find((d) => d.id === displayId)
  // Fall back to the default/first display until the picker state settles, so a
  // fast click never projects into the void (display_id = null).
  const effectiveDisplayId =
    displayId || displays.find((d) => d.is_default)?.id || displays[0]?.id || ''

  useEffect(() => {
    let active = true
    ;(async () => {
      const [disp, serv, vers, trans, bks] = await Promise.all([
        supabase.from('displays').select('*').eq('tenant_id', tenant.id).order('created_at'),
        supabase.from('services').select('*').eq('tenant_id', tenant.id).order('scheduled_at', { ascending: false }).limit(20),
        supabase
          .from('bible_verses')
          .select('*')
          .or(`tenant_id.is.null,tenant_id.eq.${tenant.id}`)
          .order('book')
          .order('chapter')
          .order('verse')
          .limit(2000),
        supabase.from('bible_translations').select('*').order('language').order('name'),
        supabase.from('bible_books').select('*').order('id')
      ])
      if (!active) return
      if (disp.data) {
        setDisplays(disp.data)
        const def = disp.data.find((d) => d.is_default) || disp.data[0]
        if (def) setDisplayId(def.id)
      }
      if (serv.data) {
        setServices(serv.data)
        const live = serv.data.find((s) => s.status === 'live')
        if (live) setServiceId(live.id)
      }
      if (vers.data) setVerses(vers.data)
      if (vers.error) setError(`Could not load verses: ${vers.error.message}`)
      if (trans.data?.length) {
        setTranslations(trans.data)
        const lugT = trans.data.find((t) => t.code === 'lug-olcb') || trans.data.find((t) => t.language === 'lug' && t.is_default)
        const engT = trans.data.find((t) => t.code === 'eng-web') || trans.data.find((t) => t.language === 'eng' && t.is_default)
        if (lugT) setLugTranslationId(lugT.id)
        if (engT) setEngTranslationId(engT.id)
      }
      if (bks.data?.length) {
        setBooks(bks.data)
        const john = bks.data.find((b) => b.name_en === 'John')
        if (john) setRefBookId(john.id)
      }
    })()
    return () => {
      active = false
      if (captureRef.current) captureRef.current.stop()
    }
  }, [supabase, tenant.id])

  const theme = getDisplayTheme(themeId)
  const selectedBook = books.find((b) => b.id === refBookId) || null
  const lugTranslation = translations.find((t) => t.id === lugTranslationId) || null
  const engTranslation = translations.find((t) => t.id === engTranslationId) || null

  function selectTheme(id) {
    setThemeId(id)
    if (writable) saveChurchPrefs(tenant.id, { displayTheme: id })
  }

  // Verse numbers for the selected book+chapter (Luganda text drives the list)
  useEffect(() => {
    if (!lugTranslationId || !refBookId) return
    let active = true
    ;(async () => {
      const { data } = await supabase
        .from('bible_texts')
        .select('verse')
        .eq('translation_id', lugTranslationId)
        .eq('book_id', refBookId)
        .eq('chapter', refChapter)
        .order('verse')
      if (!active) return
      const verses = (data || []).map((r) => r.verse)
      setVerseOptions(verses)
      if (verses.length && !verses.includes(refVerse)) setRefVerse(verses[0])
    })()
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, lugTranslationId, refBookId, refChapter])

  // Preview text for the selected reference in both languages
  useEffect(() => {
    if (!lugTranslationId || !refBookId) return
    let active = true
    ;(async () => {
      const fetchOne = (tid) =>
        tid
          ? supabase
              .from('bible_texts')
              .select('text,reference,reference_lug')
              .eq('translation_id', tid)
              .eq('book_id', refBookId)
              .eq('chapter', refChapter)
              .eq('verse', refVerse)
              .maybeSingle()
          : Promise.resolve({ data: null })
      const [l, e] = await Promise.all([fetchOne(lugTranslationId), fetchOne(engTranslationId)])
      if (!active) return
      setRefPreview({
        lug: l.data?.text || '',
        eng: e.data?.text || '',
        reference: l.data?.reference_lug || l.data?.reference || e.data?.reference || ''
      })
    })()
    return () => {
      active = false
    }
  }, [supabase, lugTranslationId, engTranslationId, refBookId, refChapter, refVerse])

  async function toggleRecord() {
    setError('')
    if (recording) {
      captureRef.current?.stop()
      captureRef.current = null
      setRecording(false)
      setAudioLevel(null)
      setStatus('Stopped listening.')
      return
    }
    try {
      const capture = startCapture(async (wavBlob) => {
        setStatus('Transcribing audio chunk…')
        try {
          async function transcribeOne(lang) {
            const fd = new FormData()
            fd.append('audio', wavBlob, 'chunk.wav')
            fd.append('language', lang)
            fd.append('tenantId', tenant.id)
            const res = await fetch('/api/sunbird/transcribe', { method: 'POST', body: fd })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(data.error || `Transcription failed (${res.status})`)
            return (data.text || '').trim()
          }
          let text = ''
          let usedLang = micLanguages[0]
          // Verse corpora exist for the loaded pair (bible_verses.luganda /
          // .english). Other STT languages still transcribe + display;
          // they simply have no verse corpus to auto-match against yet.
          const corpusFor = (lang) =>
            lang === 'lug'
              ? verses
              : lang === 'eng'
                ? verses.map((v) => ({ ...v, luganda: v.english }))
                : []
          const topScore = (t, corpus) => rankVerses(t, corpus)[0]?.score || 0
          if (effectiveLangMode === 'auto' && micLanguages.length > 1) {
            const results = await Promise.all(
              micLanguages.map(async (lang) => ({
                lang,
                text: await transcribeOne(lang).catch(() => '')
              }))
            )
            let best = null
            for (const r of results) {
              if (!r.text) continue
              const score = topScore(r.text, corpusFor(r.lang))
              if (!best || score > best.score) best = { ...r, score }
            }
            const chosen = best || results.find((r) => r.text) || results[0]
            text = chosen?.text || ''
            usedLang = chosen?.lang || micLanguages[0]
          } else {
            usedLang = effectiveLangMode === 'auto' ? micLanguages[0] : effectiveLangMode
            text = await transcribeOne(usedLang)
          }
          if (text) {
            setTranscript((t) => (t ? `${t} ${text}` : text))
            setTranscriptLang(usedLang)
            setStatus('Listening… speak the scripture reference or verse.')
          }
        } catch (e) {
          setError(`Transcription error: ${e.message}`)
          setStatus('Live transcription unavailable — manual verse search still works.')
        }
      }, { mode: audioPrefs.mode, deviceId: audioPrefs.deviceId, onLevel: setAudioLevel })
      await capture.ready
      captureRef.current = capture
      setRecording(true)
      setStatus('Listening to the pastor…')
    } catch (e) {
      setError(`Microphone error: ${e.message}`)
    }
  }

  async function doTranslate() {
    if (!transcript.trim()) return
    setError('')
    setStatus('Translating…')
    try {
      const res = await fetch('/api/sunbird/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: transcript,
          sourceLanguage: transcriptLang || sourceLang,
          targetLanguage: targetLang,
          tenantId: tenant.id
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `Translation failed (${res.status})`)
      setEnglish(data.translation || '')
      setStatus('Translated.')
    } catch (e) {
      setError(e.message)
    }
  }

  function findVerse() {
    // English transcripts rank against the English verse text, Luganda
    // transcripts against the Luganda text (rankVerses scores v.luganda).
    const corpus =
      transcriptLang === 'eng' ? verses.map((v) => ({ ...v, luganda: v.english })) : verses
    const ranked = rankVerses(transcript, corpus)
    setMatches(ranked)
    setManualResults([])
    setStatus(
      ranked.length
        ? `Found ${ranked.length} candidate verse(s) — tap one to project it.`
        : 'No verse match yet. Speak more scripture, or search manually below.'
    )
  }

  function doManualSearch() {
    const results = searchVerses(verses, manual)
    setManualResults(results)
    setMatches([])
    setStatus(results.length ? `${results.length} verse(s) found.` : 'No verses match that search.')
  }

  async function project(mode, payload, action, entityType, entityId) {
    if (!writable) {
      setError('Your role is view-only. Operators/pastors can project.')
      return false
    }
    payload = {
      ...payload,
      theme: themeId,
      displaySettings: normalizeDisplaySettings(tenant.settings?.display)
    }
    setBusy(true)
    setError('')
    try {
      await saveProjectionState(supabase, {
        tenantId: tenant.id,
        displayId: effectiveDisplayId || null,
        serviceId: serviceId || null,
        mode,
        payload,
        userId: user.id
      })
      await logHistory(supabase, {
        tenantId: tenant.id,
        serviceId: serviceId || null,
        displayId: effectiveDisplayId || null,
        userId: user.id,
        action,
        entityType,
        entityId,
        payload
      })
      setStatus(
        mode === 'scripture'
          ? `Projecting ${payload.reference} → ${selectedDisplay?.name || 'default display'}`
          : `Screen updated (${mode}) → ${selectedDisplay?.name || 'default display'}`
      )
      return true
    } catch (e) {
      setError(`Projection failed: ${e.message}`)
      return false
    } finally {
      setBusy(false)
    }
  }

  async function projectVerse(v) {
    const ok = await project(
      'scripture',
      { reference: v.reference, luganda: v.luganda, english: v.english, verseId: v.id },
      'scripture.projected',
      'bible_verse',
      v.id
    )
    if (ok) setMatches((ms) => ms.map((m) => (m.v.id === v.id ? { ...m, projected: true } : m)))
  }

  async function projectReference() {
    if (!refPreview?.lug && !refPreview?.eng) return
    const reference =
      refPreview.reference || `${selectedBook?.name_lug || ''} ${refChapter}:${refVerse}`.trim()
    await project(
      'scripture',
      {
        reference,
        luganda: refPreview.lug || '',
        english: refPreview.eng || '',
        verseId: null,
        translations: { lug: lugTranslation?.code || null, eng: engTranslation?.code || null }
      },
      'scripture.projected',
      'bible_text',
      `${refBookId}:${refChapter}:${refVerse}`
    )
  }

  async function saveTranscript() {
    if (!transcript.trim()) return
    setError('')
    const { error: insertError } = await supabase.from('transcripts').insert({
      tenant_id: tenant.id,
      service_id: serviceId || null,
      user_id: user.id,
      luganda_text: transcript,
      english_text: english || null,
      matched_verse_id: matches[0]?.v?.id || null,
      language: sourceLang
    })
    if (insertError) setError(`Save transcript failed: ${insertError.message}`)
    else setStatus('Transcript saved to this church’s service log.')
  }

  function openDisplay() {
    const qs = displayId ? `?displayId=${displayId}` : ''
    window.open(`/${tenant.slug}/display${qs}`, 'church_display', 'width=1280,height=720')
  }

  const previewVerse = matches[0]?.v || manualResults[0] || null

  return (
    <div>
      <div className="tenant-title">
        <h1>Control console</h1>
        <span className="badge">{verses.length} verses loaded</span>
        {recording && (
          <span className="badge badge-red">
            <span className="pulse-dot" /> LIVE
          </span>
        )}
      </div>
      <p className="muted">
        {tenant.name} — <strong>left is the kitchen</strong> (prepare scripture, songs &amp; announcements),{' '}
        <strong>right is the projector output</strong> (exactly what the audience sees). Project from the left
        and it appears on the right instantly.
      </p>

      {!writable && (
        <div className="alert alert-info">
          You&apos;re signed in as <strong>viewer</strong> (read-only). Projection controls are
          enabled for owners, admins, operators and pastors.
        </div>
      )}
      {error && <div className="alert alert-error">⚠ {error}</div>}
      {status && !error && <div className="alert alert-info">{status}</div>}

      <div className="live-console">
        <div className="prep-pane">
      <div className="card kitchen-selects">
        <div className="form-row" style={{ marginBottom: 0 }}>
          <label className="field">
            <span>Projector / display</span>
            <select className="input" value={displayId} onChange={(e) => setDisplayId(e.target.value)}>
              {displays.length === 0 && <option value="">Default display</option>}
              {displays.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.is_default ? ' (default)' : ''}
                  {d.location ? ` — ${d.location}` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Service (optional)</span>
            <select className="input" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
              <option value="">No specific service</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                  {s.scheduled_at ? ` — ${new Date(s.scheduled_at).toLocaleString()}` : ''}
                  {s.status === 'live' ? ' (LIVE)' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="prep-stack">
        <aside id="reference-panel" className="console-panel">
          <div className="panel-head purple">
            <span>Reference</span>
            <span className="badge">{books.length} books</span>
          </div>
          <div className="panel-body">
            <label className="field">
              <span>Luganda version</span>
              <select
                className="input"
                value={lugTranslationId}
                onChange={(e) => setLugTranslationId(e.target.value)}
              >
                {translations
                  .filter((t) => t.language === 'lug')
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              <span>English version</span>
              <select
                className="input"
                value={engTranslationId}
                onChange={(e) => setEngTranslationId(e.target.value)}
              >
                {translations
                  .filter((t) => t.language === 'eng')
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
              </select>
            </label>
            <div className="box-label">Book · Ekitabo</div>
            <div className="book-list">
              {books.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className={`book-item ${b.id === refBookId ? 'active' : ''}`}
                  onClick={() => {
                    setRefBookId(b.id)
                    setRefChapter(1)
                    setRefVerse(1)
                  }}
                >
                  {b.name_lug} <span className="book-en">· {b.name_en}</span>
                </button>
              ))}
            </div>
            <p className="muted small" style={{ marginTop: 10, marginBottom: 0 }}>
              Full library from `projection.bible_texts` — pick chapter &amp; verse in the Browser
              panel →
            </p>
          </div>
        </aside>

        <section className="console-panel">
          <div className="panel-head blue">
            <span>Prep preview — not on screen yet</span>
            <span className="badge">{selectedDisplay?.name || 'Default display'}</span>
          </div>
          <div className="panel-body">
            <div className="monitor-preview" style={{ background: theme.background }}>
              {previewVerse ? (
                <>
                  <div className="monitor-ref" style={{ color: theme.accent }}>
                    {previewVerse.reference}
                  </div>
                  <div className="monitor-cols">
                    <div className="monitor-lug">{previewVerse.luganda}</div>
                    <div className="monitor-eng">{previewVerse.english}</div>
                  </div>
                </>
              ) : refPreview?.lug || refPreview?.eng ? (
                <>
                  <div className="monitor-ref" style={{ color: theme.accent }}>
                    {refPreview.reference || 'Reference'}
                  </div>
                  <div className="monitor-cols">
                    <div className="monitor-lug">{refPreview.lug}</div>
                    <div className="monitor-eng">{refPreview.eng}</div>
                  </div>
                </>
              ) : (
                <div className="muted" style={{ textAlign: 'center', paddingTop: 56 }}>
                  Pick a reference on the left, speak a verse, or tap a result — it appears here
                  before it hits the projector.
                </div>
              )}
            </div>
            <h2>Pastor audio → scripture</h2>
          <AudioInputPicker
            prefs={audioPrefs}
            onPrefsChange={handleAudioPrefs}
            level={audioLevel}
            active={recording}
          />
          <div className="btn-row">
            <button
              type="button"
              className={`btn btn-rec ${recording ? 'on' : ''}`}
              onClick={toggleRecord}
            >
              {recording ? '■ Stop listening' : '● Start listening'}
            </button>
            <button type="button" className="btn" disabled={!transcript || busy} onClick={doTranslate}>
              Translate → English
            </button>
            <button type="button" className="btn" disabled={!transcript || busy} onClick={findVerse}>
              Find verse
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!transcript}
              onClick={saveTranscript}
            >
              Save transcript
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setTranscript('')
                setTranscriptLang('')
                setEnglish('')
                setMatches([])
                setManualResults([])
              }}
            >
              Clear
            </button>
          </div>
          <div className="btn-row" style={{ marginTop: 8, alignItems: 'center' }}>
            <span className="muted small">Pastor mic language:</span>
            {[
              ['auto', `Auto (${micLanguages.map(languageLabel).join(' + ')})`],
              ...micLanguages.map((c) => [c, languageLabel(c)])
            ].map(([v, label]) => (
              <button
                key={v}
                type="button"
                className={effectiveLangMode === v ? 'btn' : 'btn-ghost'}
                onClick={() => {
                  setLangMode(v)
                  if (writable) saveChurchPrefs(tenant.id, { pastorLang: v })
                }}
                title={
                  v === 'auto'
                    ? 'Every chunk is transcribed in this church\'s languages; the better verse match wins.'
                    : `Always transcribe as ${label}`
                }
              >
                {label}
              </button>
            ))}
          </div>

          <div className="box-label">Live transcript ({sourceLang.toUpperCase()})</div>
          <div className="transcript-box">
            {transcript || (
              <span className="muted">
                Press “Start listening” and allow microphone access. The pastor&apos;s words will
                appear here — try citing a reference like “Yokana 3:16” or read the verse aloud.
              </span>
            )}
          </div>

          <div className="box-label" style={{ marginTop: 16 }}>
            Translation ({targetLang.toUpperCase()})
          </div>
          <div className="transcript-box eng">
            {english || <span className="muted">Auto-translation appears here…</span>}
          </div>

          </div>
        </section>

        <aside id="browser-panel" className="console-panel panel-browser">
          <div className="panel-head amber">
            <span>Browser</span>
            <span className="badge">Chapter · Verse</span>
          </div>
          <div className="panel-body">
            <div className="box-label">
              {selectedBook ? `${selectedBook.name_lug} — ${selectedBook.name_en}` : 'Book'} · chapter
            </div>
            <div className="chip-grid">
              {Array.from({ length: selectedBook?.chapters_count || 0 }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`chip-btn ${n === refChapter ? 'active' : ''}`}
                  onClick={() => {
                    setRefChapter(n)
                    setRefVerse(1)
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
            <div className="box-label" style={{ marginTop: 14 }}>
              Verse
            </div>
            <div className="chip-grid">
              {verseOptions.map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`chip-btn ${n === refVerse ? 'active' : ''}`}
                  onClick={() => setRefVerse(n)}
                >
                  {n}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-gold"
              style={{ width: '100%', marginTop: 14 }}
              disabled={busy || !writable || (!refPreview?.lug && !refPreview?.eng)}
              onClick={projectReference}
            >
              ▶ Project{' '}
              {refPreview?.reference || `${selectedBook?.name_lug || ''} ${refChapter}:${refVerse}`}
            </button>

            <div className="box-label" style={{ marginTop: 20 }}>
              Manual verse search
            </div>
            <div className="inline-form">
              <div className="grow">
                <input
                  className="input"
                  placeholder="Reference or keyword — e.g. Yokana 3:16, shepherd, Mukama…"
                  value={manual}
                  onChange={(e) => setManual(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && doManualSearch()}
                />
              </div>
              <button type="button" className="btn btn-ghost" onClick={doManualSearch}>
                Search
              </button>
            </div>

            <h3 style={{ marginTop: 22 }}>Tap a verse to project</h3>
          {matches.length === 0 && manualResults.length === 0 && (
            <p className="muted">
              Candidate verses from the live transcript — or your manual search results — will
              appear here. Tap one and it goes straight to the projector.
            </p>
          )}
          {matches.map(({ v, score, reason, projected }) => (
            <button
              type="button"
              key={`m-${v.id}`}
              className="verse-card"
              onClick={() => projectVerse(v)}
              disabled={busy || !writable}
            >
              <span className="match-score">
                {projected ? 'ON SCREEN' : `match ${score}`}
              </span>
              <span className="ref">{v.reference}</span>
              {reason && <div className="small muted">{reason}</div>}
              <div className="lug">{v.luganda}</div>
            </button>
          ))}
          {manualResults.map((v) => (
            <button
              type="button"
              key={`s-${v.id}`}
              className="verse-card"
              onClick={() => projectVerse(v)}
              disabled={busy || !writable}
            >
              <span className="ref">{v.reference}</span>
              <div className="lug">{v.luganda}</div>
              <div className="eng">{v.english}</div>
            </button>
          ))}

          <h3 style={{ marginTop: 22 }}>Quick announcement</h3>
          <label className="field">
            <span>Title</span>
            <input
              className="input"
              value={annTitle}
              onChange={(e) => setAnnTitle(e.target.value)}
              placeholder="e.g. Offering"
            />
          </label>
          <label className="field">
            <span>Message</span>
            <textarea
              className="input"
              rows={3}
              value={annBody}
              onChange={(e) => setAnnBody(e.target.value)}
              placeholder="Any announcement to show on screen…"
            />
          </label>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy || !writable || (!annTitle && !annBody)}
            onClick={() =>
              project(
                'announcement',
                { title: annTitle, body: annBody },
                'announcement.projected',
                'announcement',
                null
              )
            }
          >
            Project announcement
          </button>
          </div>
        </aside>

        <QuickSongEntry tenant={tenant} role={role} user={user} displayId={effectiveDisplayId} />
      </div>
        </div>

        <section className="card projector-pane" aria-label="Projector output">
          <div className="projector-head">
            <span className="program-tag">Program</span>
            <span className="projector-tag">
              <span className="pulse-dot" /> PROJECTOR OUTPUT
            </span>
            <span className="muted small">Upper right = exactly what the audience sees</span>
          </div>
          <div className="projector-frame">
            <DisplayScreen tenant={tenant} initialDisplayId={effectiveDisplayId} variant="embedded" />
          </div>
          <div className="btn-row projector-actions" style={{ marginBottom: 0 }}>
            <button type="button" className="btn btn-gold" onClick={openDisplay}>
              Open Display ↗
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => project('blank', {}, 'screen.blank', 'projection_state', tenant.id)}
            >
              Blank screen
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => project('idle', {}, 'screen.idle', 'projection_state', tenant.id)}
            >
              Idle screen
            </button>
          </div>
          <div id="theme-deck" className="theme-swatches" style={{ marginTop: 14 }}>
            <span className="theme-label">🎨 Projector theme:</span>
            {DISPLAY_THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                title={t.label}
                aria-label={t.label}
                className={`theme-swatch ${t.id === themeId ? 'active' : ''}`}
                style={{ background: t.background }}
                onClick={() => selectTheme(t.id)}
              />
            ))}
            <span className="muted small">{theme.label}</span>
          </div>
          <p className="muted small" style={{ marginTop: 12, marginBottom: 0 }}>
            Prepare on the left (the kitchen) — project it and it appears here instantly, mirrored to
            the real Display window for the projector screen. Fonts &amp; text sizes live in{' '}
            <a href={`/${tenant.slug}/settings#display-settings`}>Settings → Display &amp; fonts</a>.
          </p>
        </section>
      </div>
    </div>
  )
}
