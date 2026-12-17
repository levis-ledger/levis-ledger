import type { Session } from '@supabase/supabase-js'
import { useCallback, useEffect, useState } from 'react'
import { loadRefs, rpc, type Refs } from './lib/api'
import { applyTheme, loadTheme, saveTheme, type Theme } from './lib/theme'
import { configError, supabase } from './lib/supabase'
import { Activity } from './screens/Activity'
import { AddMore } from './screens/AddMore'
import { Dashboard, type Go } from './screens/Dashboard'
import { ExpenseForm } from './screens/ExpenseForm'
import { Home } from './screens/Home'
import { Notifications, unreadCount } from './screens/Notifications'
import { ReceiptReview } from './screens/ReceiptReview'
import { Reconciliation } from './screens/Reconciliation'
import { Reports } from './screens/Reports'
import { Savings } from './screens/Savings'
import { GettingStarted } from './screens/GettingStarted'
import { Setup } from './screens/Setup'
import { SetupOps } from './screens/SetupOps'
import { SignIn } from './screens/SignIn'

type Me = { role: 'levi' | 'parent'; display_name: string; parental_access_active: boolean }
const TABS = ['Home', 'Activity', 'Add', 'Savings', 'Reconciliation'] as const
type Tab = (typeof TABS)[number]
type View = { kind: 'tab' } | { kind: 'receipt'; id: string } | { kind: 'manual' } | { kind: 'setup' } | { kind: 'reports' } | { kind: 'notifications' }

export default function App() {
  const [theme, setTheme] = useState<Theme>(() => loadTheme())
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const [tab, setTab] = useState<Tab>('Home')
  const [view, setView] = useState<View>({ kind: 'tab' })
  const [refs, setRefs] = useState<Refs | null>(null)
  const [tick, setTick] = useState(0)
  const [flash, setFlash] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [unread, setUnread] = useState(0)

  // Links from notifications open the right screen: /?tab=activity, setup, savings, reconcile, notifications.
  const openLink = useCallback((url: string) => {
    const t = new URLSearchParams(url.split('?')[1] ?? '').get('tab')
    const tabs: Record<string, Tab> = { home: 'Home', activity: 'Activity', add: 'Add', savings: 'Savings', reconcile: 'Reconciliation' }
    if (t === 'setup') setView({ kind: 'setup' })
    else if (t === 'notifications') setView({ kind: 'notifications' })
    else { setTab(tabs[t ?? ''] ?? 'Home'); setView({ kind: 'tab' }) }
    window.scrollTo(0, 0)
  }, [])
  useEffect(() => {
    if (window.location.search) { openLink(window.location.search); window.history.replaceState(null, '', '/') }
  }, [openLink])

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

  const reloadRefs = useCallback(() => {
    loadRefs().then((r) => { setRefs(r); setLoadError(null) }).catch((e) => setLoadError((e as Error).message))
  }, [])
  useEffect(() => { if (me) reloadRefs() }, [me, reloadRefs])
  useEffect(() => {
    if (!me) return
    const check = () => { void unreadCount().then(setUnread) }
    check()
    const onVis = () => { if (document.visibilityState === 'visible') check() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [me, tick, view.kind])

  const changed = useCallback(() => { setTick((t) => t + 1); reloadRefs() }, [reloadRefs])
  const back = useCallback((msg?: string) => { setView({ kind: 'tab' }); setFlash(msg ?? null); setTick((t) => t + 1) }, [])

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
  const isParent = me.role === 'parent'
  const go: Go = (to) => {
    setFlash(null)
    if (to === 'Reports') setView({ kind: 'reports' })
    else { setTab(to); setView({ kind: 'tab' }) }
    window.scrollTo(0, 0)
  }

  let body: React.ReactNode
  if (loadError) body = <p role="alert" className="error">{loadError}</p>
  else if (!refs) body = <p>Loading…</p>
  else if (view.kind === 'receipt') {
    body = <ReceiptReview key={view.id} id={view.id} refs={refs} isParent={isParent} onDone={back} onChanged={changed} />
  } else if (view.kind === 'manual') {
    body = (
      <section>
        <button className="link back" onClick={() => back()}>← Back</button>
        <h2>Expense without a receipt</h2>
        <ExpenseForm refs={refs} isParent={isParent} start={{}} submitLabel="Save expense"
          onSubmit={async (e) => { await rpc.postExpense(e); changed(); back('Expense saved.') }} />
      </section>
    )
  } else if (view.kind === 'setup') {
    body = <><button className="link back" onClick={() => back()}>← Back</button><h2>Setup</h2><GettingStarted refs={refs} isParent={isParent} onChanged={changed} /><Setup refs={refs} onChanged={changed} />
      <section className="setup"><SetupOps isParent={isParent} /></section></>
  } else if (view.kind === 'notifications') {
    body = <><button className="link back" onClick={() => back()}>← Back</button><h2>Notifications</h2><Notifications onOpen={openLink} /></>
  } else if (view.kind === 'reports') {
    body = <><button className="link back" onClick={() => back()}>← Back</button><h2>Charts and reports</h2><Reports refs={refs} /></>
  } else if (tab === 'Home' || tab === 'Add') {
    const inbox = <Home refs={refs} tick={tick} refresh={changed} onOpen={(id) => setView({ kind: 'receipt', id })} onManual={() => setView({ kind: 'manual' })} />
    body = tab === 'Home'
      ? <><Dashboard isParent={isParent} tick={tick} go={go} />{inbox}</>
      : <>{inbox}<AddMore refs={refs} onChanged={changed} go={go} /></>
  } else if (tab === 'Activity') {
    body = <Activity refs={refs} isParent={isParent} onChanged={changed} onOpenReceipt={(id) => setView({ kind: 'receipt', id })} />
  } else if (tab === 'Reconciliation') {
    body = <Reconciliation refs={refs} isParent={isParent} onChanged={changed} />
  } else {
    body = <Savings isParent={isParent} onChanged={changed} />
  }

  return (
    <div className="shell">
      <header>
        <h1>Levi's Ledger</h1>
        <span className="who">{me.display_name}{isParent ? ' · Parent' : ''}</span>
        <button className="link" onClick={() => { setUnread(0); setView({ kind: 'notifications' }) }}
                aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'}>Notifications{unread ? ` (${unread})` : ''}</button>
        <button className="link" onClick={() => go('Reports')}>Reports</button>
        <button className="link" onClick={() => setView({ kind: 'setup' })}>Setup</button>
        {toggle}
        <button className="link" onClick={() => supabase.auth.signOut()}>Sign out</button>
      </header>
      <main id="content" tabIndex={-1}>
        {view.kind === 'tab' && <h2>{tab}</h2>}
        {flash && view.kind === 'tab' && <p role="status" className="ok">{flash}</p>}
        {body}
      </main>
      <nav aria-label="Main">
        {TABS.map((t) => (
          <button key={t} aria-current={view.kind === 'tab' && t === tab ? 'page' : undefined}
                  onClick={() => { setTab(t); setView({ kind: 'tab' }); setFlash(null) }}>{t}</button>
        ))}
      </nav>
    </div>
  )
}
