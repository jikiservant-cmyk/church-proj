// Auto language picker logic (same scoring SongsPanel.applyWorshipTranscript
// uses): transcribe lug+eng, feed the tracker whichever transcript scores
// better against the library via rankSongs.
import { buildParsedSongs, rankSongs } from '../src/lib/songMatch.js'

function pickBest(text, alt, parsed) {
  if (!alt) return text || ''
  const sFor = (t) => rankSongs(t || '', parsed)[0]?.metric.score || 0
  return sFor(alt) > sFor(text) ? alt : text
}

const engSong = {
  id: 'e1',
  title: 'The Word',
  lyrics:
    'In the beginning was the Word\nAnd the Word was with God\nAnd the Word was God\nAll things were made by him\nAnd without him was not any thing made that was made'
}
const lugSong = {
  id: 'l1',
  title: 'Yesu Ndi Naye',
  lyrics:
    'Yesu ndi naye, Yesu ndi naye\nOmulungi wange Yesu\nTukutendereze Katonda\nAbaalaba ngomusayi gwa Yesu'
}
const lugJohnSong = {
  id: 'l2',
  title: 'Kubanga Tewali',
  lyrics: "Kubanga tewali ayinza kukola byewuunyo we by'okola\nWabula nga Katonda ali naye"
}
const lib = buildParsedSongs([engSong, lugSong, lugJohnSong])

let passed = 0, failed = 0
function check(name, ok, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`)
  ok ? passed++ : failed++
}

// Case A: English sung — Luganda-model transcript is garbage, English one is real
{
  const lugGarbage = 'katonda ali naye omulungi wange tukutendereze'
  const engGood = 'and without him was not anything made that was made'
  const pick = pickBest(lugGarbage, engGood, lib)
  const top = rankSongs(pick, lib)[0]
  check('A: picks English transcript for English song', pick === engGood && top?.song.id === 'e1',
    `(top=${top?.song.title} line=${(top?.lineIndex ?? -1) + 1} score=${top?.metric.score})`)
}

// Case B: REAL dual outputs on Luganda audio (Sunbird eng-model vs lug-model
// on /tmp/lug_5s.wav) — token differences make the Luganda transcript score higher.
{
  const lugGood = "kubanga tewali ayinza kukola byewuunyo we by'okola wabula."
  const engPhonetic = 'kubanga tewali ayinza kukola byewunyo webyokola wabula.'
  const pick = pickBest(lugGood, engPhonetic, lib)
  const top = rankSongs(pick, lib)[0]
  check('B: picks Luganda-model transcript on real Luganda audio', pick === lugGood && top?.song.id === 'l2',
    `(top=${top?.song.title} line=${(top?.lineIndex ?? -1) + 1} score=${top?.metric.score})`)
}

// Case C: real Sunbird outputs from today (eng_v2 clip, both models on English)
{
  const lugText =
    'and without him was not anything made that was made. In him was law, in him was law, and in him was law.'
  const engText = 'and without him was not anything made that was made. In him was law.'
  const pick = pickBest(lugText, engText, lib)
  const top = rankSongs(pick, lib)[0]
  check('C: real dual outputs still match English song', top?.song.id === 'e1',
    `(picked=${pick === engText ? 'eng' : 'lug'} top=${top?.song.title} score=${top?.metric.score})`)
}

// Case D: both weak/empty — returns primary, no crash
{
  const pick = pickBest('', '', lib)
  check('D: empty inputs safe', pick === '')
}

console.log(`\nSUMMARY: ${passed} passed, ${failed} failed, ${passed + failed} total`)
console.log(failed ? 'LANG AUTOPICK: FAIL' : 'LANG AUTOPICK: PASS')
process.exit(failed ? 1 : 0)
