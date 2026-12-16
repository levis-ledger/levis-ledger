import { useState } from 'react'
import { normaliseCode, normaliseEmail } from '../lib/email'
import { supabase } from '../lib/supabase'

export function SignIn() {
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function sendCode(e: React.FormEvent) {
    e.preventDefault()
    const clean = normaliseEmail(email)
    if (!clean) return setMessage('Please enter a valid email address.')
    setBusy(true); setMessage(null)
    // shouldCreateUser:false keeps the app invite-only; unknown emails get no account.
    const { error } = await supabase.auth.signInWithOtp({ email: clean, options: { shouldCreateUser: false } })
    setBusy(false)
    if (error) return setMessage('We could not send a code. Check the address, or ask Jeff to confirm you have been invited.')
    setEmail(clean); setStep('code'); setMessage(`We sent a sign-in code to ${clean}. It expires in 10 minutes.`)
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault()
    const clean = normaliseCode(code)
    if (!clean) return setMessage('Enter the code from the email (6 to 8 digits).')
    setBusy(true); setMessage(null)
    const { error } = await supabase.auth.verifyOtp({ email, token: clean, type: 'email' })
    setBusy(false)
    if (error) setMessage('That code did not work. It may have expired; you can request a new one.')
  }

  return (
    <main className="signin">
      <h1>Levi's Ledger</h1>
      {step === 'email' ? (
        <form onSubmit={sendCode}>
          <label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="email" inputMode="email" value={email}
                 onChange={(e) => setEmail(e.target.value)} required />
          <button type="submit" disabled={busy}>{busy ? 'Sending…' : 'Email me a code'}</button>
        </form>
      ) : (
        <form onSubmit={verify}>
          <label htmlFor="code">Code from your email</label>
          <input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={10} value={code}
                 onChange={(e) => setCode(e.target.value)} required />
          <button type="submit" disabled={busy}>{busy ? 'Checking…' : 'Sign in'}</button>
          <button type="button" className="link" onClick={() => { setStep('email'); setCode(''); setMessage(null) }}>
            Use a different email or resend
          </button>
        </form>
      )}
      {message && <p role="status" className="message">{message}</p>}
    </main>
  )
}
