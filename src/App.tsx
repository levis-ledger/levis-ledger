import type { Session } from '@supabase/supabase-js'
import { useEffect, useState } from 'react'
import { applyTheme, loadTheme, saveTheme, type Theme } from './lib/theme'
import { configError, supabase } from './lib/supabase'
import { SignIn } from './screens/SignIn'

type Me = { role: 'levi' | 'parent'; display_name: string; parental_access_active: boolean }
const TABS = ['Home', 'Activity', 'Add', 'Savings', 'Reconciliation'] as const
type Tab = (typeof TABS)[number]

export default function App() {
  const [theme, setTheme] = useState<Theme>(() => loadTheme())
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const [tab, setTab] = useState<Tab>('Home')

  useEffect(() => { applyTheme(theme); saveTheme(theme) }, [theme])

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!session) { setMe(undefined); return }
    supabase.rpc('whoami').then(({ data, error }) => setMe(error || !data?.length ? null : (data[0] as Me)))
  }, [session])

  const toggle = (
    <button className="theme-toggle" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
      {theme === 'dark' ? 'Light mode' : 'Dark mode'}
    </button>
  )

  if (configError) return <main className="center"><p role="alert">{configError}</p></main>
  if (session === undefined) return <main className="center"><p>Loading…</p></main>
  if (!session) return <>{toggle}<SignIn /></>
  if (me === undefined) return <main className="center"><p>Loading…</p></main>
  if (me === null) {
    return (
      <main className="center">
        <p role="alert">This account has not been given access to Levi's Ledger.</p>
        <button onClick={() => supabase.auth.signOut()}>Sign out</button>
      </main>
    )
  }

  return (
    <div className="shell">
      <header>
        <h1>Levi's Ledger</h1>
        <span className="who">{me.display_name} · {me.role === 'levi' ? 'Levi' : 'Parent'}</span>
        {toggle}
        <button className="link" onClick={() => supabase.auth.signOut()}>Sign out</button>
      </header>
      <main id="content" tabIndex={-1}>
        <h2>{tab}</h2>
        <p className="placeholder">This section arrives in a later phase.</p>
      </main>
      <nav aria-label="Main">
        {TABS.map((t) => (
          <button key={t} aria-current={t === tab ? 'page' : undefined} onClick={() => setTab(t)}>{t}</button>
        ))}
      </nav>
    </div>
  )
}
