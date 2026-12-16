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

/** Grayscale bytes -> RGBA for a canvas. */
export function grayToRgba(g: Uint8Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray(g.length * 4)
  for (let i = 0, j = 0; i < g.length; i++, j += 4) { out[j] = out[j + 1] = out[j + 2] = g[i]; out[j + 3] = 255 }
  return out
}
