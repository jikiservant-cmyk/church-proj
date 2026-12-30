// Projector display themes (the "Themes" deck, BibleShow-style).
// A theme id travels inside projection_states.payload.theme; the Display
// screen resolves it here. Default 'midnight' keeps the original look for
// payloads projected before themes existed.

export const DISPLAY_THEMES = [
  {
    id: 'midnight',
    label: 'Midnight Gold',
    background: 'radial-gradient(1200px 600px at 80% -10%, #16263c 0%, #05070a 55%)',
    accent: '#e3b341'
  },
  {
    id: 'bibleshow',
    label: 'BibleShow Blue',
    background: 'linear-gradient(180deg, #17457e 0%, #0a2247 55%, #050f22 100%)',
    accent: '#93c5fd'
  },
  {
    id: 'sanctuary',
    label: 'Sanctuary Blue',
    background: 'linear-gradient(135deg, #0b2a5b 0%, #061224 60%, #020617 100%)',
    accent: '#7dd3fc'
  },
  {
    id: 'royal',
    label: 'Royal Purple',
    background: 'linear-gradient(150deg, #4c1d95 0%, #2e1065 45%, #120322 100%)',
    accent: '#f0abfc'
  },
  {
    id: 'sunrise',
    label: 'Sunrise Amber',
    background: 'linear-gradient(160deg, #7c2d12 0%, #451a03 55%, #0c0a09 100%)',
    accent: '#fdba74'
  }
]

export function getDisplayTheme(id) {
  return DISPLAY_THEMES.find((t) => t.id === id) || DISPLAY_THEMES[0]
}
