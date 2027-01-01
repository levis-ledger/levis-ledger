import { describe, expect, it } from 'vitest'
import { findSlope, straighten } from './imagePrep'

const W = 900, H = 1200

/** A white page with rows of letter-sized blocks; each row slopes by mid + change * (y / H - 0.5). */
function page(mid: number, change: number): Uint8Array {
  const g = new Uint8Array(W * H).fill(255)
  for (let row = 150; row < 1050; row += 60) {
    const slope = mid + change * (row / H - 0.5)
    for (let n = 0; n < 24; n++) {
      if (n > 9 && n < 17) continue                       // the gap between an item name and its price
      const x0 = 120 + n * 28, y0 = Math.round(row + slope * (x0 - W / 2))
      for (let y = y0; y < y0 + 20; y++) for (let x = x0; x < x0 + 14; x++) g[y * W + x] = 0
    }
  }
  return g
}

describe('straightening tilted receipt photos', () => {
  it('finds the slope of the text lines, including a slope that grows down the page', () => {
    for (const [mid, change] of [[-0.12, 0], [0.1, 0], [-0.12, -0.16]]) {
      const s = findSlope(page(mid, change), W, H)
      expect(Math.abs(s.mid - mid)).toBeLessThan(0.01)
      expect(Math.abs(s.change - change)).toBeLessThan(0.02)
    }
  })

  it('puts a name and its price back on the same row', () => {
    const out = straighten(page(-0.12, -0.16), W, H)
    const again = findSlope(out, W, H)
    expect(Math.abs(again.mid) + Math.abs(again.change) / 2).toBeLessThan(0.02)
  })

  it('leaves level photos and photos with little text exactly as they were', () => {
    const level = page(0, 0)
    expect(straighten(level, W, H)).toBe(level)
    const blank = new Uint8Array(W * H).fill(255)
    expect(straighten(blank, W, H)).toBe(blank)
  })
})
