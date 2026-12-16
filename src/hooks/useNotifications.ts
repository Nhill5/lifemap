/*
 * Web Push opt-in for this device.
 * Used by SettingsPage. Subscribes through the service worker's PushManager and
 * stores the subscription in push_subscriptions; the send-notification edge
 * function does the actual sending.
 */
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { urlBase64ToUint8Array } from '@/lib/notifications'

// The VAPID *public* key is not a secret — it's the applicationServerKey sent to
// the push service and embedded in the client. Use the env override if present,
// else this baked-in default. (The matching PRIVATE key lives only in the
// send-notification Edge Function's secrets.)
const VAPID_PUBLIC = (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)
  || 'BHMF4Jmr4nwqU4Pdeh5KQyUzBVWxKyLjptUD6NN40a-gG1cGUXXC9dqRxOlk8A-VAiKzJ2PcPXVsEUBZRMwrLI8'

/**
 * Push state for this browser: support, permission and whether a subscription
 * exists. enable() asks permission, subscribes and saves the endpoint;
 * disable() removes the row first, then unsubscribes.
 */
export function useNotifications() {
  const { user } = useAuth()
  const supported = typeof window !== 'undefined'
    && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

  const [permission, setPermission] = useState<NotificationPermission>(
    supported ? Notification.permission : 'denied',
  )
  const [subscribed, setSubscribed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (!supported) return
    const reg = await navigator.serviceWorker.ready
    const sub = await reg.pushManager.getSubscription()
    setSubscribed(!!sub)
  }, [supported])

  useEffect(() => { refresh() }, [refresh])

  async function enable() {
    setError(null)
    if (!supported) { setError('Push not supported on this browser'); return }
    if (!VAPID_PUBLIC) { setError('Push not configured (missing VAPID key)'); return }
    if (!user) return
    setBusy(true)
    try {
      const perm = await Notification.requestPermission()
      setPermission(perm)
      if (perm !== 'granted') { setError('Notifications were not allowed'); return }

      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC),
      })
      const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } }
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) { setError('Subscription failed'); return }

      await supabase.from('push_subscriptions').upsert({
        user_id: user.id,
        endpoint: json.endpoint,
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
      }, { onConflict: 'endpoint' })
      setSubscribed(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not enable notifications')
    } finally {
      setBusy(false)
    }
  }

  async function disable() {
    setBusy(true)
    setError(null)
    try {
      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.getSubscription()
      if (sub) {
        await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint)
        await sub.unsubscribe()
      }
      setSubscribed(false)
    } finally {
      setBusy(false)
    }
  }

  return { supported, permission, subscribed, busy, error, enable, disable }
}
