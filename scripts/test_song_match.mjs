// Pure-logic test for the worship lyric-matching engine (src/lib/songMatch.js).
// Run:  node scripts/test_song_match.mjs
//
// src/lib/*.js are authored as ESM for Next.js, but the package has no
// "type": "module", so plain Node would treat them as CJS. This harness
// copies them to a temp dir as .mjs (rewriting the relative import) and
// imports the copies — the logic under test is byte-identical.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const libDir = join(here, '..', 'src', 'lib')

const tmp = mkdtempSync(join(tmpdir(), 'songmatch-'))
writeFileSync(join(tmp, 'verseMatch.mjs'), readFileSync(join(libDir, 'verseMatch.js'), 'utf8'))
const songSrc = readFileSync(join(libDir, 'songMatch.js'), 'utf8').replace(
  "'./verseMatch.js'",
  "'./verseMatch.mjs'"
)
writeFileSync(join(tmp, 'songMatch.mjs'), songSrc)

const { parseSongLines, scoreLine, isAcceptable, rankSongs, createSongTracker } =
  await import(join(tmp, 'songMatch.mjs'))

let passed = 0
let failed = 0
function check(name, cond, extra = '') {
  if (cond) {
    passed++
    console.log(`  PASS  ${name}`)
  } else {
    failed++
    console.log(`  FAIL  ${name} ${extra}`)
  }
}

// --- Fixtures: real seed-song phrasing + a longer original chorus song ---
const tukutendereza = {
  id: 'song-a',
  title: 'Tukutendereza',
  lyrics: [
    'Tukutendereza Mukama Katonda wange omulungi',
    'Tukwebaza Ssaabasajja',
    'Oli wungi nnyo Yesu wange',
    'Tukutendereza Mukama Katonda wange omulungi'
  ].join('\n'),
  lyrics_english: [
    'We worship You, Lord God, my good one',
    'We thank You, Almighty',
    'You are so kind, my Jesus',
    'We worship You, Lord God, my good one'
  ].join('\n')
}
const katondaOmwana = {
  id: 'song-b',
  title: 'Katonda Omwana',
  lyrics: [
    'Katonda Omwana nkwatibwa',
    'Mu kuyita okwo nsobola',
    'Ggwe Ompulira amaanyi agawanvu'
  ].join('\n')
}
const library = [tukutendereza, katondaOmwana]

console.log('\n[parseSongLines]')
{
  const p = parseSongLines(tukutendereza)
  check('4 lug lines parsed', p.lines.length === 4)
  check('english aligned by position', p.englishLines[1] === 'We thank You, Almighty')
  const bare = parseSongLines(katondaOmwana)
  check('missing english -> empty strings', bare.englishLines.every((e) => e === ''))
  const withBlanks = parseSongLines({ lyrics: 'Line one\n\nLine two\n', lyrics_english: 'One\nTwo' })
  check('blank section lines dropped, alignment kept', withBlanks.lines.length === 2 && withBlanks.englishLines[1] === 'Two')
}

console.log('\n[scoreLine / isAcceptable]')
{
  const good = scoreLine('tukutendereza mukama katonda wange', 'Tukutendereza Mukama Katonda wange omulungi')
  check('exact sung line scores hits=4', good.hits === 4, JSON.stringify(good))
  check('exact sung line has bigram hits', good.bigramHits >= 2)
  check('exact sung line acceptable + strong confidence', isAcceptable(good) && good.confidence > 0.7)
  const noise = scoreLine('leero tukagenda eka okufumba emmere yabaana', 'Tukutendereza Mukama Katonda wange omulungi')
  check('unrelated speech not acceptable', !isAcceptable(noise), JSON.stringify(noise))
  const empty = scoreLine('', 'Tukutendereza Mukama')
  check('empty transcript -> no match', !isAcceptable(empty))
}

console.log('\n[rankSongs — auto-detect ranking]')
{
  const ranked = rankSongs('ggwe ompulira amaanyi agawanvu', library)
  check('song B wins for its line', ranked[0]?.song.id === 'song-b', JSON.stringify(ranked[0]?.song?.id))
  const tied = rankSongs('tukutendereza mukama katonda wange omulungi', [tukutendereza, { ...tukutendereza, id: 'song-c', title: 'Copy' }], { preferSongIds: ['song-c'] })
  check('setlist preference wins a tie', tied[0]?.song.id === 'song-c')
}

console.log('\n[tracker LOCKED mode — follows lines, allows repeats]')
{
  const t = createSongTracker({ songs: library, lockedSongId: 'song-a' })
  t.resetTo('song-a', 0)
  const r1 = t.update('tukwebaza ssaabasajja')
  check('line 0 -> line 1', r1.action === 'line' && r1.lineIndex === 1, JSON.stringify(r1))
  const r2 = t.update('oli wungi nnyo yesu wange')
  check('line 1 -> line 2', r2.action === 'line' && r2.lineIndex === 2, JSON.stringify(r2))
  // chorus repeats line 4 = same words as line 1: must land on index 3, not jump back to 0
  const r3 = t.update('tukutendereza mukama katonda wange omulungi')
  check('chorus repeat lands on index 3 (not 0)', r3.lineIndex === 3, JSON.stringify(r3.lineIndex))
  // singer repeats previous line once
  const r4 = t.update('oli wungi nnyo yesu wange')
  check('previous-line repeat allowed (2 <- 3 window)', r4.action === 'line' && r4.lineIndex === 2, JSON.stringify(r4))
  const r5 = t.update('abantu abamu bali ku kyalo leero')
  check('unmatched chunk -> stay, no jump', r5.action === 'stay' && t.getState().currentLineIndex === 2)
  const r6 = t.update('')
  check('empty chunk -> none', r6.action === 'none')
}

console.log('\n[tracker AUTO-DETECT mode — confirmation before locking]')
{
  const t = createSongTracker({ songs: library })
  // weak-ish chunk (3 words + phrase): pending first, lock on second agreement
  const w1 = t.update('ggwe ompulira amaanyi')
  check('first weak chunk -> pending', w1.action === 'pending', JSON.stringify(w1))
  const w2 = t.update('ggwe ompulira amaanyi agawanvu')
  check('second agreeing chunk -> song locks', w2.action === 'song' && w2.song.id === 'song-b', JSON.stringify(w2))
  // now locked: line tracking continues on song B
  const w3 = t.update('katonda omwana nkwatibwa')
  check('after lock, chorus return uses global match', w3.action === 'line' && w3.lineIndex === 0, JSON.stringify(w3))
}
{
  const t = createSongTracker({ songs: library })
  const s = t.update('tukutendereza mukama katonda wange omulungi')
  check('one STRONG chunk auto-detects immediately', s.action === 'song' && s.song.id === 'song-a', JSON.stringify(s))
  const t2 = createSongTracker({ songs: library })
  const n = t2.update('simple unrelated sentence about cooking dinner at home')
  check('unrelated chunk -> none, no lock', n.action === 'none' && t2.getState().currentSongId === null)
}

console.log('\n[next-song hand-off — only at final line, never mid-song]')
{
  const t = createSongTracker({ songs: library, lockedSongId: 'song-a' })
  t.resetTo('song-a', 3) // final line of Tukutendereza
  const strongB = 'ggwe ompulira amaanyi agawanvu'
  const h1 = t.update(strongB)
  check('1st strong next-song chunk: no switch yet', h1.action !== 'song' && t.getState().currentSongId === 'song-a', JSON.stringify(h1))
  const h2 = t.update(strongB)
  check('2nd strong chunk: hands off to song B', h2.action === 'song' && h2.song.id === 'song-b' && h2.reason === 'auto-advanced-next-song', JSON.stringify(h2))
  const h3 = t.update('katonda omwana nkwatibwa')
  check('after hand-off, line tracking follows song B', h3.action === 'line' && h3.lineIndex === 0, JSON.stringify(h3))
}
{
  const t = createSongTracker({ songs: library, lockedSongId: 'song-a' })
  t.resetTo('song-a', 0) // FIRST line — mid-song
  const strongB = 'ggwe ompulira amaanyi agawanvu'
  t.update(strongB)
  const m2 = t.update(strongB)
  check('mid-song strong other-song chunks never switch', t.getState().currentSongId === 'song-a' && m2.action === 'stay', JSON.stringify(m2))
}

console.log('\n[library refresh + pending disagreement]')
{
  const t = createSongTracker({ songs: library, lockedSongId: 'song-a' })
  t.updateSongs([katondaOmwana])
  check('removing locked song clears the lock', t.getState().currentSongId === null)
  const r = t.update('tukutendereza mukama katonda wange omulungi')
  check('removed song no longer matches', r.action === 'none')
}
{
  const t = createSongTracker({ songs: library })
  const d1 = t.update('ggwe ompulira amaanyi') // weak B -> pending
  const d2 = t.update('tukwebaza ssaabasajja') // weak A -> must reset, not lock
  check('disagreeing chunk resets pending to the new song', d1.action === 'pending' && d2.action === 'pending' && d2.song.id === 'song-a' && t.getState().pending?.count === 1, JSON.stringify(d2))
  const extra = parseSongLines({ lyrics: 'Omuwooyo', lyrics_english: 'Holy Spirit\nExtra line ignored' })
  check('extra english lines beyond lug lines are dropped', extra.englishLines.length === 1 && extra.englishLines[0] === 'Holy Spirit')
}

console.log(`\nSUMMARY: ${passed} passed, ${failed} failed, ${passed + failed} total`)
if (failed) {
  console.log('SONG MATCH ENGINE: FAIL')
  process.exit(1)
}
console.log('SONG MATCH ENGINE: PASS')
