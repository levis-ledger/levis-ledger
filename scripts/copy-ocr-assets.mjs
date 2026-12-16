// Copies the free, open-source OCR engine (Tesseract) into public/ocr so the app serves it itself:
// no third-party CDN at run time, and receipt images never leave the phone for reading (spec §15 tier 1).
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const out = join(dirname(new URL(import.meta.url).pathname), '..', 'public', 'ocr')
mkdirSync(out, { recursive: true })
const core = dirname(require.resolve('tesseract.js-core/package.json'))
const tjs = dirname(require.resolve('tesseract.js/package.json'))
const eng = dirname(require.resolve('@tesseract.js-data/eng/package.json'))
for (const f of ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js']) {
  copyFileSync(join(core, f), join(out, f))
}
copyFileSync(join(tjs, 'dist', 'worker.min.js'), join(out, 'worker.min.js'))
copyFileSync(join(eng, '4.0.0_best_int', 'eng.traineddata.gz'), join(out, 'eng.traineddata.gz'))
console.log('OCR assets copied to public/ocr')
