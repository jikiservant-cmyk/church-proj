// Per-church display/font preferences, stored on projection.tenants.settings
// under the `display` key and injected into every projection payload so the
// Display screen (own window or embedded console preview) renders with the
// church's chosen fonts and sizes.

export const FONT_OPTIONS = [
  {
    id: 'sans',
    label: 'Clean Sans — modern & readable',
    stack: "'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif"
  },
  {
    id: 'serif',
    label: 'Classic Serif — traditional hymn-book',
    stack: "Georgia, 'Times New Roman', Times, serif"
  },
  {
    id: 'rounded',
    label: 'Soft Rounded — friendly',
    stack: "'Trebuchet MS', 'Segoe UI Rounded', Verdana, Geneve, sans-serif"
  },
  {
    id: 'mono',
    label: 'Typed Mono — typewriter',
    stack: "'Courier New', Courier, monospace"
  }
]

export const SCALE_OPTIONS = [
  { value: 0.85, label: 'Small — 85%' },
  { value: 1, label: 'Medium — 100%' },
  { value: 1.15, label: 'Large — 115%' },
  { value: 1.3, label: 'Extra large — 130%' }
]

export const LINE_HEIGHT_OPTIONS = [
  { value: 1.25, label: 'Compact lines' },
  { value: 1.45, label: 'Normal lines' },
  { value: 1.7, label: 'Spacious lines' }
]

export const ALIGN_OPTIONS = [
  { value: 'center', label: 'Centered on screen' },
  { value: 'left', label: 'Left-aligned' }
]

export const DEFAULT_DISPLAY_SETTINGS = {
  fontFamily: 'sans',
  scriptureScale: 1,
  lyricsScale: 1,
  announcementScale: 1,
  lineHeight: 1.45,
  align: 'center'
}

function clampNumber(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function getFontStack(id) {
  const found = FONT_OPTIONS.find((f) => f.id === id)
  return (found || FONT_OPTIONS[0]).stack
}

export function normalizeDisplaySettings(input) {
  const raw = input && typeof input === 'object' ? input : {}
  const fontIds = FONT_OPTIONS.map((f) => f.id)
  return {
    fontFamily: fontIds.includes(raw.fontFamily) ? raw.fontFamily : DEFAULT_DISPLAY_SETTINGS.fontFamily,
    scriptureScale: clampNumber(raw.scriptureScale, 1, 0.7, 1.6),
    lyricsScale: clampNumber(raw.lyricsScale, 1, 0.7, 1.6),
    announcementScale: clampNumber(raw.announcementScale, 1, 0.7, 1.6),
    lineHeight: clampNumber(raw.lineHeight, 1.45, 1.1, 2),
    align: raw.align === 'left' ? 'left' : 'center'
  }
}
