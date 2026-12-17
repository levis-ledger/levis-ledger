// Setup: notifications on this device, Levi's reminder choices, and system health (email intake, backups, alerts).
import { useEffect, useState } from 'react'
import { disablePush, enablePush, pushState, sendTestPush, type PushState } from '../lib/push'
import { supabase } from '../lib/supabase'

type Status = {
  apps_script_key_set: boolean; gmail_intake_last: string | null; watchdog_last: string | null; daily_checks_last: string | null
  backup_last: string | null; export_last: string | null; files_copied: number; files_total: number; emails_last_week: number
  alerts: { severity: string; title: string; detail: string | null; since: string; times: number }[]
}
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const when = (t: string | null) => t ? new Date(t).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }) : 'not yet'
const PUSH_TEXT: Record<PushState, string> = {
  unsupported: 'This browser cannot receive notifications. They still appear in the app under Notifications.',
  'needs-install': 'On iPhone, notifications work only in the Home Screen app (iOS 16.4 or later). Add the app to your Home Screen first.',
  blocked: 'Notifications are blocked for this app. Turn them on in your phone or browser settings, then come back.',
  off: 'Notifications are off on this device.',
  on: 'Notifications are on for this device.',
}

export function SetupOps({ isParent }: { isParent: boolean }) {
  const [push, setPush] = useState<PushState | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [dow, setDow] = useState(0)
  const [days, setDays] = useState(3)
  const [key, setKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = () => {
    void pushState().then(setPush)
    void supabase.rpc('system_status').then(({ data }) => setStatus(data as Status))
    void supabase.from('family_settings').select('levi_reminder_dow,month_end_reminder_days').single().then(({ data }) => {
      if (data) { setDow(data.levi_reminder_dow); setDays(data.month_end_reminder_days) }
    })
  }
  useEffect(load, [])

  async function run(fn: () => Promise<unknown>, done: string | ((r: unknown) => string)) {
    setBusy(true); setError(null); setMsg(null)
    try { const r = await fn(); setMsg(typeof done === 'string' ? done : done(r)); load() }
    catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  return (
    <>
      <h3>Notifications</h3>
      {msg && <p role="status" className="ok">{msg}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      <p className="hint">{push ? PUSH_TEXT[push] : '…'}</p>
      {push === 'off' && <button disabled={busy} onClick={() => run(enablePush, 'Notifications are on for this device.')}>Turn on notifications</button>}
      {push === 'on' && <>
        <button disabled={busy} onClick={() => run(sendTestPush, (r) => (r as { sent: number }).sent ? 'Test sent. It should appear in a few seconds.' : 'The test could not be delivered. It is in Notifications.')}>Send me a test</button>{' '}
        <button className="secondary" disabled={busy} onClick={() => run(disablePush, 'Notifications are off for this device.')}>Turn off</button>
      </>}
      <p className="hint">You'll hear about: {isParent
        ? 'items waiting for approval (once a month), settlement steps, and system problems.'
        : 'receipts to finish (weekly), month end, parent corrections and approvals, settlements, and your budget at 75%, 90% and 100%.'} No messages between 9 PM and 8 AM.</p>
      {!isParent && (
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => {
          const { error: e2 } = await supabase.rpc('set_reminder_options', { p_dow: dow, p_month_end_days: days }); if (e2) throw new Error(e2.message)
        }, 'Reminder choices saved.') }}>
          <label>Weekly receipt reminder on<select value={dow} onChange={(e) => setDow(Number(e.target.value))}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></label>
          <label>Month-end reminder, days before the end<input type="number" min={0} max={10} value={days} onChange={(e) => setDays(Number(e.target.value))} /></label>
          <button type="submit" disabled={busy}>Save reminder choices</button>
        </form>
      )}

      <h3>System health</h3>
      {!status ? <p className="hint">…</p> : <>
        {status.alerts.length > 0 && <ul className="alerts">{status.alerts.map((a, i) => (
          <li key={i} className={a.severity === 'critical' ? 'error' : 'warn'}>
            <strong>{a.severity === 'critical' ? 'Urgent: ' : ''}{a.title}</strong>{a.detail ? <div>{a.detail}</div> : null}
            <div className="sub">Since {when(a.since)}{a.times > 1 ? ` · ${a.times} times` : ''}</div>
          </li>))}</ul>}
        {isParent && !status.alerts.length && <p className="ok">No problems right now.</p>}
        <ul className="hint">
          <li>Email receipts last checked: {when(status.gmail_intake_last)} ({status.emails_last_week} received this week)</li>
          <li>Last weekly backup: {when(status.backup_last)} · receipt copies in Google Drive: {status.files_copied} of {status.files_total}</li>
          <li>Last monthly export: {when(status.export_last)}</li>
          <li>Daily health check: {when(status.daily_checks_last)} · hourly watchdog: {when(status.watchdog_last)}</li>
        </ul>
        <p className="hint">To add a receipt by email, forward it to <strong>levisledger@gmail.com</strong> from your own email address. It shows up in the inbox within about 15 minutes.</p>
        {isParent && <>
          <h4>Google connection key</h4>
          <p className="hint">{status.apps_script_key_set ? 'A key is set. Make a new one only if the old one was lost or exposed: the old key stops working at once.'
            : 'Needed once, when setting up the Google Apps Script in levisledger@gmail.com.'}</p>
          {key ? <div className="keybox">
            <p className="warn">Copy this now. It will not be shown again. Paste it into the Apps Script's Script properties as LEDGER_KEY, never into chat or email.</p>
            <code style={{ wordBreak: 'break-all' }}>{key}</code>{' '}
            <button onClick={() => void navigator.clipboard?.writeText(key)}>Copy</button>{' '}
            <button className="secondary" onClick={() => setKey(null)}>Done, hide it</button>
          </div> : <button className="secondary" disabled={busy} onClick={() => {
            if (status.apps_script_key_set && !confirm('Make a new key? The Apps Script stops working until you paste the new key into it.')) return
            void run(async () => { const { data, error: e2 } = await supabase.rpc('create_apps_script_key'); if (e2) throw new Error(e2.message); setKey(data as string) }, 'New key made.')
          }}>{status.apps_script_key_set ? 'Make a new key' : 'Create connection key'}</button>}
        </>}
      </>}
    </>
  )
}
