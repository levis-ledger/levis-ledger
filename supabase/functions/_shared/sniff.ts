// Decide a file's real type from its first bytes (never trust the email's claimed type or name).
// Only receipt-like files are accepted: PDF, JPEG, PNG, WebP, HEIC/HEIF.

export type Sniffed = { mime: string; ext: string } | null

export function sniff(b: Uint8Array): Sniffed {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x)
  if (b.length < 12) return null
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return { mime: 'application/pdf', ext: 'pdf' }             // %PDF-
  if (at(0, 0xff, 0xd8, 0xff)) return { mime: 'image/jpeg', ext: 'jpg' }
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { mime: 'image/png', ext: 'png' }
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return { mime: 'image/webp', ext: 'webp' }
  if (at(4, 0x66, 0x74, 0x79, 0x70)) {                                                                    // ....ftyp
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11])
    if (['heic', 'heix', 'hevc', 'heim', 'heis'].includes(brand)) return { mime: 'image/heic', ext: 'heic' }
    if (['mif1', 'msf1'].includes(brand)) return { mime: 'image/heif', ext: 'heif' }
  }
  return null
}

export const MAX_EMAIL_FILE_BYTES = 10 * 1024 * 1024

/** Pull the address out of "Name <a@b.c>" and normalise it. */
export function senderAddress(from: string): string | null {
  const m = from.match(/<([^<>\s]+@[^<>\s]+)>/) ?? from.match(/([^\s<>"']+@[^\s<>"']+)/)
  const a = m?.[1]?.trim().toLowerCase()
  return a && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a) ? a : null
}
