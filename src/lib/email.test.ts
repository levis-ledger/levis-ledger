import { describe, expect, it } from 'vitest'
import { normaliseCode, normaliseEmail } from './email'

describe('sign-in input', () => {
  it('accepts and tidies an email', () => expect(normaliseEmail('  Levi@Example.COM ')).toBe('levi@example.com'))
  it('rejects a malformed email', () => expect(normaliseEmail('levi@')).toBeNull())
  it('accepts a 6-digit code with spaces', () => expect(normaliseCode('123 456')).toBe('123456'))
  it('accepts an 8-digit code (Supabase default length)', () => expect(normaliseCode('1234 5678')).toBe('12345678'))
  it('rejects a short, long or non-numeric code', () => {
    expect(normaliseCode('123456789')).toBeNull()
    expect(normaliseCode('12345')).toBeNull()
    expect(normaliseCode('12a456')).toBeNull()
  })
})
