import { audioBufferToWav } from './wav.js'

// ---------------------------------------------------------------------------
// Cross-platform microphone / mixer capture (Windows + macOS, Chrome/Edge/
// Firefox/Safari degradations handled).
//
// Two source types:
//  - 'room'   : laptop/room mic. Browser echo-cancellation + noise
//               suppression + AGC ON (helps a distant room mic).
//  - 'direct' : mixer line feed via USB (mixer USB-Audio out, or Aux/Main
//               out -> USB audio interface -> laptop). Browser processing
//               OFF — the signal is already clean and line-level, and
//               noise suppression only smears speech consonants.
//
// Any device the OS exposes as a USB/CoreAudio/WASAPI audio input shows up
// in listAudioInputs(): USB mixers (Behringer Xenyx USB, Yamaha MG-XU,
// Soundcraft MTK...), standalone interfaces (Focusrite Scarlett, Behringer
// UMC...), built-in mics, headset mics, etc. The chosen deviceId + mode are
// remembered per laptop in localStorage ('cp-audio-*').
// ---------------------------------------------------------------------------

const MODE_KEY = 'cp-audio-mode'
const DEVICE_KEY = 'cp-audio-device'

export function readAudioPrefs() {
  try {
    return {
      mode: localStorage.getItem(MODE_KEY) === 'direct' ? 'direct' : 'room',
      deviceId: localStorage.getItem(DEVICE_KEY) || ''
    }
  } catch (_) {
    return { mode: 'room', deviceId: '' }
  }
}

// Only the *device* is a per-laptop property now. The source type
// (room/direct) is a per-church default in tenants.settings.prefs
// (see lib/churchPrefs.js); MODE_KEY is still read once as a legacy
// migration fallback for laptops configured before that move.
export function saveAudioPrefs({ deviceId } = {}) {
  try {
    if (deviceId) localStorage.setItem(DEVICE_KEY, deviceId)
    else localStorage.removeItem(DEVICE_KEY)
  } catch (_) {}
}

// Build the getUserMedia audio constraints for a source type. Deliberately
// never forces an exact sampleRate/channelCount: USB interfaces are often
// fixed at 44.1/48kHz stereo, and exact constraints make getUserMedia throw
// OverconstrainedError on perfectly good hardware (varies by OS/driver).
export function buildAudioConstraints({ mode = 'room', deviceId = '' } = {}) {
  const audio =
    mode === 'direct'
      ? {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 1 }
        }
      : {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: { ideal: true },
          channelCount: { ideal: 1 }
        }
  if (deviceId) audio.deviceId = { exact: deviceId }
  return audio
}

// Open an input stream. If a remembered deviceId no longer exists on this
// laptop (different machine, unplugged mixer, Safari rotating ids), fall
// back to the browser default instead of failing the whole capture.
export async function openAudioStream({ mode = 'room', deviceId = '' } = {}) {
  if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone capture is not supported in this browser/context.')
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: buildAudioConstraints({ mode, deviceId })
    })
  } catch (err) {
    const name = err && err.name
    if (deviceId && (name === 'OverconstrainedError' || name === 'NotFoundError' || name === 'AbortError')) {
      return navigator.mediaDevices.getUserMedia({
        audio: buildAudioConstraints({ mode, deviceId: '' })
      })
    }
    throw err
  }
}

// List audio inputs. Labels are empty until the site has microphone
// permission (browser privacy rule, all OSes) — call refreshAudioInputs()
// (which briefly opens the mic) to get real names like
// "MX-12USB (Behringer)" / "Scarlett Solo USB".
export async function listAudioInputs() {
  if (typeof window === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return []
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    const seen = new Set()
    const out = []
    for (const d of devices) {
      if (d.kind !== 'audioinput') continue
      const key = `${d.deviceId || ''}|${d.label || ''}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ deviceId: d.deviceId || '', label: d.label || '', groupId: d.groupId || '' })
    }
    return out
  } catch (_) {
    return []
  }
}

// Prompt for permission (if needed), then return labelled inputs. The
// momentary stream is stopped immediately — this only unlocks the names.
export async function refreshAudioInputs(opts = {}) {
  const stream = await openAudioStream(opts)
  stream.getTracks().forEach((t) => t.stop())
  return listAudioInputs()
}

// RMS/peak level of a Float32 sample block, for the input meter.
export function computeLevel(data) {
  let peak = 0
  let sum = 0
  const n = Math.max(1, data.length)
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i])
    if (a > peak) peak = a
    sum += data[i] * data[i]
  }
  return { rms: Math.sqrt(sum / n), peak, clipping: peak > 0.98 }
}

// Capture the microphone, cut it into `chunkMs` clips, decode each clip,
// re-encode as WAV, and hand the WAV Blob to `onChunk`.
// Options: { chunkMs, mode ('room'|'direct'), deviceId, onLevel({rms,peak,clipping}) }
// Returns a stop() function. (Pastor mode uses this with 8s speech chunks.)
export function startCapture(
  onChunk,
  { chunkMs = 8000, mode = 'room', deviceId = '', onLevel = null } = {}
) {
  let mediaRecorder = null
  let stream = null
  let audioCtx = null
  let levelTimer = null
  let cancelled = false

  async function init() {
    stream = await openAudioStream({ mode, deviceId })
    audioCtx = new (window.AudioContext || window.webkitAudioContext)()
    mediaRecorder = new MediaRecorder(stream)

    // Level meter tap (analyser only — recording still uses the raw stream).
    if (onLevel) {
      try {
        const analyser = audioCtx.createAnalyser()
        analyser.fftSize = 2048
        audioCtx.createMediaStreamSource(stream).connect(analyser)
        const buf = new Float32Array(analyser.fftSize)
        levelTimer = setInterval(() => {
          if (cancelled) return
          try {
            analyser.getFloatTimeDomainData(buf)
            onLevel(computeLevel(buf))
          } catch (_) {}
        }, 120)
      } catch (_) {}
    }

    mediaRecorder.ondataavailable = async (e) => {
      if (cancelled || !e.data || e.data.size === 0) return
      try {
        const arr = await e.data.arrayBuffer()
        const audioBuf = await audioCtx.decodeAudioData(arr)
        const wav = audioBufferToWav(audioBuf)
        if (!cancelled) onChunk(wav)
      } catch (err) {
        console.error('chunk convert failed', err)
      }
    }

    mediaRecorder.start(chunkMs)
  }

  // Surface init errors to the caller.
  const ready = init()
  ready.catch(() => {})

  return {
    ready,
    stop() {
      cancelled = true
      if (levelTimer) clearInterval(levelTimer)
      levelTimer = null
      try {
        if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop()
      } catch (_) {}
      try {
        if (stream) stream.getTracks().forEach((t) => t.stop())
      } catch (_) {}
    }
  }
}

// Pure helper (unit-tested): flatten the samples of chunks that fall inside
// the last `windowMs` milliseconds before `nowMs` into one Float32Array.
// Chunks are { timeMs, samples } where timeMs is when the block arrived.
export function assembleWindow(chunks, nowMs, windowMs) {
  const selected = (chunks || []).filter((c) => c.timeMs <= nowMs && c.timeMs >= nowMs - windowMs)
  const out = new Float32Array(selected.reduce((n, c) => n + c.samples.length, 0))
  let off = 0
  for (const c of selected) {
    out.set(c.samples, off)
    off += c.samples.length
  }
  return out
}

// Low-latency rolling capture for worship mode.
//
// Instead of waiting for a whole new 8s block before sending anything, this
// keeps a rolling buffer of the most recent `windowMs` of microphone audio
// (default 5s) and hands a WAV of that window to onChunk every `intervalMs`
// (default 2s). A lyric line therefore reaches Sunbird within ~2s of being
// sung (plus STT time) instead of up to 8s, and because windows overlap, a
// line split across a boundary still appears whole in the next window.
//
// Audio is captured as PCM via AudioContext (ScriptProcessorNode) at the
// context's sample rate and encoded with the same WAV encoder as
// startCapture — mono, no MediaRecorder container quirks.
// Options: { intervalMs, windowMs, targetSampleRate, mode, deviceId, onLevel }
export function startRollingCapture(
  onChunk,
  {
    intervalMs = 2000,
    windowMs = 5000,
    targetSampleRate = 16000,
    mode = 'room',
    deviceId = '',
    onLevel = null
  } = {}
) {
  let stream = null
  let audioCtx = null
  let source = null
  let processor = null
  let sink = null
  let timer = null
  let cancelled = false
  let chunks = []
  let lastLevelMs = 0

  async function init() {
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC || typeof AC.prototype?.createScriptProcessor !== 'function') {
      throw new Error('Web Audio capture (ScriptProcessor) is not supported in this browser.')
    }

    stream = await openAudioStream({ mode, deviceId })
    if (cancelled) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }

    try {
      audioCtx = new AC({ sampleRate: targetSampleRate })
    } catch (_) {
      audioCtx = new AC()
    }

    source = audioCtx.createMediaStreamSource(stream)
    processor = audioCtx.createScriptProcessor(4096, 1, 1)
    sink = audioCtx.createGain()
    sink.gain.value = 0 // inaudible: the node must reach the destination to run

    processor.onaudioprocess = (e) => {
      if (cancelled) return
      const data = e.inputBuffer.getChannelData(0)
      chunks.push({ timeMs: performance.now(), samples: new Float32Array(data) })
      const cutoff = performance.now() - (windowMs + 1000)
      while (chunks.length && chunks[0].timeMs < cutoff) chunks.shift()
      if (onLevel) {
        const nowMs = performance.now()
        if (nowMs - lastLevelMs > 120) {
          lastLevelMs = nowMs
          try {
            onLevel(computeLevel(data))
          } catch (_) {}
        }
      }
    }

    source.connect(processor)
    processor.connect(sink)
    sink.connect(audioCtx.destination)

    if (audioCtx.state === 'suspended') {
      try {
        await audioCtx.resume()
      } catch (_) {}
    }

    timer = setInterval(() => {
      if (cancelled || !audioCtx) return
      const samples = assembleWindow(chunks, performance.now(), windowMs)
      if (samples.length / audioCtx.sampleRate < 1.2) return // too little audio yet
      try {
        const bufferLike = {
          numberOfChannels: 1,
          sampleRate: audioCtx.sampleRate,
          length: samples.length,
          getChannelData: () => samples
        }
        onChunk(audioBufferToWav(bufferLike))
      } catch (err) {
        console.error('rolling chunk encode failed', err)
      }
    }, intervalMs)
  }

  // Surface init errors to the caller.
  const ready = init()
  ready.catch(() => {})

  return {
    ready,
    stop() {
      cancelled = true
      if (timer) clearInterval(timer)
      timer = null
      try {
        processor?.disconnect()
      } catch (_) {}
      try {
        source?.disconnect()
      } catch (_) {}
      sink?.disconnect()
      processor = null
      source = null
      sink = null
      try {
        if (stream) stream.getTracks().forEach((t) => t.stop())
      } catch (_) {}
      stream = null
      try {
        if (audioCtx) audioCtx.close()
      } catch (_) {}
      audioCtx = null
      chunks = []
    }
  }
}
