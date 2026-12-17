// Phone and computer notifications (standard Web Push). iPhone needs iOS 16.4 or later AND the app added to the
// Home Screen; Safari tabs cannot receive pushes. Everything also shows in the app's Notifications list.
import { supabase } from './supabase'

export type PushState = 'unsupported' | 'needs-install' | 'blocked' | 'off' | 'on'

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true

export async function pushState(): Promise<PushState> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return isIos() && !standalone() ? 'needs-install' : 'unsupported'
  }
  if (Notification.permission === 'denied') return 'blocked'
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = await reg?.pushManager.getSubscription()
  return sub ? 'on' : 'off'
}

async function call(action: string) {
  const { data, error } = await supabase.functions.invoke('push', { body: { action } })
  if (error) throw new Error(error.message)
  return data as Record<string, unknown>
}

function keyBytes(b64u: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4))
  const out = new Uint8Array(new ArrayBuffer(s.length))
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

function deviceLabel() {
  const ua = navigator.userAgent
  return (/iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Mac/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : 'Computer') +
         (standalone() ? ' (app)' : ' (browser)')
}

export async function enablePush(): Promise<void> {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications were not allowed. You can allow them in Settings > Notifications.')
  const reg = await navigator.serviceWorker.ready
  const { public_key } = await call('vapid_key') as { public_key: string }
  let sub = await reg.pushManager.getSubscription()
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(public_key) })
  const j = sub.toJSON()
  const { error } = await supabase.rpc('save_push_subscription', { p: { endpoint: j.endpoint, p256dh: j.keys?.p256dh, auth: j.keys?.auth, device_label: deviceLabel() } })
  if (error) throw new Error(error.message)
}

export async function disablePush(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = await reg?.pushManager.getSubscription()
  if (!sub) return
  await supabase.rpc('remove_push_subscription', { p_endpoint: sub.endpoint })
  await sub.unsubscribe()
}

export async function sendTestPush(): Promise<{ sent: number; failed: number }> {
  return await call('test') as { sent: number; failed: number }
}
