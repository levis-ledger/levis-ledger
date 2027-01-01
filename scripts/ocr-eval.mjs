// OCR evaluation for the Phase 3 gate: runs the same free OCR engine the app uses (Tesseract, run locally) on
// receipt images, then the app's own rules (src/lib/receiptParse.ts), and compares with the known answers.
// Usage: node scripts/ocr-eval.mjs IMAGE_DIR TRUTH_DIR   (truth = the receipt .txt each image was made from)
import { readdirSync, readFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { createWorker } from 'tesseract.js'
import { createServer } from 'vite'
import jpeg from 'jpeg-js'

const [imgDir, truthDir] = process.argv.slice(2)
const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' })
const { parseReceiptText } = await vite.ssrLoadModule('/src/lib/receiptParse.ts')
const { receiptIssues } = await vite.ssrLoadModule('/src/lib/receiptChecks.ts')
const { toGray, prepareForOcr, straighten, grayToRgba } = await vite.ssrLoadModule('/src/lib/imagePrep.ts')
const RAW = process.env.RAW === '1'   // RAW=1 skips the app's clean-up step, for comparison
const TILTED = process.env.TILTED === '1'   // TILTED=1 skips straightening, for comparison
const worker = await createWorker('eng', 1, { langPath: join(process.cwd(), 'public/ocr'), gzip: true, cachePath: '/tmp/ocr/cache' })
await worker.setParameters({ tessedit_pageseg_mode: '4', preserve_interword_spaces: '1' })

const KEYS = ['merchant', 'date', 'subtotal_cents', 'tax_cents', 'tip_cents', 'total_cents', 'card_last4']
let silent = 0, fieldsOk = 0, fieldsAll = 0, totalsOk = 0, n = 0, clean = 0
for (const f of readdirSync(imgDir).filter((x) => x.endsWith('.jpg')).sort()) {
  const truthName = basename(f).replace(/-(scan|photo|faded)\.jpg$/, '.txt')
  const truth = parseReceiptText(readFileSync(join(truthDir, truthName), 'utf8'), '2026-12-16')
  const t0 = Date.now()
  let input = readFileSync(join(imgDir, f))
  if (!RAW) {
    const img = jpeg.decode(input, { useTArray: true })
    let g = prepareForOcr(toGray(img.data, img.width, img.height), img.width, img.height)
    if (!TILTED) g = straighten(g, img.width, img.height)
    input = Buffer.from(jpeg.encode({ data: grayToRgba(g), width: img.width, height: img.height }, 95).data)
  }
  const { data } = await worker.recognize(input)
  const got = parseReceiptText(data.text, '2026-12-16')
  const wrong = KEYS.filter((k) => JSON.stringify(got[k]) !== JSON.stringify(truth[k]))
  const itemsOk = JSON.stringify(got.items.map((i) => i.amount_cents)) === JSON.stringify(truth.items.map((i) => i.amount_cents))
  const issues = receiptIssues(got, '2026-12-16').map((i) => i.code)
  n++; fieldsAll += KEYS.length; fieldsOk += KEYS.length - wrong.length
  if (got.total_cents === truth.total_cents) totalsOk++
  if (wrong.length === 0 && itemsOk) clean++
  if ((wrong.length || !itemsOk) && issues.length === 0) silent++   // wrong but nothing flagged: a person must spot it
  console.log(`${f.padEnd(32)} conf ${String(Math.round(data.confidence)).padStart(3)}  ${Date.now() - t0}ms  ` +
    (wrong.length ? `WRONG: ${wrong.map((k) => `${k}=${JSON.stringify(got[k])} (want ${JSON.stringify(truth[k])})`).join('; ')}` : 'fields ok') +
    (itemsOk ? '' : `  items ${JSON.stringify(got.items.map((i) => i.amount_cents))}`) +
    (issues.length ? `  flagged: ${issues.join(',')}` : ''))
  if (process.env.SHOW) console.log(data.text)
}
console.log(`\n${n} images: totals right ${totalsOk}/${n}, fields right ${fieldsOk}/${fieldsAll}, perfect ${clean}/${n}, wrong without any warning ${silent}/${n}`)
await worker.terminate(); await vite.close()
