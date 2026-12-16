import { describe, expect, it } from 'vitest'
import { normaliseCode, normaliseEmail } from './email'

describe('sign-in input', () => {
  it('accepts and tidies an email', () => expect(normaliseEmail('  Levi@Example.COM ')).toBe('levi@example.com'))
  it('rejects a malformed email', () => expect(normaliseEmail('levi@')).toBeNull())
  it('accepts a 6-digit code with spaces', () => expect(normaliseCode('123 456')).toBe('123456'))
  it('rejects a short or non-numeric code', () => {
    expect(normaliseCode('12345')).toBeNull()
    expect(normaliseCode('12a456')).toBeNull()
  })
})
