// Tier 1 reading, on the phone or computer (spec §15): PDF text extraction, or free open-source OCR (Tesseract)
// for photos and scanned PDFs. Images never leave the device for reading. Then tier 2 rules propose fields.
import type { Worker } from 'tesseract.js'
import { downloadFile, findRule, rpc, today, type MerchantRule, type ReceiptFile } from './api'
import { grayToRgba, prepareForOcr, straighten, toGray } from './imagePrep'
import { PARSER_VERSION, parseReceiptText, type ReceiptFields } from './receiptParse'

let worker: Promise<Worker> | null = null
const MAX_OCR_SIDE = 2000   // big enough for receipt text; smaller keeps iPhone memory use down
// A reading must never hang silently (a phone can stall loading the reader or reading a large photo). Each step gets
// a time limit; when it runs out the receipt is marked "could not be read" with the step named, so the person can try
// again or type it in, and the next attempt starts a fresh reader.
const LOAD_LIMIT_MS = 60_000
const PAGE_LIMIT_MS = 90_000

function limit<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Reading stopped: ${what} took too long${workerError ? ` (${workerError})` : ''}. Try again on Wi-Fi, or enter it by hand.`)), ms)
    p.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })
}

// Progress shown to the person while reading ("Loading the reader 40%", "Reading 70%"), so a stall is visible and
// its step can be reported. Errors the reader raises inside its own thread are kept so a stall can name them.
let progress: ((text: string) => void) | null = null
let workerError: string | null = null
function say(text: string) { progress?.(text) }
const STEP: Record<string, string> = {
  'loading tesseract core': 'Loading the reader', 'initializing tesseract': 'Starting the reader',
  'loading language traineddata': 'Loading the reader', 'initializing api': 'Starting the reader',
  'recognizing text': 'Reading',
}

function resetWorker() {
  const w = worker
  worker = null
  void w?.then((x) => x.terminate()).catch(() => undefined)
}

function ocrWorker(): Promise<Worker> {
  worker ??= (async () => {
    const { createWorker } = await import('tesseract.js')
    const base = new URL('/ocr/', location.href).href
    workerError = null
    const w = await createWorker('eng', 1, {
      workerPath: base + 'worker.min.js', corePath: base, langPath: base.replace(/\/$/, ''), gzip: true,
      // Load the reader straight from this site: the site's security rules (vercel.json) refuse blob: workers.
      workerBlobURL: false,
      logger: (m) => { const step = STEP[m.status]; if (step) say(`${step}${m.progress > 0 && m.progress < 1 ? ` ${Math.round(m.progress * 100)}%` : ''}…`) },
      errorHandler: (e: unknown) => { workerError = String((e as Error)?.message ?? e).slice(0, 200) },
    })
    await w.setParameters({ tessedit_pageseg_mode: '4' as never, preserve_interword_spaces: '1' })
    return w
  })()
  worker.catch(() => { worker = null })
  return worker
}

const pause = () => new Promise<void>((r) => setTimeout(r, 30))   // let the screen show the latest step

async function canvasFromBitmap(src: CanvasImageSource & { width: number; height: number }): Promise<HTMLCanvasElement> {
  const scale = Math.min(1, MAX_OCR_SIDE / Math.max(src.width, src.height))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(src.width * scale)); c.height = Math.max(1, Math.round(src.height * scale))
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(src, 0, 0, c.width, c.height)
  say('Cleaning up the photo…')
  await pause()
  const img = ctx.getImageData(0, 0, c.width, c.height)
  const prepared = straighten(prepareForOcr(toGray(img.data, c.width, c.height), c.width, c.height), c.width, c.height)
  ctx.putImageData(new ImageData(grayToRgba(prepared) as Uint8ClampedArray<ArrayBuffer>, c.width, c.height), 0, 0)
  return c
}

/**
 * Open a photo as an <img>. iPhone Safari can stall on createImageBitmap, so the ordinary image decoder is used; it
 * also turns the photo the right way up from its camera data.
 */
async function openPhoto(blob: Blob, mime: string): Promise<HTMLCanvasElement> {
  // A downloaded file may arrive without its type; give it the stored one so the phone knows how to decode it.
  const url = URL.createObjectURL(blob.type.startsWith('image/') ? blob : new Blob([blob], { type: mime || 'image/jpeg' }))
  try {
    const img = new Image()
    img.decoding = 'async'
    const loaded = new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('This photo could not be opened. Try a JPEG or PNG photo, or enter it by hand.'))
    })
    img.src = url
    await limit(loaded, LOAD_LIMIT_MS, 'opening the photo')
    const w = img.naturalWidth, h = img.naturalHeight
    if (!w || !h) throw new Error('This photo could not be opened. Try a JPEG or PNG photo, or enter it by hand.')
    return await canvasFromBitmap(Object.assign(img, { width: w, height: h }))
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function ocrCanvas(c: HTMLCanvasElement): Promise<{ text: string; confidence: number }> {
  try {
    const w = await limit(ocrWorker(), LOAD_LIMIT_MS, 'loading the receipt reader')
    const { data } = await limit(w.recognize(c), PAGE_LIMIT_MS, 'reading the photo')
    return { text: data.text, confidence: Math.round(data.confidence) }
  } catch (e) {
    resetWorker()
    throw e
  }
}

/** A readable message from anything thrown (the reader can reject with plain text, an event or nothing at all). */
export function errorText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message
  if (typeof e === 'string' && e.trim()) return e.trim().slice(0, 300)
  const m = (e as { message?: unknown } | null)?.message
  if (typeof m === 'string' && m) return m.slice(0, 300)
  if (e && typeof e === 'object' && 'type' in e) return `reader error (${String((e as { type: unknown }).type)})${workerError ? `: ${workerError}` : ''}`
  return workerError ? `reader error: ${workerError}` : 'Could not be read (no reason given). Try again, or enter it by hand.'
}

/** Rebuild lines from a PDF page's positioned text pieces. */
function pdfLines(items: { str: string; transform: number[] }[]): string {
  const rows = new Map<number, { x: number; s: string }[]>()
  for (const it of items) {
    if (!it.str.trim()) continue
    const y = Math.round(it.transform[5] / 3) * 3
    const row = rows.get(y) ?? []
    row.push({ x: it.transform[4], s: it.str })
    rows.set(y, row)
  }
  return [...rows.entries()].sort((a, b) => b[0] - a[0])
    .map(([, r]) => r.sort((a, b) => a.x - b.x).map((p) => p.s).join(' ').replace(/\s{2,}/g, ' ')).join('\n')
}

async function readPdf(blob: Blob): Promise<{ text: string; confidence: number | null; tier: 'pdf_text' | 'ocr' }> {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  // PDFs are untrusted input: only their text and page images are used; links and scripts are ignored.
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise
  let text = ''
  for (let i = 1; i <= Math.min(doc.numPages, 10); i++) {
    const page = await doc.getPage(i)
    const tc = await page.getTextContent()
    text += pdfLines(tc.items as { str: string; transform: number[] }[]) + '\n'
  }
  if (text.replace(/\s/g, '').length >= 20) return { text, confidence: null, tier: 'pdf_text' }
  // Scanned PDF (a picture inside a PDF): render and OCR.
  let all = '', conf = 0, n = 0
  for (let i = 1; i <= Math.min(doc.numPages, 5); i++) {
    const page = await doc.getPage(i)
    const vp = page.getViewport({ scale: 2 })
    const c = document.createElement('canvas')
    c.width = vp.width; c.height = vp.height
    await page.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport: vp }).promise
    const r = await ocrCanvas(await canvasFromBitmap(c))
    all += r.text + '\n'; conf += r.confidence; n++
  }
  return { text: all, confidence: n ? Math.round(conf / n) : null, tier: 'ocr' }
}

/** Apply tier 2 merchant rules: a known store gets its tidy name. (Category is applied on the review screen.) */
export function applyRules(f: ReceiptFields, rules: MerchantRule[]): ReceiptFields {
  const r = findRule(rules, f.merchant)
  return r ? { ...f, merchant: r.display_name } : f
}

/**
 * Read one receipt end to end: claim it, read every file, apply rules, store the result.
 * Returns the new status, or null if another device is already reading it.
 */
export async function readReceipt(receiptId: string, files: ReceiptFile[], rules: MerchantRule[], force = false,
                                  onProgress?: (text: string) => void): Promise<string | null> {
  if (!force && !(await rpc.claim(receiptId))) return null
  progress = onProgress ?? null
  try {
    say('Getting the photo…')
    let text = '', confSum = 0, confN = 0
    let tier: 'ocr' | 'pdf_text' = 'ocr'
    if (files.length === 0) throw new Error('This receipt has no photo or PDF yet. Enter it by hand.')
    for (const f of files) {
      const blob = await limit(downloadFile(f.storage_path), LOAD_LIMIT_MS, 'downloading the photo')
      if (f.mime === 'application/pdf') {
        const r = await readPdf(blob)
        text += r.text + '\n'; tier = r.tier
        if (r.confidence != null) { confSum += r.confidence; confN++ }
      } else {
        say('Preparing the photo…')
        await pause()
        const c = await openPhoto(blob, f.mime)
        say('Loading the reader…')
        await pause()
        const r = await ocrCanvas(c)
        text += r.text + '\n'; confSum += r.confidence; confN++
      }
    }
    if (text.replace(/\s/g, '').length < 5) throw new Error('No text could be read. Try a sharper, well-lit photo, or enter it by hand.')
    say('Saving…')
    const fields = applyRules(parseReceiptText(text, today()), rules)
    const engine = `${tier === 'pdf_text' ? 'pdf.js' : 'tesseract.js 7'} + ${PARSER_VERSION}`
    const res = await rpc.saveExtraction(receiptId, tier, engine, text.slice(0, 30000), confN ? Math.round(confSum / confN) : null, fields)
    return res.status
  } catch (e) {
    const msg = errorText(e)
    try { await rpc.fail(receiptId, msg) } catch (f) {
      // The failure could not be recorded: say so on screen instead of silently going back to "Read it now".
      throw new Error(`${msg} (and it could not be saved: ${errorText(f)})`)
    }
    return 'failed'
  } finally {
    progress = null
  }
}
