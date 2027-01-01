// Image clean-up before OCR, on plain pixel arrays so it runs the same in the browser and in tests.
// Phone photos of receipts have shadows, tinted paper and faded thermal ink. Dividing each pixel by a blurred copy
// of the image (its local background) removes shading; a contrast stretch then makes faint ink dark again.

/** RGBA (canvas ImageData layout) -> grayscale bytes. */
export function toGray(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Uint8Array {
  const g = new Uint8Array(w * h)
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8
  return g
}

/** Mean over a (2r+1)^2 box around each pixel, using an integral image (fast at any radius). */
function boxBlur(g: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const W = w + 1
  const sum = new Float64Array(W * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) {
      row += g[y * w + x]
      sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + row
    }
  }
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1)
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1)
      const s = sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0]
      out[y * w + x] = s / ((y1 - y0) * (x1 - x0))
    }
  }
  return out
}

/**
 * Estimate the paper brightness around each pixel: the brightest value in coarse blocks (text is dark, so the
 * maximum ignores it), smoothed and spread back to full size.
 */
function paperBackground(g: Uint8Array, w: number, h: number): Uint8Array {
  const k = Math.max(8, Math.round(Math.min(w, h) / 60))     // block size, a little larger than a letter
  const bw = Math.ceil(w / k), bh = Math.ceil(h / k)
  const blocks = new Uint8Array(bw * bh)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const b = ((y / k) | 0) * bw + ((x / k) | 0)
      if (g[y * w + x] > blocks[b]) blocks[b] = g[y * w + x]
    }
  }
  const smooth = boxBlur(blocks, bw, bh, 1)
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const fy = Math.min(bh - 1, Math.max(0, (y + 0.5) / k - 0.5)), y0 = fy | 0, y1 = Math.min(bh - 1, y0 + 1), ty = fy - y0
    for (let x = 0; x < w; x++) {
      const fx = Math.min(bw - 1, Math.max(0, (x + 0.5) / k - 0.5)), x0 = fx | 0, x1 = Math.min(bw - 1, x0 + 1), tx = fx - x0
      const a = smooth[y0 * bw + x0] * (1 - tx) + smooth[y0 * bw + x1] * tx
      const b = smooth[y1 * bw + x0] * (1 - tx) + smooth[y1 * bw + x1] * tx
      out[y * w + x] = a * (1 - ty) + b * ty
    }
  }
  return out
}

/**
 * Flatten lighting and stretch contrast. Returns grayscale bytes: paper white, ink black.
 * Areas much darker than the paper (the table the receipt lies on) are turned white so they are not read as text.
 */
export function prepareForOcr(gray: Uint8Array, w: number, h: number): Uint8Array {
  const bg = paperBackground(gray, w, h)
  const hist = new Uint32Array(256)
  for (let i = 0; i < bg.length; i++) hist[bg[i]]++
  let c = 0, paper = 255
  for (let v = 255; v >= 0; v--) { c += hist[v]; if (c >= bg.length * 0.25) { paper = v; break } }   // typical paper level
  const flat = new Uint8Array(w * h)
  for (let i = 0; i < flat.length; i++) {
    flat[i] = bg[i] < paper * 0.6 ? 255 : Math.min(255, Math.round((gray[i] / Math.max(bg[i], 1)) * 255))
  }
  // Stretch: the darkest 0.5% of pixels become black, anything within ~8% of the paper becomes white.
  const fh = new Uint32Array(256)
  for (let i = 0; i < flat.length; i++) fh[flat[i]]++
  c = 0; let lo = 0
  for (let v = 0; v < 256; v++) { c += fh[v]; if (c >= flat.length * 0.005) { lo = v; break } }
  const hi = Math.max(lo + 1, 235)
  const out = new Uint8Array(w * h)
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(((flat[i] - lo) * 255) / (hi - lo))))
  return out
}

// ---- Straightening -------------------------------------------------------------------------------------------------
// A receipt photographed at an angle has sloping lines, often sloping more at one end than the other. The reader then
// loses the far side of each line, or whole sections (real case: a total and its label ended up two lines apart).

const MAX_SLOPE = 0.3          // about 17 degrees either way
const LEVEL_ENOUGH = 0.012     // under about 0.7 degrees the reader copes; leave the photo untouched

/** Centers of letter-sized dark marks. Table edges, shadows and ruled lines are too big or too thin and are ignored. */
function letterMarks(g: Uint8Array, w: number, h: number): { x: number; y: number }[] {
  const seen = new Uint8Array(w * h)
  const stack = new Int32Array(w * h)
  const marks: { x: number; y: number }[] = []
  const maxSide = Math.max(w, h) * 0.04
  for (let s = 0; s < g.length; s++) {
    if (seen[s] || g[s] >= 140) continue
    let top = 0, x0 = w, x1 = 0, y0 = h, y1 = 0
    stack[top++] = s; seen[s] = 1
    while (top) {
      const p = stack[--top], x = p % w, y = (p / w) | 0
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
          const q = ny * w + nx
          if (!seen[q] && g[q] < 140) { seen[q] = 1; stack[top++] = q }
        }
      }
    }
    const mw = x1 - x0 + 1, mh = y1 - y0 + 1
    if (mh >= 8 && mh <= maxSide && mw <= maxSide * 2) marks.push({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 })
  }
  return marks
}

/**
 * How much the text lines slope: `mid` at the middle of the photo, `change` from top to bottom. Slopes are rise over
 * run (positive = downhill to the right). Tries many slopes and keeps the one that lines the letters up in the
 * tightest rows. Returns level when there is too little text to judge or the gain is small.
 */
export function findSlope(g: Uint8Array, w: number, h: number): { mid: number; change: number } {
  const level = { mid: 0, change: 0 }
  const marks = letterMarks(g, w, h)
  if (marks.length < 40) return level
  const bin = Math.max(2, h / 500), rows = new Float64Array(Math.ceil((h + w) / bin) + 4)
  const score = (mid: number, change: number) => {
    rows.fill(0)
    for (const m of marks) {
      const r = (m.y - (mid + change * (m.y / h - 0.5)) * (m.x - w / 2) + w / 2) / bin
      const i = Math.floor(r), t = r - i
      if (i < 0 || i + 1 >= rows.length) continue
      rows[i] += 1 - t; rows[i + 1] += t
    }
    let s = 0
    for (let i = 0; i < rows.length; i++) s += rows[i] * rows[i]
    return s
  }
  const base = score(0, 0)
  let best = { ...level }, bestScore = base
  const search = (mid: number, change: number, reach: number, step: number) => {
    for (let a = mid - reach; a <= mid + reach + 1e-9; a += step) {
      for (let b = change - reach; b <= change + reach + 1e-9; b += step) {
        if (Math.abs(a) + Math.abs(b) / 2 > MAX_SLOPE) continue
        const s = score(a, b)
        if (s > bestScore) { bestScore = s; best = { mid: a, change: b } }
      }
    }
  }
  search(0, 0, MAX_SLOPE, 0.01)
  search(best.mid, best.change, 0.01, 0.002)
  const steepest = Math.abs(best.mid) + Math.abs(best.change) / 2
  return steepest < LEVEL_ENOUGH || bestScore < base * 1.15 ? level : best
}

/** Slide each column up or down so the text lines run level. Returns the same image when it is already level. */
export function straighten(g: Uint8Array, w: number, h: number): Uint8Array {
  const { mid, change } = findSlope(g, w, h)
  if (mid === 0 && change === 0) return g
  const out = new Uint8Array(w * h).fill(255)
  for (let x = 0; x < w; x++) {
    const dx = x - w / 2
    // A point at height y moves to y - slope(y) * dx. Solve that for the y each output row came from.
    const k = 1 - (change * dx) / h, c = (mid - change / 2) * dx
    for (let y = 0; y < h; y++) {
      const sy = (y + c) / k, y0 = Math.floor(sy)
      if (y0 < 0 || y0 + 1 >= h) continue
      const t = sy - y0
      out[y * w + x] = g[y0 * w + x] * (1 - t) + g[(y0 + 1) * w + x] * t
    }
  }
  return out
}

/** Grayscale bytes -> RGBA for a canvas. */
export function grayToRgba(g: Uint8Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray(g.length * 4)
  for (let i = 0, j = 0; i < g.length; i++, j += 4) { out[j] = out[j + 1] = out[j + 2] = g[i]; out[j + 3] = 255 }
  return out
}
