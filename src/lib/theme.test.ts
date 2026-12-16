import { describe, expect, it } from 'vitest'
import { applyTheme, loadTheme, saveTheme } from './theme'

function memoryStorage() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }
}

describe('theme', () => {
  it('follows the device setting until the user chooses', () => {
    const s = memoryStorage()
    expect(loadTheme(s, true)).toBe('dark')
    expect(loadTheme(s, false)).toBe('light')
  })
  it('remembers the user choice over the device setting', () => {
    const s = memoryStorage()
    saveTheme('light', s)
    expect(loadTheme(s, true)).toBe('light')
  })
  it('ignores corrupted saved values', () => {
    const s = memoryStorage()
    s.setItem('ll-theme', 'purple')
    expect(loadTheme(s, false)).toBe('light')
  })
  it('applies the theme to the page', () => {
    const el = document.createElement('html')
    applyTheme('dark', el)
    expect(el.dataset.theme).toBe('dark')
  })
})
