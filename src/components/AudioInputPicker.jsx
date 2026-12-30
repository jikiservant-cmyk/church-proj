'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { listAudioInputs, refreshAudioInputs, readAudioPrefs, saveAudioPrefs } from '@/lib/audio'

// Hydration-safe audio prefs: start from the server-rendered defaults
// (room/default device), then load this laptop's saved prefs after mount.
// Reading localStorage in the useState initializer instead causes React
// #418 hydration mismatches whenever saved prefs differ from defaults.
export function useAudioPrefs(defaultMode = null) {
  // Hydration-safe: the church default comes from the tenant prop (same on
  // server and client first render); the per-laptop deviceId loads after
  // mount. Priority: church default > legacy localStorage mode > 'room'.
  const initialMode = defaultMode === 'direct' || defaultMode === 'room' ? defaultMode : 'room'
  const [prefs, setPrefs] = useState({ mode: initialMode, deviceId: '' })
  const skipFirstSave = useRef(true)
  const defaultModeRef = useRef(defaultMode)
  useEffect(() => {
    const saved = readAudioPrefs()
    const dm = defaultModeRef.current
    setPrefs({
      mode: dm === 'direct' || dm === 'room' ? dm : saved.mode === 'direct' ? 'direct' : 'room',
      deviceId: saved.deviceId || ''
    })
  }, [])
  useEffect(() => {
    if (skipFirstSave.current) {
      skipFirstSave.current = false
      return
    }
    saveAudioPrefs(prefs)
  }, [prefs])
  return [prefs, setPrefs]
}

// Audio input picker shared by Pastor mic (ControlPanel) and Worship
// auto-listen (SongsPanel).
//
// Cross-platform by design (Windows + macOS, Chrome/Edge/Firefox/Safari):
//  - Devices come from enumerateDevices(): built-in mics, USB mixers
//    (Behringer Xenyx USB, Yamaha MG-XU, Soundcraft MTK...), USB audio
//    interfaces (Focusrite Scarlett, Behringer UMC...), headsets, etc.
//  - Labels only appear after the site has mic permission, so "Refresh
//    devices" briefly opens the mic to unlock real names.
//  - 'direct' mode = mixer/USB-interface line feed (browser processing
//    OFF); 'room' mode = laptop mic with echo/noise reduction ON.
//  - The selection is remembered per laptop (localStorage via lib/audio).
// While listening, controls lock and the level meter shows live signal so
// the operator can spot silence/clipping before it wrecks transcription.
export default function AudioInputPicker({
  prefs,
  onPrefsChange,
  level = null,
  disabled = false,
  active = false
}) {
  const selectId = useId()
  const [devices, setDevices] = useState([])
  const [refreshing, setRefreshing] = useState(false)
  const [note, setNote] = useState('')

  const mode = prefs && prefs.mode === 'direct' ? 'direct' : 'room'
  const deviceId = (prefs && prefs.deviceId) || ''
  const knownDevice = devices.some((d) => d.deviceId === deviceId)
  const savedMissing = Boolean(deviceId) && devices.length > 0 && !knownDevice

  // Initial (permission-free) enumeration + keep the list fresh when
  // devices are plugged/unplugged mid-service.
  useEffect(() => {
    let alive = true
    listAudioInputs()
      .then((list) => {
        if (alive) setDevices(list)
      })
      .catch(() => {})
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null
    const onChange = () => {
      listAudioInputs()
        .then((list) => {
          if (alive) setDevices(list)
        })
        .catch(() => {})
    }
    md?.addEventListener?.('devicechange', onChange)
    return () => {
      alive = false
      md?.removeEventListener?.('devicechange', onChange)
    }
  }, [])

  async function handleRefresh() {
    setRefreshing(true)
    setNote('')
    try {
      const list = await refreshAudioInputs({ mode, deviceId })
      setDevices(list)
      if (deviceId && list.length > 0 && !list.some((d) => d.deviceId === deviceId)) {
        onPrefsChange({ mode, deviceId: '' })
        setNote(
          'That saved input is not connected on this laptop — switched to the browser default. Plug in your mixer/interface, pick it above, then Refresh.'
        )
      } else if (list.some((d) => d.label)) {
        setNote('Devices refreshed — pick your mixer/interface from the list.')
      } else {
        setNote(
          'Permission granted. If names still look generic, this browser is hiding them — pick each input and watch the level meter while listening.'
        )
      }
    } catch (e) {
      setNote(
        `Could not open the microphone (${e.message}). Allow mic permission for this site (browser address bar), then Refresh.`
      )
    } finally {
      setRefreshing(false)
    }
  }

  const namedDevices = devices.filter((d) => d.deviceId)
  const levelPct = level ? Math.min(100, Math.round(level.peak * 100)) : 0
  const levelText = level
    ? level.clipping
      ? '⚠ CLIPPING — lower the mixer/interface gain until peaks stay below the red.'
      : level.rms < 0.004
        ? 'No signal yet — check the mixer feed is up and the gain is set.'
        : 'Signal OK — aim for peaks in the green/yellow, below the red.'
    : active
      ? 'Waiting for signal…'
      : 'Level meter appears while listening — start listening, then set your mixer gain.'

  return (
    <div className="audio-picker">
      <div className="audio-picker-row">
        <label className="audio-picker-label" htmlFor={selectId}>
          Audio input
        </label>
        <select
          id={selectId}
          className="input audio-picker-select"
          aria-label="Audio input device"
          value={deviceId}
          disabled={disabled || active}
          onChange={(e) => onPrefsChange({ mode, deviceId: e.target.value })}
        >
          <option value="">Browser default input</option>
          {savedMissing && (
            <option value={deviceId}>Saved input (not found here — press Refresh)</option>
          )}
          {namedDevices.map((d, i) => (
            <option key={`${d.deviceId}-${i}`} value={d.deviceId}>
              {d.label || `Input ${i + 1}`}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={handleRefresh}
          disabled={disabled || refreshing || active}
        >
          {refreshing ? 'Checking…' : 'Refresh devices'}
        </button>
      </div>

      <div className="btn-row audio-picker-row" style={{ marginTop: 0 }}>
        <span className="muted small">Source type:</span>
        <button
          type="button"
          className={mode === 'room' ? 'btn btn-sm' : 'btn-ghost btn-sm'}
          aria-pressed={mode === 'room'}
          disabled={disabled || active}
          onClick={() => onPrefsChange({ mode: 'room', deviceId })}
        >
          Room mic
        </button>
        <button
          type="button"
          className={mode === 'direct' ? 'btn btn-sm' : 'btn-ghost btn-sm'}
          aria-pressed={mode === 'direct'}
          disabled={disabled || active}
          onClick={() => onPrefsChange({ mode: 'direct', deviceId })}
        >
          Mixer / direct line
        </button>
      </div>

      <div className="audio-meter" role="meter" aria-label="Input level" aria-valuenow={levelPct}>
        <div className="audio-meter-fill" style={{ width: `${100 - levelPct}%` }} />
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {levelText}
        {note ? ` ${note}` : ''}
      </p>
      <p className="muted small" style={{ margin: 0 }}>
        {mode === 'direct'
          ? 'Direct line: browser echo/noise processing is OFF for a clean mixer feed. Works with any USB mixer or USB audio interface on Windows & Mac (Chrome/Edge recommended).'
          : 'Room mic: echo & noise reduction ON — good for a laptop mic near the pulpit. If you plug in a mixer/USB interface, switch to “Mixer / direct line”.'}
      </p>
    </div>
  )
}
