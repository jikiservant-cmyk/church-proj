// Per-church preferences, stored in projection.tenants.settings.prefs.
//
// These are *church* defaults (every operator of this church gets the same
// starting point on any laptop): pastor/worship mic language, projector
// theme, default lyric background, and mic source type (room vs mixer).
//
// Deliberately NOT here: the audio *device* (USB interface/mixer) — that is
// a property of the laptop the sound is plugged into, so it stays in
// localStorage (see lib/audio.js readAudioPrefs).
//
// Writes go through POST /api/tenants/prefs, which verifies the caller is a
// write-role member of the church server-side (tenant settings are
// admin-only under RLS, but operators must be able to save these).

import { DISPLAY_THEMES } from './displayThemes'

// Sunbird STT languages the transcribe route accepts (mirrors
// ALLOWED_LANGUAGES in lib/provision.js, kept client-safe here).
export const STT_LANGUAGES = [
  { code: 'lug', label: 'Luganda' },
  { code: 'eng', label: 'English' },
  { code: 'sw', label: 'Kiswahili' },
  { code: 'run', label: 'Runyankole' },
  { code: 'nyn', label: 'Runyoro' },
  { code: 'ach', label: 'Acholi' },
  { code: 'teo', label: 'Teso' },
  { code: 'lgg', label: 'Lugbara' }
]
const STT_CODES = new Set(STT_LANGUAGES.map((l) => l.code))

export function languageLabel(code) {
  const found = STT_LANGUAGES.find((l) => l.code === code)
  return found ? found.label : code || 'Luganda'
}

// This church's mic language pair, from its profile defaults
// (tenants.default_language / secondary_language, chosen at onboarding
// or in Settings). Deduped; falls back to Luganda + English.
export function normalizeMicLanguages(tenant) {
  const primary = STT_CODES.has(tenant?.default_language) ? tenant.default_language : 'lug'
  const secondary = STT_CODES.has(tenant?.secondary_language) ? tenant.secondary_language : 'eng'
  return primary === secondary ? [primary] : [primary, secondary]
}
const THEME_IDS = new Set((DISPLAY_THEMES || []).map((t) => t.id))
const UUIDISH = /^[a-zA-Z0-9-]{8,64}$/

export const DEFAULT_CHURCH_PREFS = {
  pastorLang: 'auto',
  worshipLang: 'auto',
  displayTheme: 'midnight',
  lyricBackgroundId: '',
  // null = church has not chosen yet (fall back to laptop legacy default)
  micSourceType: null
}

function validLang(v) {
  return v === 'auto' || STT_CODES.has(v) ? v : null
}

function validTheme(v) {
  return typeof v === 'string' && THEME_IDS.has(v) ? v : null
}

function validBackgroundId(v) {
  if (v === '' || v == null) return ''
  return typeof v === 'string' && UUIDISH.test(v) ? v : null
}

function validMicSourceType(v) {
  return v === 'room' || v === 'direct' ? v : null
}

// Sanitize an incoming patch (used by the API route). Returns only the
// whitelisted, valid keys; unknown/invalid entries are dropped.
export function sanitizeChurchPrefs(patch) {
  const out = {}
  if (!patch || typeof patch !== 'object') return out
  if ('pastorLang' in patch) {
    const v = validLang(patch.pastorLang)
    if (v) out.pastorLang = v
  }
  if ('worshipLang' in patch) {
    const v = validLang(patch.worshipLang)
    if (v) out.worshipLang = v
  }
  if ('displayTheme' in patch) {
    const v = validTheme(patch.displayTheme)
    if (v) out.displayTheme = v
  }
  if ('lyricBackgroundId' in patch) {
    const v = validBackgroundId(patch.lyricBackgroundId)
    if (v !== null) out.lyricBackgroundId = v
  }
  if ('micSourceType' in patch) {
    const v = validMicSourceType(patch.micSourceType)
    if (v) out.micSourceType = v
  }
  return out
}

// Read the effective church prefs from a tenant.settings object.
export function normalizeChurchPrefs(settings) {
  const p = (settings && typeof settings === 'object' && settings.prefs) || {}
  return {
    pastorLang: validLang(p.pastorLang) || DEFAULT_CHURCH_PREFS.pastorLang,
    worshipLang: validLang(p.worshipLang) || DEFAULT_CHURCH_PREFS.worshipLang,
    displayTheme: validTheme(p.displayTheme) || DEFAULT_CHURCH_PREFS.displayTheme,
    lyricBackgroundId: validBackgroundId(p.lyricBackgroundId) || '',
    micSourceType: validMicSourceType(p.micSourceType) // may be null
  }
}

// Client-side fire-and-forget save. Failures are swallowed on purpose: the
// local UI state already applied the change for this session, and a failed
// persist simply means the church default stays as it was (e.g. view-only
// roles, offline). Returns true when the server confirmed the save.
export async function saveChurchPrefs(tenantId, patch) {
  try {
    const res = await fetch('/api/tenants/prefs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId, prefs: patch })
    })
    return res.ok
  } catch (_) {
    return false
  }
}
