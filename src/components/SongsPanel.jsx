'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { saveProjectionState, logHistory } from '@/lib/projection'
import { normalizeDisplaySettings } from '@/lib/displaySettings'
import { canWrite } from '@/lib/tenant'
import { startRollingCapture } from '@/lib/audio'
import AudioInputPicker, { useAudioPrefs } from '@/components/AudioInputPicker'
import { normalizeChurchPrefs, saveChurchPrefs, normalizeMicLanguages, languageLabel } from '@/lib/churchPrefs'
import { createSongTracker, buildParsedSongs, parseSongLines, rankSongs } from '@/lib/songMatch'
import { DISPLAY_THEMES, getDisplayTheme } from '@/lib/displayThemes'


// ---------- Song import parsers (convert exports from other programs) ----------
// Accepts plain-text song sheets (one song per file, or several separated by
// --- lines), CSV/TSV with Title/Author/Lyrics columns, and ChordPro files
// (.cho/.crd — chord symbols and directives are stripped). Everything lands
// in a preview list for human review before anything is saved.
function parseDelimitedText(text, delimiter) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ } else inQuotes = false
      } else field += c
    } else if (c === '"') {
      inQuotes = true
    } else if (c === delimiter) {
      row.push(field); field = ''
    } else if (c === '\n') {
      row.push(field); rows.push(row); field = ''; row = []
    } else if (c !== '\r') {
      field += c
    }
  }
  row.push(field)
  if (row.length > 1 || (row[0] || '').trim()) rows.push(row)
  return rows
}

function expandEscapedNewlines(value) {
  return String(value || '').replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n')
}

function parseDelimitedSongs(text) {
  const firstLine = (text.split(/\r?\n/).find((l) => l.trim()) || '')
  const delimiter = firstLine.includes('\t') ? '\t' : ','
  const rows = parseDelimitedText(text, delimiter).filter((r) => r.some((c) => String(c).trim()))
  if (!rows.length) return []
  const head = rows[0].map((h) => String(h).trim().toLowerCase())
  const findCol = (re) => head.findIndex((h) => re.test(h))
  const ti = findCol(/title|song|name/)
  const ai = findCol(/author|artist|composer/)
  const li = findCol(/lyric|words|text|content/)
  const ei = findCol(/english/)
  if (li < 0) return []
  return rows.slice(1)
    .map((r) => ({
      title: (ti >= 0 ? String(r[ti] || '') : '').trim() || 'Untitled song',
      author: (ai >= 0 ? String(r[ai] || '') : '').trim(),
      lyrics: expandEscapedNewlines(r[li]).trim(),
      lyricsEnglish: ei >= 0 ? expandEscapedNewlines(r[ei]).trim() : ''
    }))
    .filter((song) => song.lyrics)
}

function parseChordPro(text, fallbackTitle) {
  let title = ''
  let author = ''
  const lines = []
  for (const raw of String(text || '').split(/\r?\n/)) {
    const trimmed = raw.trim()
    const meta = trimmed.match(/^\{\s*(title|t|author|artist|composer|subtitle)\s*[:=]\s*([^}]*)\}/i)
    if (meta) {
      const key = meta[1].toLowerCase()
      if (key === 'title' || key === 't') title = meta[2].trim()
      else if (!author) author = meta[2].trim()
      continue
    }
    if (trimmed.startsWith('{')) continue
    lines.push(trimmed.replace(/\[[^\]]*\]/g, '').trim())
  }
  while (lines.length && !lines[0]) lines.shift()
  while (lines.length && !lines[lines.length - 1]) lines.pop()
  if (!title && fallbackTitle) title = fallbackTitle
  if (!title && lines.length > 2) {
    const first = lines.find((l) => l)
    if (first && first.length <= 80) {
      title = first
      const at = lines.indexOf(first)
      if (at >= 0) lines.splice(at, 1)
    }
  }
  return {
    title: title || 'Untitled song',
    author,
    lyrics: lines.join('\n').trim(),
    lyricsEnglish: ''
  }
}

function parseTextSongs(text) {
  const blocks = String(text || '')
    .split(/^\s*(?:-{3,}|={3,}|#{3,})\s*$/m)
    .map((b) => b.trim())
    .filter(Boolean)
  const list = blocks.length > 1 ? blocks : [String(text || '').trim()].filter(Boolean)
  return list
    .map((block) => {
      let title = ''
      let author = ''
      let lines = block.split(/\r?\n/).filter((ln, idx) => {
        if (idx < 4) {
          const t = ln.trim()
          const tm = t.match(/^(title|song)\s*:\s*(.+)$/i)
          if (tm) { title = tm[2].trim(); return false }
          const am = t.match(/^(author|by)\s*:\s*(.+)$/i)
          if (am) { author = am[2].trim(); return false }
        }
        return true
      })
      while (lines.length && !lines[0].trim()) lines.shift()
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
      if (!title && lines.length > 1) {
        const first = lines[0].trim()
        if (first.length <= 80 && !/[.!?]$/.test(first) && !first.includes(':')) {
          title = first
          lines = lines.slice(1)
        }
      }
      return {
        title: title || 'Untitled song',
        author,
        lyrics: lines.join('\n').trim(),
        lyricsEnglish: ''
      }
    })
    .filter((song) => song.lyrics)
}

function parseImportFile(name, text) {
  const lower = String(name || '').toLowerCase()
  const base = lower.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim()
  const titleFromName = base ? base.charAt(0).toUpperCase() + base.slice(1) : ''
  if (/\.(csv|tsv)$/.test(lower)) {
    const rows = parseDelimitedSongs(text)
    if (rows.length) return rows
  }
  const chordHits = (String(text).match(/\[[A-G][#b]?\]/g) || []).length
  if (
    /\.(cho|crd|chopro|chordpro)$/.test(lower) ||
    /^\s*\{\s*(title|t)\b/m.test(String(text)) ||
    chordHits >= 3
  ) {
    const one = parseChordPro(text, titleFromName)
    return one.lyrics ? [one] : []
  }
  const songs = parseTextSongs(text)
  if (songs.length === 1 && songs[0].title === 'Untitled song' && titleFromName) {
    songs[0].title = titleFromName
  }
  return songs
}

export default function SongsPanel({ tenant, role, user }) {
  const supabase = useMemo(() => createClient(), [])
  const writable = canWrite(role)
  // Per-church defaults (tenants.settings.prefs), same pattern as Control.
  const churchPrefs = normalizeChurchPrefs(tenant.settings)
  const micLanguages = normalizeMicLanguages(tenant)

  const [songs, setSongs] = useState([])
  const [setlists, setSetlists] = useState([])
  const [setlistId, setSetlistId] = useState('')
  const [items, setItems] = useState([])
  const [displays, setDisplays] = useState([])
  const [displayId, setDisplayId] = useState('')
  const [search, setSearch] = useState('')

  const [title, setTitle] = useState('')
  const [author, setAuthor] = useState('')
  const [lyrics, setLyrics] = useState('')
  const [lyricsEnglish, setLyricsEnglish] = useState('')
  const [importCandidates, setImportCandidates] = useState([])
  const [importBusy, setImportBusy] = useState(false)
  const [setlistTitle, setSetlistTitle] = useState('')
  const [setlistDate, setSetlistDate] = useState('')
  const [songToAdd, setSongToAdd] = useState('')

  const [nowPlaying, setNowPlaying] = useState(null) // { id, title, lines, englishLines, index }
  const [auto, setAuto] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  // Worship auto-listen engine (Sunbird STT -> songMatch tracker -> project)
  const [listening, setListening] = useState(false)
  // Mic language for worship listen: 'auto' transcribes every chunk in BOTH
  // Luganda and English and feeds the tracker whichever matches the library
  // better — mixed Luganda/English services need zero switching.
  // Per-church default from tenants.settings.prefs.
  const [langMode, setLangMode] = useState(churchPrefs.worshipLang)
  const effectiveLangMode =
    langMode === 'auto' || micLanguages.includes(langMode) ? langMode : 'auto'
  const langModeRef = useRef(effectiveLangMode)
  useEffect(() => {
    langModeRef.current = effectiveLangMode
  }, [effectiveLangMode])
  // Mic/mixer input for worship listen (shared prefs with pastor mode).
  const [audioPrefs, setAudioPrefs] = useAudioPrefs(churchPrefs.micSourceType)
  const [audioLevel, setAudioLevel] = useState(null)
  function handleAudioPrefs(next) {
    const prevMode = audioPrefs.mode
    setAudioPrefs(next)
    if (writable && next.mode !== prevMode) {
      saveChurchPrefs(tenant.id, { micSourceType: next.mode })
    }
  }
  const [heard, setHeard] = useState('')
  const [engineStatus, setEngineStatus] = useState(
    'Engine idle. Start worship listen and it will follow the singing automatically.'
  )
  const [engineHit, setEngineHit] = useState(null) // { action, confidence, title, lineIndex }
  // New-song draft capture: while armed, every heard line is collected for
  // human review before anything is saved into the library.
  const [capturingDraft, setCapturingDraft] = useState(false)
  const [draftLines, setDraftLines] = useState([])
  const [themeId, setThemeId] = useState(churchPrefs.displayTheme)
  const theme = getDisplayTheme(themeId)

  function selectTheme(id) {
    setThemeId(id)
    if (writable) saveChurchPrefs(tenant.id, { displayTheme: id })
  }

  // Worship background library (projection.worship_backgrounds, platform-global)
  const [backgrounds, setBackgrounds] = useState([])
  const [backgroundId, setBackgroundId] = useState(churchPrefs.lyricBackgroundId || '')
  const [songBackgroundId, setSongBackgroundId] = useState('')
  const selectedBackgroundRef = useRef(null)

  useEffect(() => {
    ;(async () => {
      const { data } = await supabase
        .from('worship_backgrounds')
        .select('*')
        .eq('is_active', true)
        .order('category')
        .order('sort_order')
        .limit(500)
      if (data) setBackgrounds(data)
    })()
  }, [supabase])

  const selectedBackground = backgrounds.find((b) => b.id === backgroundId) || null

  useEffect(() => {
    selectedBackgroundRef.current = selectedBackground
  }, [selectedBackground])

  function selectBackground(id) {
    setBackgroundId(id)
    if (writable) saveChurchPrefs(tenant.id, { lyricBackgroundId: id || '' })
  }

  const captureRef = useRef(null)
  const trackerRef = useRef(null)
  // Low-latency STT pipeline: up to 2 transcriptions in flight, results
  // applied to the tracker strictly in capture order, stale queued windows
  // dropped instead of letting latency snowball behind a slow response.
  const seqRef = useRef(0)
  const nextApplySeqRef = useRef(1)
  const queueRef = useRef([])
  const pendingResultsRef = useRef(new Map())
  const inFlightRef = useRef(0)
  const applyChainRef = useRef(Promise.resolve())
  const listenSessionRef = useRef(0)
  const capturingDraftRef = useRef(false)
  const songsRef = useRef([])
  const displayIdRef = useRef('')

  useEffect(() => {
    songsRef.current = songs
  }, [songs])

  useEffect(() => {
    displayIdRef.current = displayId
  }, [displayId])

  useEffect(() => {
    return () => {
      try {
        captureRef.current?.stop()
      } catch (_) {}
    }
  }, [])

  const loadSongs = useCallback(async () => {
    const { data } = await supabase
      .from('songs')
      .select('*')
      .eq('tenant_id', tenant.id)
      .order('title')
    setSongs(data || [])
    songsRef.current = data || []
    // Keep a running tracker in sync with the library (add/delete while
    // worship listen is on must not leave it matching a stale snapshot).
    trackerRef.current?.updateSongs(data || [])
    return data || []
  }, [supabase, tenant.id])

  const loadSetlists = useCallback(async () => {
    const { data } = await supabase
      .from('setlists')
      .select('*')
      .eq('tenant_id', tenant.id)
      .order('created_at', { ascending: false })
    setSetlists(data || [])
    return data || []
  }, [supabase, tenant.id])

  useEffect(() => {
    ;(async () => {
      const [songList, setlistList, disp] = await Promise.all([
        loadSongs(),
        loadSetlists(),
        supabase.from('displays').select('*').eq('tenant_id', tenant.id).order('created_at')
      ])
      if (songList[0]) setSongToAdd(songList[0].id)
      if (setlistList[0]) setSetlistId(setlistList[0].id)
      if (disp.data?.length) {
        setDisplays(disp.data)
        const def = disp.data.find((d) => d.is_default) || disp.data[0]
        if (def) setDisplayId(def.id)
      }
    })()
  }, [loadSongs, loadSetlists, supabase, tenant.id])

  useEffect(() => {
    if (!setlistId) {
      setItems([])
      return
    }
    supabase
      .from('setlist_items')
      .select('*, songs (*)')
      .eq('setlist_id', setlistId)
      .order('sort_order')
      .then(({ data }) => setItems(data || []))
  }, [supabase, setlistId])

  const filteredSongs = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return songs
    return songs.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.author || '').toLowerCase().includes(q) ||
        s.lyrics.toLowerCase().includes(q)
    )
  }, [songs, search])

  async function onImportFiles(e) {
    const files = [...(e.target.files || [])]
    e.target.value = ''
    if (!files.length) return
    setError('')
    try {
      const all = []
      for (const f of files) {
        const text = await f.text()
        for (const song of parseImportFile(f.name, text)) {
          all.push({ ...song, key: `${f.name}-${all.length}`, include: true })
        }
      }
      if (!all.length) {
        setError('No songs found in that file. Try a .txt, .csv or ChordPro export.')
        return
      }
      setImportCandidates(all)
      setStatus(`Found ${all.length} song(s) — preview them below, then import.`)
    } catch (err) {
      setError(`Could not read that file: ${err.message}`)
    }
  }

  async function importSelected() {
    if (!importCandidates.length || importBusy) return
    if (!writable) {
      setError('Your role is view-only. Operators/pastors can import songs.')
      return
    }
    setImportBusy(true)
    setError('')
    const existing = new Set(
      (songsRef.current || []).map((x) => String(x.title || '').trim().toLowerCase())
    )
    let added = 0
    let skipped = 0
    const failures = []
    for (const cand of importCandidates.filter((c) => c.include)) {
      const t = cand.title.trim()
      if (!t || !cand.lyrics.trim()) { skipped++; continue }
      if (existing.has(t.toLowerCase())) { skipped++; continue }
      const { error: insErr } = await supabase.from('songs').insert({
        tenant_id: tenant.id,
        title: t,
        author: cand.author.trim() || null,
        language: tenant.default_language || 'lug',
        lyrics: cand.lyrics.trim(),
        lyrics_english: cand.lyricsEnglish?.trim() || null,
        background_id: null,
        created_by: user.id
      })
      if (insErr) failures.push(t)
      else { added++; existing.add(t.toLowerCase()) }
    }
    setImportBusy(false)
    if (added) await loadSongs()
    setImportCandidates([])
    setStatus(
      `Imported ${added} song(s)${skipped ? ` · skipped ${skipped} duplicate/empty` : ''}${
        failures.length ? ` · failed: ${failures.slice(0, 3).join(', ')}` : ''
      }.`
    )
  }

  async function addSong(e) {
    e.preventDefault()
    setError('')
    const { error: insertError } = await supabase.from('songs').insert({
      tenant_id: tenant.id,
      title: title.trim(),
      author: author.trim() || null,
      language: tenant.default_language || 'lug',
      lyrics: lyrics.trim(),
      lyrics_english: lyricsEnglish.trim() || null,
      background_id: songBackgroundId || null,
      created_by: user.id
    })
    if (insertError) {
      setError(`Add song failed: ${insertError.message}`)
      return
    }
    setTitle('')
    setAuthor('')
    setLyrics('')
    setLyricsEnglish('')
    setSongBackgroundId('')
    const list = await loadSongs()
    if (list[0] && !songToAdd) setSongToAdd(list[0].id)
    setStatus('Song added to your church library.')
  }

  async function deleteSong(song) {
    if (!window.confirm(`Delete "${song.title}" from this church's library?`)) return
    const { error: deleteError } = await supabase.from('songs').delete().eq('id', song.id)
    if (deleteError) setError(deleteError.message)
    else {
      setSongs((s) => s.filter((x) => x.id !== song.id))
      songsRef.current = songsRef.current.filter((x) => x.id !== song.id)
      trackerRef.current?.updateSongs(songsRef.current)
      if (nowPlaying?.id === song.id) setNowPlaying(null)
    }
  }

  async function publishLyrics(np) {
    // displayIdRef (not the render-time state) so chunks processed by a
    // long-running worship-listen session publish to the display the
    // operator currently has selected.
    const targetDisplayId = displayIdRef.current || displayId || null
    await saveProjectionState(supabase, {
      tenantId: tenant.id,
      displayId: targetDisplayId,
      mode: 'lyrics',
      payload: {
        title: np.title,
        songId: np.id,
        lines: np.lines,
        englishLines: np.englishLines || [],
        theme: themeId,
        displaySettings: normalizeDisplaySettings(tenant.settings?.display),
        backgroundId: np.backgroundId || selectedBackgroundRef.current?.id || null,
        backgroundUrl: np.backgroundUrl || selectedBackgroundRef.current?.image_url || null,
        backgroundAttribution:
          np.backgroundAttribution || selectedBackgroundRef.current?.attribution || null,
        index: np.index
      },
      userId: user.id
    })
    await logHistory(supabase, {
      tenantId: tenant.id,
      displayId: targetDisplayId,
      userId: user.id,
      action: 'lyrics.projected',
      entityType: 'song',
      entityId: np.id,
      payload: { title: np.title, index: np.index }
    })
  }

  async function projectSong(song) {
    if (!writable) {
      setError('Your role is view-only. Operators/pastors can project lyrics.')
      return
    }
    const { lines, englishLines } = parseSongLines(song)
    if (!lines.length) return
    const songBg = song.background_id
      ? backgrounds.find((b) => b.id === song.background_id) || null
      : null
    const np = {
      id: song.id,
      title: song.title,
      lines,
      englishLines,
      backgroundId: songBg?.id || null,
      backgroundUrl: songBg?.image_url || null,
      backgroundAttribution: songBg?.attribution || null,
      index: 0
    }
    setNowPlaying(np)
    setAuto(false)
    // Lock the auto-listen tracker onto this song (if listening, it now
    // follows the singing line-by-line instead of auto-detecting).
    trackerRef.current = createSongTracker({
      songs: buildParsedSongs(songsRef.current.length ? songsRef.current : [song]),
      lockedSongId: song.id,
      preferSongIds: items.map((i) => i.song_id)
    })
    trackerRef.current.resetTo(song.id, 0)
    setError('')
    try {
      await publishLyrics(np)
      setStatus(`Projecting “${song.title}” — use Next/Prev or Auto-advance.`)
    } catch (e) {
      setError(`Projection failed: ${e.message}`)
    }
  }

  async function stepTo(index) {
    if (!nowPlaying) return
    const idx = Math.max(0, Math.min(nowPlaying.lines.length - 1, index))
    const np = { ...nowPlaying, index: idx }
    setNowPlaying(np)
    trackerRef.current?.resetTo(nowPlaying.id, idx)
    try {
      await publishLyrics(np)
    } catch (e) {
      setError(e.message)
    }
  }

  // --- Worship auto-listen engine -------------------------------------------
  // mic chunk -> Sunbird STT (existing server route) -> tracker.update() ->
  // if the tracker confidently moved, project the new line immediately.
  // Transcribe one rolling window. Never throws: returns { status, text }.
  async function transcribeWorshipChunk(wavBlob) {
    async function one(lang) {
      try {
        const fd = new FormData()
        fd.append('audio', wavBlob, 'chunk.wav')
        fd.append('language', lang)
        fd.append('tenantId', tenant.id)
        const res = await fetch('/api/sunbird/transcribe', { method: 'POST', body: fd })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return { status: res.status, text: '' }
        return { status: 200, text: (data.text || '').trim() }
      } catch (_) {
        return { status: 0, text: '' }
      }
    }
    // Auto mode: transcribe in this church's language pair in parallel;
    // the apply step scores both against the library and uses the better match.
    const modeNow = langModeRef.current
    if (modeNow === 'auto' && micLanguages.length > 1) {
      const results = await Promise.all(micLanguages.map((l) => one(l)))
      if (results.some((r) => r.status === 503)) return { status: 503, text: '', alt: '' }
      const primary =
        results.find((r) => r.text) || results.find((r) => r.status === 200) || results[0]
      const secondary = results.find((r) => r !== primary && r.status === 200)
      return {
        status: primary.status,
        text: primary.text,
        alt: secondary ? secondary.text : ''
      }
    }
    const r = await one(modeNow === 'auto' ? micLanguages[0] : modeNow)
    return { status: r.status, text: r.text, alt: '' }
  }

  // Apply one transcript to the tracker + projector. Runs strictly in
  // capture order via applyChainRef (see drainWorshipResults).
  async function applyWorshipTranscript(text, altText) {
      // Auto language: if the alternate-language transcript scores better
      // against the song library, feed that one to the tracker instead.
      if (altText) {
        try {
          const parsed = buildParsedSongs(songsRef.current)
          const opts = { preferSongIds: items.map((i) => i.song_id) }
          const sFor = (t) => rankSongs(t || '', parsed, opts)[0]?.metric.score || 0
          if (sFor(altText) > sFor(text)) text = altText
        } catch (_) {}
      }
      setHeard((h) => `${h} ${text}`.trim().slice(-400))
      if (capturingDraftRef.current) {
        const line = text.trim().replace(/\s+/g, ' ')
        if (line) {
          const norm = (x) => x.toLowerCase().replace(/[^a-z0-9 ]/gi, '').trim()
          setDraftLines((prev) => {
            const last = prev[prev.length - 1] || ''
            const a = norm(last)
            const b = norm(line)
            if (a && b && a === b) return prev
            if (a && b && b.includes(a)) return [...prev.slice(0, -1), line]
            if (a && b && a.includes(b)) return prev
            return [...prev, line]
          })
        }
      }
      if (!trackerRef.current) {
        trackerRef.current = createSongTracker({
          songs: buildParsedSongs(songsRef.current),
          preferSongIds: items.map((i) => i.song_id)
        })
      }
      const result = trackerRef.current.update(text)
      setEngineHit(
        result.song
          ? {
              action: result.action,
              confidence: result.metric?.confidence ?? null,
              title: result.song.title,
              lineIndex: result.lineIndex
            }
          : null
      )
      if (result.action === 'song' || result.action === 'line') {
        const np = {
          id: result.song.id,
          title: result.song.title,
          lines: result.song.lines,
          englishLines: result.song.englishLines,
          index: result.lineIndex
        }
        setNowPlaying(np)
        setAuto(false)
        try {
          await publishLyrics(np)
          setEngineStatus(`🎶 Following “${np.title}” — line ${np.index + 1}/${np.lines.length}.`)
        } catch (e) {
          setEngineStatus(`Detected “${np.title}” but projection failed: ${e.message}`)
        }
      } else if (result.action === 'pending') {
        setEngineStatus(
          `Possible “${result.song.title}” (line ${(result.lineIndex ?? 0) + 1}) — confirming with the next chunk…`
        )
      } else if (result.action === 'stay') {
        setEngineStatus(
          result.reason === 'same-line'
            ? 'Locked on the current line — listening for the next one…'
            : 'Listening to the worship… no new line matched yet.'
        )
      } else {
        setEngineStatus(
          'Listening… singing not matched to your library yet (mic near the worship team helps).'
        )
      }
  }

  // Apply completed transcriptions in capture-sequence order. A 503 means
  // Sunbird is not configured: stop the session cleanly (as before).
  function drainWorshipResults() {
    while (pendingResultsRef.current.has(nextApplySeqRef.current)) {
      const seq = nextApplySeqRef.current
      const result = pendingResultsRef.current.get(seq)
      pendingResultsRef.current.delete(seq)
      nextApplySeqRef.current += 1
      if (result.skipped) continue
      if (result.status === 503) {
        listenSessionRef.current += 1
        queueRef.current = []
        pendingResultsRef.current.clear()
        captureRef.current?.stop()
        captureRef.current = null
        setListening(false)
        setEngineStatus(
          'Sunbird is not configured yet (add SUNBIRD_API_TOKEN in .env.local, then restart the server). Manual Prev/Next and the timer still work.'
        )
        break
      }
      if (result.status !== 200) {
        if (result.status) {
          setEngineStatus(`Transcription hiccup (${result.status}) — still listening…`)
        }
        continue
      }
      if (!result.text && !result.alt) {
        setEngineStatus('Listening… no words heard in that window yet.')
        continue
      }
      const text = result.text
      const alt = result.alt || ''
      applyChainRef.current = applyChainRef.current
        .then(() => applyWorshipTranscript(text, alt))
        .catch(() => {})
    }
  }

  // Keep up to 2 Sunbird requests in flight so one slow response cannot
  // serialize (and delay) every window behind it.
  function pumpWorshipQueue() {
    while (inFlightRef.current < 2 && queueRef.current.length) {
      const job = queueRef.current.shift()
      inFlightRef.current += 1
      transcribeWorshipChunk(job.wavBlob)
        .then((result) => {
          if (job.sessionId !== listenSessionRef.current) return
          pendingResultsRef.current.set(job.seq, result)
          drainWorshipResults()
        })
        .catch(() => {
          if (job.sessionId !== listenSessionRef.current) return
          pendingResultsRef.current.set(job.seq, { status: 0, text: '' })
          drainWorshipResults()
        })
        .finally(() => {
          inFlightRef.current = Math.max(0, inFlightRef.current - 1)
          if (job.sessionId === listenSessionRef.current) pumpWorshipQueue()
        })
    }
  }

  function enqueueWorshipChunk(wavBlob) {
    const job = { seq: ++seqRef.current, wavBlob, sessionId: listenSessionRef.current }
    queueRef.current.push(job)
    // Backlog guard: rolling windows overlap, so a waiting window that has
    // been overtaken by newer audio is redundant. Drop the oldest waiting
    // windows (marked skipped so sequencing stays intact) instead of
    // letting the screen fall seconds behind the singing.
    while (queueRef.current.length > 3) {
      const dropped = queueRef.current.shift()
      pendingResultsRef.current.set(dropped.seq, { status: 200, text: '', skipped: true })
    }
    drainWorshipResults()
    pumpWorshipQueue()
  }

  function toggleDraftCapture() {
    if (!writable) return
    const next = !capturingDraftRef.current
    capturingDraftRef.current = next
    setCapturingDraft(next)
    if (next) {
      setDraftLines([])
      setEngineStatus(
        listening
          ? 'Capturing a new-song draft — sing the song through; every heard line is collected below for review.'
          : 'Draft capture armed — press “Start worship listen”, then sing the new song through.'
      )
    } else {
      setEngineStatus('Draft capture paused — review the collected lines below before saving.')
    }
  }

  function clearDraft() {
    setDraftLines([])
  }

  function useDraftAsSong() {
    if (!draftLines.length) return
    setLyrics(draftLines.join('\n'))
    capturingDraftRef.current = false
    setCapturingDraft(false)
    setDraftLines([])
    setEngineStatus('Draft copied into the Add a song form — check the words, add the title, then save.')
    document.getElementById('add-song-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    document.getElementById('add-song-title')?.focus()
  }

  async function toggleListen() {
    if (!writable) {
      setError('Your role is view-only. Operators/pastors can run worship listen.')
      return
    }
    if (listening) {
      listenSessionRef.current += 1 // ignore late STT completions from this session
      queueRef.current = []
      pendingResultsRef.current.clear()
      inFlightRef.current = 0
      applyChainRef.current = Promise.resolve()
      captureRef.current?.stop()
      captureRef.current = null
      capturingDraftRef.current = false
      setCapturingDraft(false)
      setListening(false)
      setAudioLevel(null)
      setEngineStatus('Worship listen stopped. Manual controls remain available.')
      return
    }
    const parsed = buildParsedSongs(songsRef.current)
    if (!parsed.length && !capturingDraftRef.current) {
      setError(
        'Your song library is empty — add a song first, or arm “Capture as new-song draft” to record your first song by ear.'
      )
      return
    }
    trackerRef.current = createSongTracker({
      songs: parsed,
      lockedSongId: nowPlaying?.id || null,
      preferSongIds: items.map((i) => i.song_id)
    })
    if (nowPlaying) trackerRef.current.resetTo(nowPlaying.id, nowPlaying.index || 0)
    setAuto(false)
    setHeard('')
    setEngineHit(null)
    listenSessionRef.current += 1
    seqRef.current = 0
    nextApplySeqRef.current = 1
    queueRef.current = []
    pendingResultsRef.current.clear()
    inFlightRef.current = 0
    applyChainRef.current = Promise.resolve()
    try {
      // Rolling 5s windows every 2s (was: disjoint 8s blocks) — a sung line
      // reaches Sunbird within ~2s instead of up to 8s, and overlapping
      // windows keep lines whole across boundaries.
      const capture = startRollingCapture((wav) => enqueueWorshipChunk(wav), {
        intervalMs: 2000,
        windowMs: 5000,
        mode: audioPrefs.mode,
        deviceId: audioPrefs.deviceId,
        onLevel: setAudioLevel
      })
      await capture.ready
      captureRef.current = capture
      setListening(true)
      setEngineStatus(
        nowPlaying
          ? `Locked on “${nowPlaying.title}” — following the singing line by line… (rolling 5s windows, checked every 2s)`
          : 'Auto-detect ON — start singing and the engine will find the song in your library. (rolling 5s windows, checked every 2s)'
      )
    } catch (e) {
      setError(`Microphone error: ${e.message}`)
      setEngineStatus('Could not start worship listen. Check microphone permission.')
    }
  }

  // Auto-advance timer: fallback only. While worship listen is ON, the
  // engine (not the clock) decides when lines change.
  useEffect(() => {
    if (!auto || !nowPlaying || listening) return
    if (nowPlaying.index >= nowPlaying.lines.length - 1) {
      setAuto(false)
      return
    }
    const t = setTimeout(() => {
      stepTo(nowPlaying.index + 1)
    }, 4000)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, nowPlaying])

  async function createSetlist(e) {
    e.preventDefault()
    setError('')
    const { data, error: insertError } = await supabase
      .from('setlists')
      .insert({
        tenant_id: tenant.id,
        title: setlistTitle.trim(),
        service_date: setlistDate || null,
        created_by: user.id
      })
      .select('*')
      .single()
    if (insertError) {
      setError(`Create setlist failed: ${insertError.message}`)
      return
    }
    setSetlistTitle('')
    setSetlistDate('')
    await loadSetlists()
    setSetlistId(data.id)
    setStatus('Setlist created.')
  }

  async function addToSetlist() {
    if (!setlistId || !songToAdd) return
    setError('')
    const { error: insertError } = await supabase.from('setlist_items').insert({
      tenant_id: tenant.id,
      setlist_id: setlistId,
      song_id: songToAdd,
      sort_order: items.length
    })
    if (insertError) {
      setError(`Add to setlist failed: ${insertError.message}`)
      return
    }
    const { data } = await supabase
      .from('setlist_items')
      .select('*, songs (*)')
      .eq('setlist_id', setlistId)
      .order('sort_order')
    setItems(data || [])
  }

  async function removeItem(itemId) {
    await supabase.from('setlist_items').delete().eq('id', itemId)
    setItems((it) => it.filter((x) => x.id !== itemId))
  }

  return (
    <div>
      <div className="tenant-title">
        <h1>Songs &amp; setlists</h1>
        <span className="badge">{songs.length} songs</span>
      </div>
      <p className="muted">
        Your church&apos;s worship library. Project a song and step through its lines — or build a
        setlist for the service first.
      </p>
      {error && <div className="alert alert-error">⚠ {error}</div>}
      {status && !error && <div className="alert alert-success">{status}</div>}

      <div className="card">
        <div className="inline-form">
          <label className="field grow" style={{ marginBottom: 0 }}>
            <span>Projector / display</span>
            <select className="input" value={displayId} onChange={(e) => setDisplayId(e.target.value)}>
              {displays.length === 0 && <option value="">Default display</option>}
              {displays.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.is_default ? ' (default)' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="field grow" style={{ marginBottom: 0 }}>
            <span>Search songs</span>
            <input
              className="input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Title, author or lyric…"
            />
          </label>
        </div>
        <div className="theme-swatches" style={{ marginTop: 14 }}>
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
        <div style={{ marginTop: 16 }}>
          <div className="box-label">
            🖼 Lyric background · {backgrounds.length} saved in database
          </div>
          <div className="bg-strip">
            <button
              type="button"
              className={`bg-thumb bg-none ${!backgroundId ? 'active' : ''}`}
              onClick={() => selectBackground('')}
              title="No photo background — theme gradient only"
            >
              None
            </button>
            {backgrounds.slice(0, 80).map((b) => (
              <button
                key={b.id}
                type="button"
                className={`bg-thumb ${b.id === backgroundId ? 'active' : ''}`}
                onClick={() => selectBackground(b.id)}
                title={`${b.category} · ${b.title} · ${b.attribution || ''}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={b.thumbnail_url || b.image_url} alt={b.title} loading="lazy" />
              </button>
            ))}
          </div>
          {selectedBackground && (
            <p className="muted small" style={{ marginTop: 6, marginBottom: 0 }}>
              Selected: <strong>{selectedBackground.title}</strong> · {selectedBackground.category}
              {selectedBackground.attribution ? ` · ${selectedBackground.attribution}` : ''}
            </p>
          )}
        </div>
      </div>

      <section className="card console-panel">
        <h2>
          🎙 Worship auto-listen engine
          {listening && (
            <span className="badge badge-red">
              <span className="pulse-dot" /> LISTENING
            </span>
          )}
          {engineHit?.confidence != null && (
            <span className="badge badge-gold">
              {engineHit.action} · {Math.round(engineHit.confidence * 100)}% match
              {engineHit.title ? ` · ${engineHit.title}` : ''}
            </span>
          )}
        </h2>
        <p className="muted small">
          The same Sunbird ear as pastor mode, tuned for singing: microphone (rolling
          5-second windows every 2 seconds, so lines are caught within seconds of being sung) →
          Sunbird transcription → match against <strong>your</strong> song library (active setlist songs
          win ties) → the current lyric line projects itself. Project a song first and the engine{' '}
          <strong>locks</strong> to it and only advances lines; start with nothing projected and it{' '}
          <strong>auto-detects</strong> the song (needs two agreeing chunks, or one strong match —
          so a stray phrase during prayer can&apos;t hijack the screen). Tip: mic near the worship
          team / PA feed works best, and a Sunbird token must be set on the server. For a{' '}
          <strong>brand-new song</strong>, turn on “Capture as new-song draft”, sing it through,
          then review the collected lines before saving.
        </p>
        {!writable && (
          <p className="muted small">Viewers can&apos;t run worship listen — operators/pastors can.</p>
        )}
        <div className="btn-row" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className={`btn btn-rec ${listening ? 'on' : ''}`}
            onClick={toggleListen}
            disabled={!writable}
          >
            {listening ? '■ Stop worship listen' : '● Start worship listen'}
          </button>
          <button
            type="button"
            className={capturingDraft ? 'btn btn-rec on' : 'btn btn-ghost'}
            onClick={toggleDraftCapture}
            disabled={!writable}
            title="AI listens and collects every line as a draft. Nothing is saved until you review it below and save from the Add a song form."
          >
            {capturingDraft ? '■ Capturing draft…' : '● Capture as new-song draft'}
          </button>
          {listening && engineHit?.title && (
            <span className="muted small" style={{ alignSelf: 'center' }}>
              Tracking: {engineHit.title} · line {(engineHit.lineIndex ?? -1) + 1}
            </span>
          )}
        </div>
        <AudioInputPicker
          prefs={audioPrefs}
          onPrefsChange={handleAudioPrefs}
          level={audioLevel}
          disabled={!writable}
          active={listening}
        />
        <div className="btn-row" style={{ marginBottom: 12, alignItems: 'center' }}>
          <span className="muted small">Mic language:</span>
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
                if (writable) saveChurchPrefs(tenant.id, { worshipLang: v })
              }}
              title={
                v === 'auto'
                  ? 'Every chunk is transcribed in this church\'s languages; the better library match wins.'
                  : `Always transcribe as ${label}`
              }
            >
              {label}
            </button>
          ))}
        </div>
        <div className="box-label">Engine status</div>
        <div className="transcript-box" style={{ minHeight: 56 }}>
          {engineStatus}
        </div>
        {heard && (
          <>
            <div className="box-label" style={{ marginTop: 12 }}>
              Last heard (Sunbird transcript)
            </div>
            <div className="transcript-box eng" style={{ minHeight: 56 }}>
              {heard}
            </div>
          </>
        )}
        {(capturingDraft || draftLines.length > 0) && (
          <>
            <div className="box-label" style={{ marginTop: 12 }}>
              New-song draft — heard so far ({draftLines.length} lines)
            </div>
            <div className="transcript-box" style={{ minHeight: 56, whiteSpace: 'pre-wrap' }}>
              {draftLines.length
                ? draftLines.join('\n')
                : 'Listening… lines will appear here as they are heard.'}
            </div>
            <div className="btn-row" style={{ marginTop: 10 }}>
              <button
                type="button"
                className="btn btn-gold"
                disabled={!writable || !draftLines.length}
                onClick={useDraftAsSong}
              >
                Review & save as new song →
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={!draftLines.length}
                onClick={clearDraft}
              >
                Clear draft
              </button>
            </div>
            <p className="muted small" style={{ marginTop: 8, marginBottom: 0 }}>
              Nothing is saved yet. Review and clean the words, add the title, then save from
              the Add a song form.
            </p>
          </>
        )}
      </section>

      <div className="console-grid">
        <section className="card console-panel purple">
          <h2>
            Library <span className="badge">{songs.length} songs</span>
          </h2>
          {filteredSongs.length === 0 && (
            <p className="muted">No songs match. Add one with the form →</p>
          )}
          {filteredSongs.map((s) => (
            <div key={s.id} className="song-row">
              <div>
                <strong>{s.title}</strong>
                {s.author && <span className="muted"> — {s.author}</span>}
                <div className="muted small">
                  {s.lyrics.split('\n').filter(Boolean).length} lines · {s.language}
                </div>
              </div>
              <div className="row-actions">
                {writable && (
                  <>
                    <button type="button" className="btn btn-gold btn-sm" onClick={() => projectSong(s)}>
                      ▶ Project
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => deleteSong(s)}>
                      Delete
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}


        </section>

        <section className="console-panel">
          <div className="panel-head blue">
            <span>🎥 Lyric preview</span>
            <span className="badge">
              {nowPlaying ? `${nowPlaying.index + 1} / ${nowPlaying.lines.length}` : 'No song'}
            </span>
          </div>
          <div className="panel-body">
            <div
              className="monitor-preview lyric-monitor"
              style={
                nowPlaying?.backgroundUrl || selectedBackground?.image_url
                  ? {
                      backgroundImage: `linear-gradient(rgba(4,6,12,0.58), rgba(4,6,12,0.7)), url(${JSON.stringify(
                        nowPlaying?.backgroundUrl || selectedBackground.image_url
                      )})`,
                      backgroundSize: 'cover',
                      backgroundPosition: 'center'
                    }
                  : { background: theme.background }
              }
            >
              {nowPlaying ? (
                <>
                  <div className="monitor-ref" style={{ color: theme.accent }}>
                    {nowPlaying.title}
                  </div>
                  <div className="lyric-preview-line">{nowPlaying.lines[nowPlaying.index]}</div>
                  {nowPlaying.englishLines?.[nowPlaying.index] && (
                    <div className="monitor-eng" style={{ textAlign: 'center', marginTop: 10 }}>
                      {nowPlaying.englishLines[nowPlaying.index]}
                    </div>
                  )}
                  {nowPlaying.lines[nowPlaying.index + 1] && (
                    <div className="lyric-next-line">
                      Next: {nowPlaying.lines[nowPlaying.index + 1]}
                    </div>
                  )}
                </>
              ) : (
                <div className="muted" style={{ textAlign: 'center', paddingTop: 56 }}>
                  Project a song from the library — the current line appears here in the projector
                  theme before (and as) it goes on screen.
                </div>
              )}
            </div>
            {nowPlaying && (
              <>
                <div className="btn-row" style={{ marginBottom: 0 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => stepTo(nowPlaying.index - 1)}
                  >
                    ‹ Prev
                  </button>
                  <span className="muted" style={{ alignSelf: 'center' }}>
                    {nowPlaying.index + 1} / {nowPlaying.lines.length}
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => stepTo(nowPlaying.index + 1)}
                  >
                    Next ›
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${auto ? 'btn-danger' : 'btn-gold'}`}
                    onClick={() => setAuto((a) => !a)}
                    disabled={listening}
                    title={listening ? 'Worship listen is driving line changes' : undefined}
                  >
                    {auto ? '⏸ Auto on' : '▶ Auto-advance'}
                  </button>
                </div>
                <p className="muted small" style={{ marginTop: 10, marginBottom: 0 }}>
                  Worship auto-listen (above) follows the actual singing via Sunbird. This
                  4-second timer is only a fallback when listening is off or unavailable.
                </p>
              </>
            )}
          </div>
        </section>

        <aside>
          <section className="card console-panel amber" style={{ marginBottom: 16 }}>
            <h2>Import songs</h2>
            {!writable && <p className="muted small">Viewers can’t import songs.</p>}
            <p className="muted small">
              Convert songs from another program: upload <strong>.txt</strong>,{' '}
              <strong>.csv</strong> or <strong>ChordPro (.cho)</strong> exports — separate songs
              with a <code>---</code> line in text files, or use Title/Lyrics columns in CSV.
              Preview first; nothing is saved until you import.
            </p>
            <label className="field">
              <span>Song files</span>
              <input
                type="file"
                className="input"
                multiple
                accept=".txt,.csv,.tsv,.cho,.crd,.chopro,.chordpro,.md"
                onChange={onImportFiles}
                disabled={!writable}
              />
            </label>
            {importCandidates.length > 0 && (
              <>
                <div className="box-label">
                  Preview — check titles, then import (
                  {importCandidates.filter((c) => c.include).length} selected)
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 360, overflow: 'auto' }}>
                  {importCandidates.map((cand) => (
                    <div key={cand.key} style={{ border: '1px solid var(--line)', borderRadius: 8, padding: 10 }}>
                      <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                        <input
                          type="checkbox"
                          checked={cand.include}
                          onChange={(e) =>
                            setImportCandidates((prev) =>
                              prev.map((x) => (x.key === cand.key ? { ...x, include: e.target.checked } : x))
                            )
                          }
                        />
                        <input
                          className="input"
                          style={{ flex: 1 }}
                          value={cand.title}
                          aria-label="Song title"
                          onChange={(e) =>
                            setImportCandidates((prev) =>
                              prev.map((x) => (x.key === cand.key ? { ...x, title: e.target.value } : x))
                            )
                          }
                        />
                      </label>
                      <div className="muted small">
                        {cand.author ? `${cand.author} · ` : ''}
                        {cand.lyrics.split('\n').filter(Boolean).length} lines
                      </div>
                      <div className="muted small" style={{ marginTop: 4 }}>
                        {cand.lyrics.split('\n').filter(Boolean).slice(0, 2).join(' / ')}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="btn-row" style={{ marginTop: 12 }}>
                  <button
                    type="button"
                    className="btn btn-gold"
                    disabled={!writable || importBusy || !importCandidates.some((c) => c.include)}
                    onClick={importSelected}
                  >
                    {importBusy ? 'Importing…' : 'Import selected songs'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={importBusy}
                    onClick={() => setImportCandidates([])}
                  >
                    Cancel
                  </button>
                </div>
              </>
            )}
          </section>

          <section className="card console-panel amber">
            <h2>Add a song</h2>
            {!writable && <p className="muted small">Viewers can&apos;t add songs.</p>}
            <form id="add-song-form" onSubmit={addSong}>
              <label className="field">
                <span>Title</span>
                <input id="add-song-title" className="input" required value={title} onChange={(e) => setTitle(e.target.value)} disabled={!writable} />
              </label>
              <label className="field">
                <span>Author (optional)</span>
                <input className="input" value={author} onChange={(e) => setAuthor(e.target.value)} disabled={!writable} />
              </label>
              <label className="field">
                <span>Lyrics — one line per slide</span>
                <textarea className="input" required rows={6} value={lyrics} onChange={(e) => setLyrics(e.target.value)} disabled={!writable} />
              </label>
              <label className="field">
                <span>English lyrics (optional)</span>
                <textarea className="input" rows={3} value={lyricsEnglish} onChange={(e) => setLyricsEnglish(e.target.value)} disabled={!writable} />
              </label>
              <label className="field">
                <span>Background for this song (optional)</span>
                <select
                  className="input"
                  value={songBackgroundId}
                  onChange={(e) => setSongBackgroundId(e.target.value)}
                  disabled={!writable}
                >
                  <option value="">None — use the picker/theme above</option>
                  {[...new Set(backgrounds.map((b) => b.category))].map((cat) => (
                    <optgroup key={cat} label={cat}>
                      {backgrounds
                        .filter((b) => b.category === cat)
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.title}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <button type="submit" className="btn btn-gold" disabled={!writable}>
                Add song
              </button>
            </form>
          </section>

          <section className="card console-panel">
            <h2>Setlists</h2>
            <form onSubmit={createSetlist} style={{ marginBottom: 14 }}>
              <label className="field">
                <span>New setlist title</span>
                <input
                  className="input"
                  required
                  value={setlistTitle}
                  onChange={(e) => setSetlistTitle(e.target.value)}
                  placeholder="e.g. Sunday morning worship"
                  disabled={!writable}
                />
              </label>
              <label className="field">
                <span>Service date (optional)</span>
                <input className="input" type="date" value={setlistDate} onChange={(e) => setSetlistDate(e.target.value)} disabled={!writable} />
              </label>
              <button type="submit" className="btn btn-ghost btn-sm" disabled={!writable}>
                Create setlist
              </button>
            </form>

            {setlists.length > 0 && (
              <>
                <label className="field">
                  <span>Active setlist</span>
                  <select className="input" value={setlistId} onChange={(e) => setSetlistId(e.target.value)}>
                    {setlists.map((sl) => (
                      <option key={sl.id} value={sl.id}>
                        {sl.title}
                        {sl.service_date ? ` (${sl.service_date})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                {items.map((item, i) => (
                  <div key={item.id} className="list-row">
                    <span>
                      <span className="muted">{i + 1}.</span> {item.songs?.title || 'Song'}
                    </span>
                    <span className="row-actions">
                      {item.songs && writable && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => projectSong(item.songs)}>
                          ▶
                        </button>
                      )}
                      {writable && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeItem(item.id)}>
                          Remove
                        </button>
                      )}
                    </span>
                  </div>
                ))}
                {items.length === 0 && <p className="muted small">No songs in this setlist yet.</p>}
                <div className="inline-form" style={{ marginTop: 12 }}>
                  <select className="input grow" value={songToAdd} onChange={(e) => setSongToAdd(e.target.value)} disabled={!writable}>
                    {songs.map((s) => (
                      <option key={s.id} value={s.id}>{s.title}</option>
                    ))}
                  </select>
                  <button type="button" className="btn btn-gold btn-sm" onClick={addToSetlist} disabled={!writable || !songToAdd}>
                    + Add song
                  </button>
                </div>
              </>
            )}
          </section>
        </aside>
      </div>
    </div>
  )
}
