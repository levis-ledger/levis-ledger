// Runs apps-script/Code.js in Node with stand-ins for Google's services (Gmail, Drive, UrlFetch, Mail, triggers),
// so the real script can be exercised against the LOCAL Supabase stack. HTTP calls are real (synchronous, via curl),
// exactly as Apps Script's UrlFetchApp is synchronous.
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'

const tmp = mkdtempSync(join(tmpdir(), 'gas-'))
const toBuf = (b: number[] | Uint8Array | Buffer) => Buffer.from(Uint8Array.from(b as ArrayLike<number>, (x) => x & 255))
const signed = (b: Buffer) => Array.from(b, (x) => (x > 127 ? x - 256 : x))

export class Blob {
  constructor(public bytes: Buffer, public type: string, public name: string) {}
  getBytes() { return signed(this.bytes) }
  getContentType() { return this.type }
  getName() { return this.name }
  getSize() { return this.bytes.length }
  getDataAsString() { return this.bytes.toString('utf8') }
  getAs(type: string) {
    if (type !== 'application/pdf') throw new Error('only pdf')
    const text = this.bytes.toString('utf8').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    return new Blob(Buffer.from(`%PDF-1.4\n% converted email\n(${text})\n%%EOF\n`), 'application/pdf', 'email.pdf')
  }
}

export class Message {
  thread!: Thread
  constructor(public o: { from: string; subject: string; body?: string; html?: string; date?: Date
                          attachments?: Array<{ name: string; type: string; bytes: Buffer }> }, public id = randomUUID().slice(0, 16)) {}
  getId() { return this.id }
  getFrom() { return this.o.from }
  getSubject() { return this.o.subject }
  getDate() { return this.o.date ?? new Date() }
  getPlainBody() { return this.o.body ?? '' }
  getBody() { return this.o.html ?? this.o.body ?? '' }
  getThread() { return this.thread }
  getAttachments() { return (this.o.attachments ?? []).map((a) => new Blob(a.bytes, a.type, a.name)) }
}

export class Thread {
  labels = new Set<string>()
  constructor(public messages: Message[]) { messages.forEach((m) => (m.thread = this)) }
  getMessages() { return this.messages }
  addLabel(l: { name: string }) { this.labels.add(l.name); return this }
}

class Iter<T> {
  constructor(private items: T[]) {}
  hasNext() { return this.items.length > 0 }
  next() { return this.items.shift()! }
}

export class DriveFile {
  constructor(public id: string, public blob: Blob, public corrupt = false) {}
  getId() { return this.id }
  getName() { return this.blob.name }
  getBlob() {
    if (!this.corrupt) return this.blob
    const b = Buffer.from(this.blob.bytes); b[b.length - 1] ^= 1
    return new Blob(b, this.blob.type, this.blob.name)
  }
}

export class Folder {
  folders = new Map<string, Folder>()
  files: DriveFile[] = []
  constructor(public name: string, private drive: FakeDrive) {}
  getFoldersByName(n: string) { return new Iter(this.folders.has(n) ? [this.folders.get(n)!] : []) }
  createFolder(n: string) { const f = new Folder(n, this.drive); this.folders.set(n, f); return f }
  getFilesByName(n: string) { return new Iter(this.files.filter((f) => f.getName() === n)) }
  createFile(b: Blob) {
    const f = new DriveFile(randomUUID(), new Blob(Buffer.from(b.bytes), b.type, b.name), this.drive.corruptNext > 0)
    if (this.drive.corruptNext > 0) this.drive.corruptNext--
    this.files.push(f); return f
  }
  at(path: string): Folder | undefined {
    return path.split('/').reduce<Folder | undefined>((f, p) => f?.folders.get(p), this)
  }
  allFiles(): DriveFile[] { return [...this.files, ...[...this.folders.values()].flatMap((f) => f.allFiles())] }
}

export class FakeDrive { corruptNext = 0; root = new Folder('My Drive', this) }

export type Env = {
  props: Record<string, string>
  me: string
  threads: Thread[]
  drive: FakeDrive
  mail: Array<{ to: string; subject: string; body: string }>
  triggers: Array<{ handler: string; id: string }>
  appStatus: number             // what the app website answers
  failFetches: number           // next N server calls fail with a network error (simulated outage)
  failAction: string | null     // this server action answers 500 (simulated server trouble)
  fetchLog: string[]
}

export function newEnv(props: Record<string, string>): Env {
  return { props, me: 'levisledger@gmail.com', threads: [], drive: new FakeDrive(), mail: [], triggers: [], appStatus: 200, failFetches: 0, failAction: null, fetchLog: [] }
}

function httpSync(url: string, o: { method?: string; payload?: string; headers?: Record<string, string>; contentType?: string }) {
  const out = join(tmp, randomUUID())
  const args = ['-s', '-o', out, '-w', '%{http_code}', '-X', (o.method ?? 'get').toUpperCase(), '--max-time', '60']
  for (const [k, v] of Object.entries(o.headers ?? {})) args.push('-H', `${k}: ${v}`)
  if (o.contentType) args.push('-H', `Content-Type: ${o.contentType}`)
  if (o.payload != null) args.push('--data-binary', '@-')
  args.push(url)
  let code = 0
  try { code = Number(execFileSync('curl', args, { input: o.payload ?? '', maxBuffer: 64 << 20 }).toString()) }
  catch { code = 0 }
  if (!code) throw new Error(`Address unavailable: ${url}`)
  const body = readFileSync(out)
  return { code, body }
}

export function loadScript(env: Env) {
  const code = readFileSync(join(process.cwd(), 'apps-script/Code.js'), 'utf8')
  const labels = new Map<string, { name: string; getName(): string }>()
  const trig = (handler: string) => {
    const t = { handler, id: randomUUID() }
    const b = { timeBased: () => b, everyMinutes: () => b, everyHours: () => b, onWeekDay: () => b, atHour: () => b,
                onMonthDay: () => b, after: () => b,
                create: () => { env.triggers.push(t); return { getUniqueId: () => t.id, getHandlerFunction: () => handler } } }
    return b
  }
  const ctx = vm.createContext({
    console, JSON, Date, Math, Object, String, Number, Error, Array,
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k: string) => env.props[k] ?? null,
      setProperty: (k: string, v: string) => {
        if (Buffer.byteLength(v) > 9000) throw new Error(`property ${k} over the 9 KB Apps Script limit`)
        env.props[k] = v
      } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => env.me }) },
    MailApp: { sendEmail: (to: string, subject: string, body: string) => env.mail.push({ to, subject, body }) },
    GmailApp: {
      search: () => env.threads,
      getUserLabelByName: (n: string) => labels.get(n) ?? null,
      createLabel: (n: string) => { const l = { name: n, getName: () => n }; labels.set(n, l); return l },
    },
    DriveApp: { getRootFolder: () => env.drive.root },
    ScriptApp: {
      WeekDay: { SUNDAY: 'SUNDAY' },
      getProjectTriggers: () => env.triggers.map((t) => ({ getUniqueId: () => t.id, getHandlerFunction: () => t.handler })),
      deleteTrigger: (t: { getUniqueId(): string }) => { env.triggers = env.triggers.filter((x) => x.id !== t.getUniqueId()) },
      newTrigger: trig,
    },
    UrlFetchApp: {
      fetch: (url: string, o: { method?: string; payload?: string; headers?: Record<string, string>; contentType?: string; muteHttpExceptions?: boolean } = {}) => {
        url = url.replace('http://kong:8000', 'http://127.0.0.1:54321')   // local stack's internal address for signed links
        env.fetchLog.push(url)
        if (url.startsWith('https://levis-ledger.vercel.app')) {
          return { getResponseCode: () => env.appStatus, getContentText: () => '', getBlob: () => new Blob(Buffer.alloc(0), 'text/html', 'x') }
        }
        if (env.failFetches > 0 && url.includes('/functions/')) { env.failFetches--; throw new Error('Address unavailable (simulated)') }
        if (env.failAction && String(o.payload ?? '').includes(`"action":"${env.failAction}"`)) {
          return { getResponseCode: () => 500, getContentText: () => '{"error":"simulated"}', getBlob: () => new Blob(Buffer.alloc(0), 'x', 'x') }
        }
        const r = httpSync(url, o)
        if (!o.muteHttpExceptions && r.code >= 400) throw new Error(`Request failed ${r.code}`)
        return { getResponseCode: () => r.code, getContentText: () => r.body.toString('utf8'),
                 getBlob: () => new Blob(r.body, 'application/octet-stream', 'download') }
      },
    },
    Utilities: {
      sleep: () => {},
      base64Encode: (b: number[]) => toBuf(b).toString('base64'),
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (_a: string, b: number[] | string) => signed(createHash('sha256').update(typeof b === 'string' ? Buffer.from(b) : toBuf(b)).digest()),
      formatDate: (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d),
      newBlob: (data: string | number[], type: string, name: string) =>
        new Blob(typeof data === 'string' ? Buffer.from(data, 'utf8') : toBuf(data), type, name ?? 'blob'),
    },
  })
  vm.runInContext(code, ctx, { filename: 'Code.js' })
  return ctx as unknown as {
    setup(): string; intake(): Record<string, number>; watchdog(): { problems: string[]; emailed: number }
    backupWeekly(): Record<string, unknown>; exportMonthly(): Record<string, unknown>
  }
}

export function writeTemp(name: string, data: string | Buffer) { const p = join(tmp, name); writeFileSync(p, data); return p }
