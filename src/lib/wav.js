// Encode an AudioBuffer into a 16-bit PCM WAV Blob.
// Browsers' MediaRecorder emits webm/opus, which Sunbird does not accept,
// so we decode it and re-encode as WAV (which Sunbird does accept).
export function audioBufferToWav(buffer) {
  const numCh = buffer.numberOfChannels
  const sampleRate = buffer.sampleRate
  const numFrames = buffer.length
  const bytesPerSample = 2
  const blockAlign = numCh * bytesPerSample
  const dataSize = numFrames * blockAlign
  const ab = new ArrayBuffer(44 + dataSize)
  const view = new DataView(ab)
  let off = 0

  const writeStr = (s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off++, s.charCodeAt(i))
  }

  writeStr('RIFF')
  view.setUint32(off, 36 + dataSize, true)
  off += 4
  writeStr('WAVE')
  writeStr('fmt ')
  view.setUint32(off, 16, true)
  off += 4
  view.setUint16(off, 1, true)
  off += 2
  view.setUint16(off, numCh, true)
  off += 2
  view.setUint32(off, sampleRate, true)
  off += 4
  view.setUint32(off, sampleRate * blockAlign, true)
  off += 4
  view.setUint16(off, blockAlign, true)
  off += 2
  view.setUint16(off, 16, true)
  off += 2
  writeStr('data')
  view.setUint32(off, dataSize, true)
  off += 4

  const channels = []
  for (let c = 0; c < numCh; c++) channels.push(buffer.getChannelData(c))

  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]))
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true)
      off += 2
    }
  }
  return new Blob([ab], { type: 'audio/wav' })
}
