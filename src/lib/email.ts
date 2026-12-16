export function normaliseEmail(input: string): string | null {
  const e = input.trim().toLowerCase()
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null
}

export function normaliseCode(input: string): string | null {
  const c = input.replace(/\s+/g, '')
  return /^\d{6,8}$/.test(c) ? c : null
}
