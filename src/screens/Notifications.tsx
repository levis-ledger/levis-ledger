// Everything the app has told you, newest first. Phone pushes are a copy of these; nothing is lost if a push fails.
import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

type Note = { id: number; title: string; body: string; url: string; created_at: string; read_at: string | null }

export async function unreadCount(): Promise<number> {
  const { count } = await supabase.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null)
  return count ?? 0
}

export function Notifications({ onOpen }: { onOpen: (url: string) => void }) {
  const [notes, setNotes] = useState<Note[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    supabase.from('notifications').select('id,title,body,url,created_at,read_at').order('created_at', { ascending: false }).limit(100)
      .then(({ data, error: e }) => {
        if (e) { setError(e.message); return }
        setNotes(data as Note[])
        if ((data as Note[]).some((n) => !n.read_at)) void supabase.rpc('mark_notifications_read').then(() => {})
      })
  }, [])

  if (error) return <p role="alert" className="error">{error}</p>
  if (!notes) return <p>Loading…</p>
  if (!notes.length) return <p className="hint">Nothing yet. Reminders and messages from the family show up here.</p>
  return (
    <ul className="notes">
      {notes.map((n) => (
        <li key={n.id} className={n.read_at ? '' : 'unread'}>
          <button className="link" onClick={() => onOpen(n.url)}><strong>{n.title}</strong></button>
          <div>{n.body}</div>
          <div className="sub">{new Date(n.created_at).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' })}{n.read_at ? '' : ' · new'}</div>
        </li>
      ))}
    </ul>
  )
}
