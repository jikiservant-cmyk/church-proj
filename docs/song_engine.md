# Worship song engine — how auto-lyrics work

_Implemented 2026-12-29. Code: `src/lib/songMatch.js` (pure matching core) +
the “Worship auto-listen engine” card in `src/components/SongsPanel.jsx`.
Logic test: `node scripts/test_song_match.mjs` (30/30 passing)._

## The problem
During worship, nobody wants an operator clicking Next through lyrics while
also running sound. The pastor side already listens (mic → Sunbird Luganda
STT → verse match → project). The song engine reuses that exact ear, tuned
for singing instead of preaching.

## Pipeline (rolling windows: 5s of audio every 2s)
```
mic (src/lib/audio.js startRollingCapture — PCM ring buffer, WAV-encoded)
  → rolling window → POST /api/sunbird/transcribe   (existing route, token server-side)
  → transcript text
  → songMatch tracker.update(text)            (src/lib/songMatch.js)
  → { song, lineIndex, confidence }
  → saveProjectionState(mode:'lyrics', payload:{ title, songId, lines,
        englishLines, index })                  (existing projection.js)
  → Display screen (Realtime) shows Luganda line + English line beneath
```
Up to 2 Sunbird transcriptions run in flight (one slow response can't
serialize everything behind it), but results are applied to the tracker
strictly in capture order, and if more than 3 windows queue up behind a slow
response the oldest waiting windows are dropped (they overlap newer audio
anyway) instead of letting the screen fall seconds behind the singing.
Manual Prev/Next and manual Project re-sync the tracker (`resetTo`), so the
engine and the operator never fight: whoever acted last wins, immediately.

### Latency (tuned 2026-12-29)
Previously: disjoint 8s blocks → a line waited 0–8s just for its block to
close, then STT, then display (typical total ~4–10s after the line started,
worse when a line was split across blocks). Now: a line is included in a
window sent every ~2s, windows overlap so lines stay whole across
boundaries, and transcription runs 2-deep. Expected typical total is now
~2s window wait + Sunbird turnaround + <1s to the projector. **Live-measured
2026-12-29** with a real Luganda clip (Yokaana 3 audio, trimmed to WAV):
direct STT 12s clip 4.3s warm (first-ever call 24s — cold start), 5s clip
3.1s; via the app route 12s clip 4.9s; translation ~1.6–2.3s. So locked-mode
line changes land roughly **5–8s after a line starts** in practice, with the
floor set by Sunbird. Same live test fixed two route bugs: Sunbird returns
the transcript as `audio_transcription` (route now reads it), and translation
moved from `/tasks/nllb_translate` (now HTTP 405) to `/tasks/translate` with
the result at `output.translated_text`. Pastor mode still uses the original
8s `startCapture` — speech segmentation there is fine at 8s.

## Matching core (`songMatch.js`)
Luganda-aware normalization/tokenization is reused from `verseMatch.js`
(same stopword handling), then:

- `parseSongLines(song)` — stored lyrics are one line per slide; blank lines
  are section breaks and are dropped. English lyrics align by position among
  non-empty lines.
- `scoreLine(transcript, line)` — distinct content-word hits + shared
  adjacent word-pairs (“bigrams”, i.e. phrase evidence) → `score`, plus a
  0–1 `confidence` (hits relative to the smaller side).
- `isAcceptable` — conservative gates: ≥5 word hits, or ≥4 hits at ≥50%
  confidence, or ≥3 hits with a phrase hit, or a short line with 2 hits + a
  phrase hit. `isStrong` (≥4 hits + phrase + ≥60%) can act in one chunk.

### Tracker modes
1. **Locked mode** — operator projected a song first (the recommended way to
   run a planned setlist). The tracker stays on that song. It searches a
   window starting one line back (repeat-the-last-line still matches), then
   the whole song (chorus returns / restarts). Among near-tied identical
   chorus lines it picks the earliest in-window occurrence — the one actually
   being sung — instead of jumping back to the first chorus. One confident
   chunk advances the line; unmatched chunks simply hold the current line.
   **End-of-song hand-off:** only once the *final* line is reached, two
   consecutive strong chunks matching a *different* song switch the lock to
   that song — the team has moved on and the screen follows hands-free.
   Mid-song this can never fire (verified by test), and repeating the last
   chorus resets the hand-off counter. The tracker library also refreshes
   live when songs are added/deleted in the panel while listening.
2. **Auto-detect mode** — nothing projected (free worship). Every chunk is
   matched against the whole tenant library; songs in the active setlist win
   ties (`rankSongs` prefer list). A song locks only after **two consecutive
   chunks** agree on song+line (±1 line), or **one strong chunk**. This stops
   a quoted lyric during prayer/announcements from hijacking the screen.

After locking in auto-detect mode, the tracker behaves like locked mode for
line tracking. Stop/lock changes are operator-controlled via Project/Prev/Next.

## Fallbacks (honest behaviour)
- **No Sunbird token yet:** the engine card reports it clearly on the first
  chunk and stops listening; manual Prev/Next and the 4-second timer remain.
- **Timer mode:** kept as a dumb fallback, explicitly disabled while worship
  listen is on (the engine, not the clock, drives lines).
- **Unmatched singing:** holds the current line and says so in Engine status;
  the “Last heard” transcript box shows exactly what Sunbird caught, so the
  operator can judge mic placement quickly.

## Prerequisites & practical tips
- `SUNBIRD_API_TOKEN` set in `.env.local` (same token as pastor mode).
- Mic placement matters more than the algorithm: a mic near the worship
  team, a podium feed, or a line-out from the PA beats a laptop mic in the
  congregation. Sung Luganda with band accompaniment is harder for STT than
  speech — expect occasional held lines; the operator can always tap Next.
- The engine matches against **your tenant's library only** (RLS-scoped
  `songs` for that church). Richer libraries = better detection. Seeded demo
  songs are short (4 lines); real church libraries will be fuller.

## Known limits / roadmap
- **Lyrics-recognition, not audio fingerprinting.** This engine listens for
  *words* (STT → lyric match). That works for live bands/congregational
  singing with local songs, needs no reference recordings, and degrades
  gracefully (holds the line). A Shazam-style fingerprint engine would need
  a reference recording per song arrangement and only matches those exact
  recordings — a possible Phase 2 *complement* (e.g. for backing tracks),
  not a replacement.
- One line per slide is the library model; multi-line slides/section
  formatting (verse/chorus labels) would need a lyrics-format extension.
- A platform-global worship library (shared songs every new church starts
  with, like the global `bible_verses`) is the natural next step alongside
  per-church libraries.
- Line changes trail the singing by Sunbird's turnaround (see Latency
  above) — manual override always wins instantly, which is why the operator
  stays in the loop.

## Verify
```bash
node scripts/test_song_match.mjs   # 30 pure-logic checks, no server needed
node scripts/test_low_latency_capture.mjs  # rolling-window assembler checks
npm run build                      # Next.js production build
```
