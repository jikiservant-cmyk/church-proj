// Pure-logic test for the rolling-window assembler in src/lib/audio.js
// (the low-latency worship capture). Run:  node scripts/test_low_latency_capture.mjs
//
// src/lib/*.js are ESM for Next.js but the package has no "type": "module",
// so this harness copies audio.js/wav.js to a temp dir as .mjs (rewriting
// the relative import) and imports the copies — logic under test is identical.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const libDir = join(here, '..', 'src', 'lib')

const tmp = mkdtempSync(join(tmpdir(), 'rolling-'))
writeFileSync(join(tmp, 'wav.mjs'), readFileSync(join(libDir, 'wav.js'), 'utf8'))
writeFileSync(
  join(tmp, 'audio.mjs'),
  readFileSync(join(libDir, 'audio.js'), 'utf8').replace("'./wav.js'", "'./wav.mjs'")
)

const { assembleWindow, startRollingCapture } = await import(join(tmp, 'audio.mjs'))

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

// 1-second blocks at 16kHz, each filled with its own second index so order
// and selection are directly observable in the flattened output.
function block(second) {
  return { timeMs: second * 1000, samples: new Float32Array(16000).fill(second) }
}
const chunks = [0, 1, 2, 3, 4, 5, 6, 7].map(block)

console.log('\n[assembleWindow]')
{
  // At t=7000ms with a 5000ms window: blocks at t=2000..7000 are in-window
  // (now - timeMs <= 5000), i.e. 6 seconds of audio, oldest first.
  const w = assembleWindow(chunks, 7000, 5000)
  check('window = 6 blocks (96k samples)', w.length === 96000, `len=${w.length}`)
  check('oldest in-window block first', w[0] === 2, `first=${w[0]}`)
  check('newest block last', w[w.length - 1] === 7)
  check('block order preserved', w[16000] === 3 && w[32000] === 4 && w[80000] === 7)
}
{
  const early = assembleWindow(chunks, 2500, 5000)
  check('early start: everything so far included', early.length === 48000 && early[0] === 0, `len=${early.length}`)
  const empty = assembleWindow([], 7000, 5000)
  check('no chunks -> empty window', empty.length === 0)
  const stale = assembleWindow(chunks, 60000, 5000)
  check('all stale -> empty window', stale.length === 0)
  const exact = assembleWindow(chunks, 5000, 5000)
  check('boundary block (age == window) included', exact[0] === 0 && exact.length === 96000, `len=${exact.length} first=${exact[0]}`)
}

console.log('\n[startRollingCapture surface]')
check('startRollingCapture is exported', typeof startRollingCapture === 'function')

console.log(`\nSUMMARY: ${passed} passed, ${failed} failed, ${passed + failed} total`)
if (failed) {
  console.log('LOW-LATENCY CAPTURE: FAIL')
  process.exit(1)
}
console.log('LOW-LATENCY CAPTURE: PASS')
