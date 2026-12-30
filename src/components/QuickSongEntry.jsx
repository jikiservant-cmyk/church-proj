'use client'

// "Song kitchen" for the left (prep) pane of the live console: type a song's
// lyrics here, save them into the church library, and project them straight
// to the projector window on the right. The full Songs page remains the
// place for backgrounds, setlists and worship auto-listen.

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { canWrite } from '@/lib/tenant'
import { saveProjectionState, logHistory } from '@/lib/projection'
import { parseSongLines } from '@/lib/songMatch'
import { normalizeDisplaySettings } from '@/lib/displaySettings'
import { normalizeChurchPrefs } from '@/lib/churchPrefs'

export default function QuickSongEntry({ tenant, role, user, displayId = '' }) {
  const supabase = useMemo(() => createClient(), [])
  const writable = canWrite(role)

  const [title, setTitle] = useState('')
  const [author, setAuthor] = useState('')
  const [lyrics, setLyrics] = useState('')
  const [lyricsEnglish, setLyricsEnglish] = useState('')
  const [recent, setRecent] = useState([])
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function loadRecent() {
    const { data } = await supabase
      .from('songs')
      .select('*')
      .eq('tenant_id', tenant.id)
      .order('created_at', { ascending: false })
      .limit(6)
    if (data) setRecent(data)
  }

  useEffect(() => {
    loadRecent()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, tenant.id])

  async function saveSong(e) {
    e.preventDefault()
    setError('')
    setStatus('')
    if (!writable) {
      setError('Your role is view-only. Operators/pastors can save songs.')
      return
    }
    if (!title.trim() || !lyrics.trim()) {
      setError('Give the song a title and at least one lyric line.')
      return
    }
    setBusy(true)
    const { error: insertError } = await supabase.from('songs').insert({
      tenant_id: tenant.id,
      title: title.trim(),
      author: author.trim() || null,
      language: tenant.default_language || 'lug',
      lyrics: lyrics.trim(),
      lyrics_english: lyricsEnglish.trim() || null,
      created_by: user.id
    })
    setBusy(false)
    if (insertError) {
      setError(`Could not save the song: ${insertError.message}`)
      return
    }
    setTitle('')
    setAuthor('')
    setLyrics('')
    setLyricsEnglish('')
    setStatus('Song saved to your church library. Project it from the list below, or manage it on the Songs page.')
    loadRecent()
  }

  async function projectSong(song) {
    setError('')
    setStatus('')
    if (!writable) {
      setError('Your role is view-only. Operators/pastors can project lyrics.')
      return
    }
    const { lines, englishLines } = parseSongLines(song)
    if (!lines.length) {
      setError('That song has no lyric lines to project.')
      return
    }
    try {
      await saveProjectionState(supabase, {
        tenantId: tenant.id,
        displayId: displayId || null,
        mode: 'lyrics',
        payload: {
          title: song.title,
          songId: song.id,
          lines,
          englishLines: englishLines || [],
          theme: normalizeChurchPrefs(tenant.settings).displayTheme,
          backgroundId: null,
          backgroundUrl: null,
          backgroundAttribution: null,
          index: 0,
          displaySettings: normalizeDisplaySettings(tenant.settings?.display)
        },
        userId: user.id
      })
      await logHistory(supabase, {
        tenantId: tenant.id,
        displayId: displayId || null,
        userId: user.id,
        action: 'lyrics.projected',
        entityType: 'song',
        entityId: song.id,
        payload: { title: song.title, index: 0, via: 'console-quick-entry' }
      })
      setStatus(`Projecting “${song.title}” — watch the projector window on the right.`)
    } catch (err) {
      setError(`Projection failed: ${err.message}`)
    }
  }

  return (
    <section className="console-panel" id="quick-song-entry">
      <div className="panel-head purple">
        <span>🎶 Song kitchen — add &amp; save a song</span>
      </div>
      <div className="panel-body">
        {!writable && (
          <p className="muted small">Viewers can&apos;t add songs. Operators/pastors can.</p>
        )}
        {error && <div className="alert alert-error">⚠ {error}</div>}
        {status && !error && <div className="alert alert-success">{status}</div>}
        <form onSubmit={saveSong}>
          <label className="field">
            <span>Title</span>
            <input
              className="input"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Tukutendereze Katonda"
              disabled={!writable}
            />
          </label>
          <label className="field">
            <span>Author (optional)</span>
            <input
              className="input"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              placeholder="Who wrote it?"
              disabled={!writable}
            />
          </label>
          <label className="field">
            <span>Lyrics — one line per slide</span>
            <textarea
              className="input"
              rows={5}
              required
              value={lyrics}
              onChange={(e) => setLyrics(e.target.value)}
              placeholder={'Tukutendereze Katonda wange\nYesu mulungi waffe...'}
              disabled={!writable}
            />
          </label>
          <label className="field">
            <span>English lyrics (optional)</span>
            <textarea
              className="input"
              rows={3}
              value={lyricsEnglish}
              onChange={(e) => setLyricsEnglish(e.target.value)}
              placeholder={'We praise our God always\nJesus is our saviour...'}
              disabled={!writable}
            />
          </label>
          <div className="btn-row" style={{ marginBottom: 0 }}>
            <button type="submit" className="btn btn-gold" disabled={!writable || busy}>
              {busy ? 'Saving…' : '💾 Save song to library'}
            </button>
            <Link href={`/${tenant.slug}/songs`} className="btn btn-ghost">
              Full Songs page ↗
            </Link>
          </div>
        </form>

        {recent.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <div className="box-label">Recently saved — tap Project to send it right</div>
            {recent.map((s) => (
              <div key={s.id} className="list-row">
                <div>
                  <strong>{s.title}</strong>
                  <div className="muted small">
                    {s.lyrics.split('\n').filter(Boolean).length} lines · {s.language}
                  </div>
                </div>
                {writable && (
                  <div className="row-actions">
                    <button
                      type="button"
                      className="btn btn-gold btn-sm"
                      onClick={() => projectSong(s)}
                    >
                      ▶ Project
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
