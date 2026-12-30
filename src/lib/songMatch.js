// Worship lyric-matching engine (the "song ear").
//
// Pipeline: mic chunk -> Sunbird Luganda STT (server route) -> transcript ->
// this module -> { song, lineIndex } -> project that line. Pure functions +
// a small stateful tracker, so it is unit-testable without a browser
// (see scripts/test_song_match.mjs).
//
// Two operating modes:
//  1. LOCKED — the operator already projected a song. The tracker stays on
//     that song and only advances the line (monotonic-ish: repeats of the
//     previous line and chorus returns are allowed, wild backward jumps to
//     an identical earlier line are not chosen over the in-window repeat).
//  2. AUTO-DETECT — nothing projected (e.g. worship team starts freely).
//     Every chunk is matched against the whole library (setlist songs are
//     preferred on ties). A song only locks after TWO consecutive chunks
//     agree on song+line, or ONE strong match — so a stray phrase heard
//     during prayer doesn't hijack the screen mid-sermon.
//
// Matching reuses the verseMatch normalization/tokenization (Luganda-aware
// stopwords, length filter) so spoken/sung Luganda behaves consistently.

import { tokenize } from './verseMatch.js'

// Split a DB song row into per-slide lines. Blank lines in the stored lyrics
// are section breaks, not slides, so they are dropped; English lines are
// aligned by position among the non-empty lines (the library editor stores
// one line per slide in both languages).
export function parseSongLines(song) {
  const lugLines = (song?.lyrics || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const engNonEmpty = (song?.lyrics_english || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const lines = lugLines
  const englishLines = lugLines.map((_, i) => engNonEmpty[i] || '')
  return { lines, englishLines }
}

// Normalize raw DB songs (or already-parsed ones) into the shape the tracker
// works with: { id, title, lines, englishLines }.
export function buildParsedSongs(songs = []) {
  return (songs || [])
    .map((s) => {
      if (!s) return null
      if (Array.isArray(s.lines) && s.lines.length) {
        return {
          id: s.id,
          title: s.title || 'Untitled song',
          lines: s.lines,
          englishLines: s.englishLines || s.lines.map(() => '')
        }
      }
      const { lines, englishLines } = parseSongLines(s)
      if (!lines.length) return null
      return { id: s.id, title: s.title || 'Untitled song', lines, englishLines }
    })
    .filter(Boolean)
}

function uniqueBigrams(tokens) {
  const out = new Set()
  for (let i = 0; i < tokens.length - 1; i++) out.add(tokens[i] + ' ' + tokens[i + 1])
  return out
}

// Score one transcript chunk against one lyric line.
// hits      = distinct content words shared
// bigramHits= distinct adjacent word-pairs shared (phrase evidence — STT
//             word-order errors still leave most bigrams intact)
// confidence= hits relative to the smaller side, 0..1
export function scoreLine(transcript, line) {
  const tTokens = tokenize(transcript)
  const lTokens = tokenize(line)
  if (!tTokens.length || !lTokens.length) {
    return { score: 0, hits: 0, bigramHits: 0, confidence: 0, lineTokens: lTokens.length }
  }
  const tSet = new Set(tTokens)
  const lSet = new Set(lTokens)
  let hits = 0
  for (const w of lSet) if (tSet.has(w)) hits++

  const tb = uniqueBigrams(tTokens)
  const lb = uniqueBigrams(lTokens)
  let bigramHits = 0
  for (const b of lb) if (tb.has(b)) bigramHits++

  const confidence = Math.min(1, hits / Math.max(1, Math.min(tSet.size, lSet.size)))
  return {
    score: hits + bigramHits * 2,
    hits,
    bigramHits,
    confidence,
    lineTokens: lSet.size
  }
}

// Is this metric good enough to act on? Deliberately conservative: short
// lines can pass with 2 words + a phrase hit; longer lines need 3-5 words.
export function isAcceptable(m) {
  if (!m) return false
  if (m.hits >= 5) return true
  if (m.hits >= 4 && m.confidence >= 0.5) return true
  if (m.hits >= 3 && m.bigramHits >= 1) return true
  if (m.hits >= 2 && m.bigramHits >= 1 && m.lineTokens <= 6) return true
  return false
}

// One chunk matching 4+ words in a row is strong enough to auto-detect a
// song in a single chunk; anything less must be confirmed by the next chunk.
export function isStrong(m) {
  return Boolean(m && m.hits >= 4 && m.bigramHits >= 1 && m.confidence >= 0.6)
}

// Rank lyric lines of one song for a transcript. `fromIndex` restricts the
// search window (locked mode). Returns acceptable candidates best-first.
export function rankLines(transcript, lines, { fromIndex = 0 } = {}) {
  const out = []
  for (let i = Math.max(0, fromIndex); i < lines.length; i++) {
    const metric = scoreLine(transcript, lines[i])
    if (isAcceptable(metric)) out.push({ lineIndex: i, metric })
  }
  out.sort((a, b) => b.metric.score - a.metric.score || a.lineIndex - b.lineIndex)
  return out
}

// Rank whole songs for a transcript (auto-detect mode). Each song is scored
// by its best-matching line; preferred songs (the active setlist) win ties.
export function rankSongs(transcript, parsedSongs, { preferSongIds = [] } = {}) {
  const preferred = new Set(preferSongIds)
  const out = []
  // Accept raw DB songs or already-parsed ones.
  for (const song of buildParsedSongs(parsedSongs || [])) {
    let best = null
    for (let i = 0; i < song.lines.length; i++) {
      const metric = scoreLine(transcript, song.lines[i])
      if (!best || metric.score > best.metric.score) best = { lineIndex: i, metric }
    }
    if (best && isAcceptable(best.metric)) {
      out.push({
        song,
        lineIndex: best.lineIndex,
        metric: best.metric,
        sortKey: best.metric.score + (preferred.has(song.id) ? 1.5 : 0)
      })
    }
  }
  out.sort((a, b) => b.sortKey - a.sortKey || b.metric.confidence - a.metric.confidence)
  return out
}

// Stateful tracker. Feed it one STT chunk at a time via update(); it answers
// { action: 'none'|'pending'|'song'|'line'|'stay', ... }.
export function createSongTracker({ songs = [], lockedSongId = null, preferSongIds = [] } = {}) {
  let library = buildParsedSongs(songs)
  let currentSongId = lockedSongId || null
  let currentLineIndex = -1
  let pending = null // auto-detect confirmation { songId, lineIndex, count }
  let pendingNext = null // next-song confirmation at end-of-song { songId, lineIndex, count }

  const findSong = (id) => library.find((s) => s.id === id) || null

  function state() {
    return { currentSongId, currentLineIndex, pending, pendingNext }
  }

  function resetTo(songId, lineIndex = 0) {
    currentSongId = songId || null
    currentLineIndex = lineIndex
    pending = null
    pendingNext = null
    return state()
  }

  function clearLock() {
    currentSongId = null
    currentLineIndex = -1
    pending = null
    pendingNext = null
    return state()
  }

  function updateSongs(nextSongs) {
    library = buildParsedSongs(nextSongs)
    if (currentSongId && !findSong(currentSongId)) clearLock()
    return state()
  }

  function update(transcript) {
    if (!transcript?.trim()) {
      return { action: 'none', reason: 'empty-transcript', ...state() }
    }

    // ---- LOCKED MODE: stay on the chosen song, track the line ----
    if (currentSongId) {
      const song = findSong(currentSongId)
      if (!song) {
        clearLock()
        return { action: 'none', reason: 'locked-song-missing', ...state() }
      }
      // End-of-song hand-off: once the FINAL line is reached, a strong match
      // to a DIFFERENT song on two consecutive chunks switches lock to that
      // song (the worship team has moved on). Mid-song this can never fire,
      // and repeating the last chorus line keeps matching the current song,
      // which resets the hand-off counter below.
      if (currentLineIndex >= song.lines.length - 1 && currentLineIndex >= 0) {
        const global = rankSongs(transcript, library, { preferSongIds })
        const topOther = global.find((g) => g.song.id !== song.id)
        if (topOther && isStrong(topOther.metric)) {
          const agrees =
            pendingNext &&
            pendingNext.songId === topOther.song.id &&
            Math.abs(pendingNext.lineIndex - topOther.lineIndex) <= 1
          pendingNext = agrees
            ? { songId: topOther.song.id, lineIndex: topOther.lineIndex, count: pendingNext.count + 1 }
            : { songId: topOther.song.id, lineIndex: topOther.lineIndex, count: 1 }
          if (pendingNext.count >= 2) {
            currentSongId = topOther.song.id
            currentLineIndex = topOther.lineIndex
            pending = null
            pendingNext = null
            return {
              action: 'song',
              reason: 'auto-advanced-next-song',
              song: topOther.song,
              lineIndex: currentLineIndex,
              metric: topOther.metric
            }
          }
        } else {
          pendingNext = null
        }
      } else {
        pendingNext = null
      }
      // Window starts one line back so a repeated previous line still hits,
      // but we never prefer an identical chorus line from long ago.
      const windowFrom = Math.max(0, currentLineIndex - 1)
      let candidates = rankLines(transcript, song.lines, { fromIndex: windowFrom })
      let scope = 'window'
      if (!candidates.length) {
        candidates = rankLines(transcript, song.lines, { fromIndex: 0 })
        scope = 'global'
      }
      if (!candidates.length) {
        return { action: 'stay', reason: 'no-line-match', song, lineIndex: currentLineIndex, ...state() }
      }
      const topScore = candidates[0].metric.score
      // Among near-tied lines (identical chorus repeats), take the earliest
      // one at/after the window start — that is the line actually being sung.
      const near = candidates.find((c) => c.metric.score >= topScore * 0.9 && c.lineIndex >= windowFrom)
      const chosen = near || candidates[0]
      if (chosen.lineIndex === currentLineIndex) {
        return { action: 'stay', reason: 'same-line', song, lineIndex: currentLineIndex, metric: chosen.metric, ...state() }
      }
      currentLineIndex = chosen.lineIndex
      pending = null
      pendingNext = null
      return {
        action: 'line',
        reason: scope === 'window' ? 'locked-line-match' : 'locked-line-global-match',
        song,
        lineIndex: currentLineIndex,
        metric: chosen.metric
      }
    }

    // ---- AUTO-DETECT MODE: identify the song first, then lock ----
    const ranked = rankSongs(transcript, library, { preferSongIds })
    if (!ranked.length) {
      pending = null
      return { action: 'none', reason: 'no-song-match', ...state() }
    }
    const top = ranked[0]
    const agrees =
      pending &&
      pending.songId === top.song.id &&
      Math.abs(pending.lineIndex - top.lineIndex) <= 1
    pending = agrees
      ? { songId: top.song.id, lineIndex: top.lineIndex, count: pending.count + 1 }
      : { songId: top.song.id, lineIndex: top.lineIndex, count: 1 }

    if (pending.count >= 2 || isStrong(top.metric)) {
      currentSongId = top.song.id
      currentLineIndex = top.lineIndex
      pending = null
      return {
        action: 'song',
        reason: isStrong(top.metric) ? 'auto-detected-strong' : 'auto-detected-confirmed',
        song: top.song,
        lineIndex: currentLineIndex,
        metric: top.metric
      }
    }
    return {
      action: 'pending',
      reason: 'awaiting-confirmation',
      song: top.song,
      lineIndex: top.lineIndex,
      metric: top.metric,
      pendingCount: pending.count
    }
  }

  return { update, resetTo, clearLock, updateSongs, getState: state }
}
