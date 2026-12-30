// Verse matching for the pastor flow.
// 1) If the pastor (or operator) cites a reference like "Yokana 3:16" or
//    "John 3:16", resolve it directly via a Luganda/English book-name map.
// 2) Otherwise fuzzy-match transcribed Luganda against stored verses using
//    content-word overlap + bigram (phrase) overlap.

const STOPWORDS = new Set([
  'ne', 'n', 'mu', 'ku', 'ba', 'ab', 'ya', 'wa', 'ok', 'nga', 'a', 'e', 'i', 'o',
  'tu', 'ki', 'bi', 'ga', 'ka', 'lu', 'bu', 'gu', 'nu', 'si', 'na', 'yo', 'bo',
  'zo', 'wo', 'ko', 'mo', 'le', 'li', 'eri', 'obu', 'en', 'em', 'ol', 'or', 'ak',
  'ek', 'ob', 'om', 'ke', 'we', 'ye', 'ze', 'nd', 'dd', 'mm', 'ss', 'nt', 'mp',
  'ky', 'gy', 'dy', 'by', 'tw', 'kw', 'rw', 'mw', 'sw', 'ly', 'ny', 'ty', 'bw'
])

// Spoken/typed book name (English or Luganda) -> Luganda book name used in bible_verses.book
const BOOK_ALIASES = {
  genesis: 'Olubereberye', olubereberye: 'Olubereberye',
  exodus: 'Okufuluma', okufuluma: 'Okufuluma',
  psalm: 'Zabbuli', psalms: 'Zabbuli', zabbuli: 'Zabbuli',
  proverbs: 'Engero', engero: 'Engero',
  isaiah: 'Yesaya', yesaya: 'Yesaya',
  jeremiah: 'Yeremiya', yeremiya: 'Yeremiya',
  daniel: 'Danyeri', danyeri: 'Danyeri',
  jonah: 'Yona', yona: 'Yona',
  matthew: 'Matayo', matayo: 'Matayo',
  mark: 'Marko', marko: 'Marko',
  luke: 'Luka', luka: 'Luka',
  john: 'Yokana', yokana: 'Yokana',
  romans: 'Baroma', baroma: 'Baroma',
  galatians: 'Abagalatiya', abagalatiya: 'Abagalatiya',
  ephesians: 'Abaefeso', abaefeso: 'Abaefeso',
  philippians: 'Bafiripi', bafiripi: 'Bafiripi',
  colossians: 'Abakolosayi', abakolosayi: 'Abakolosayi',
  timothy: 'Abatimosewo', abatimosewo: 'Abatimosewo',
  titus: 'Abatiito', abatiito: 'Abatiito',
  hebrews: 'Abahebuleya', abahebuleya: 'Abahebuleya',
  james: 'Yakobo', yakobo: 'Yakobo',
  peter: 'Peetero', peetero: 'Peetero',
  jude: 'Yuda', yuda: 'Yuda',
  revelation: 'Okubikkulwa', okubikkulwa: 'Okubikkulwa'
}

export function normalize(text) {
  return (text || '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

export function tokenize(text) {
  return normalize(text)
    .replace(/[^a-z ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w))
}

function bigrams(tokens) {
  const out = new Set()
  for (let i = 0; i < tokens.length - 1; i++) out.add(tokens[i] + ' ' + tokens[i + 1])
  return out
}

export function parseReference(text) {
  const m = normalize(text).match(/([a-z]+)\s+(\d{1,3})\s*[:.]\s*(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?/)
  if (!m) return null
  const book = BOOK_ALIASES[m[1]]
  if (!book) return null
  return {
    book,
    chapter: parseInt(m[2], 10),
    verse: parseInt(m[3], 10),
    verseEnd: m[4] ? parseInt(m[4], 10) : null
  }
}

export function scoreVerse(transcript, verseLuganda) {
  const tt = tokenize(transcript)
  if (!tt.length) return 0
  const vt = tokenize(verseLuganda)
  const vSet = new Set(vt)
  let hit = 0
  for (const t of tt) if (vSet.has(t)) hit++

  const tb = bigrams(tt)
  const vb = bigrams(vt)
  let bigramHit = 0
  for (const b of tb) if (vb.has(b)) bigramHit++

  return hit + bigramHit * 2
}

export function rankVerses(transcript, verses) {
  if (!transcript?.trim() || !verses?.length) return []

  const ref = parseReference(transcript)
  const ranked = verses.map((v) => {
    let score = scoreVerse(transcript, v.luganda)
    let reason = null
    if (ref && v.book === ref.book && v.chapter === ref.chapter) {
      if (v.verse === ref.verse) {
        score += 1000
        reason = 'Reference cited by pastor'
      } else if (ref.verseEnd && v.verse >= ref.verse && v.verse <= ref.verseEnd) {
        score += 900
        reason = 'Within cited range'
      } else {
        score += 120
        reason = 'Same chapter'
      }
    }
    return { v, score, reason }
  })

  return ranked
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
}

export function searchVerses(verses, query) {
  const q = normalize(query).trim()
  if (!q) return []
  const ref = parseReference(query)
  return verses.filter((v) => {
    if (ref && v.book === ref.book && v.chapter === ref.chapter && v.verse === ref.verse) return true
    return (
      normalize(v.reference).includes(q) ||
      normalize(v.luganda).includes(q) ||
      normalize(v.english).includes(q)
    )
  }).slice(0, 20)
}
