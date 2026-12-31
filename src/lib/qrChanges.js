// Supabase reuses the same channel for identical topics. Share the subscription so
// a screen closing or going into the background cannot detach the shift listener.
const clients = new WeakMap()

export function subscribeQrSignal(client, topic, onEvent, onStatus) {
  let topics = clients.get(client)
  if (!topics) { topics = new Map(); clients.set(client, topics) }
  let hub = topics.get(topic)
  const sink = { onEvent, onStatus }
  if (!hub) {
    const channel = client.channel(topic, { config: { private: true } })
    hub = { channel, sinks:new Set([sink]), status:null }
    topics.set(topic, hub)
    channel.on('broadcast', { event:'changed' }, event => {
      for (const listener of hub.sinks) listener.onEvent(event)
    }).subscribe(status => {
      hub.status = status
      for (const listener of hub.sinks) listener.onStatus?.(status)
    })
  } else {
    hub.sinks.add(sink)
    if (hub.status) onStatus?.(hub.status)
  }
  return () => {
    if (!hub.sinks.delete(sink) || hub.sinks.size) return
    queueMicrotask(() => {
      if (!hub.sinks.size && topics.get(topic) === hub) {
        topics.delete(topic)
        void client.removeChannel(hub.channel)
      }
    })
  }
}

// Reconcile screen contents via the same permission-checked RPC after connection gaps.
export function subscribeQrChanges(client, topic, refresh, fallbackMs = 15000) {
  let stopped = false, unsubscribe, timer, burst, generation = 0
  function notify() {
    clearTimeout(burst)
    burst = setTimeout(() => {
      if (!stopped && document.visibilityState === 'visible' && navigator.onLine) refresh()
    }, 180)
  }
  function stop() {
    generation++
    clearInterval(timer)
    clearTimeout(burst)
    unsubscribe?.()
    unsubscribe = null
  }
  function start() {
    if (unsubscribe || stopped || document.visibilityState !== 'visible' || !navigator.onLine) return
    const seq = ++generation
    timer = setInterval(notify, fallbackMs)
    unsubscribe = subscribeQrSignal(client, topic, notify, status => {
        if (stopped || seq !== generation) return
        clearInterval(timer)
        const live = status === 'SUBSCRIBED'
        if (live) notify()
        timer = setInterval(notify, live ? 120000 : fallbackMs)
      })
  }
  function visibility() {
    if (document.visibilityState === 'hidden' || !navigator.onLine) stop()
    else { start(); notify() }
  }
  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('online', visibility)
  window.addEventListener('offline', visibility)
  start()
  return () => {
    stopped = true
    stop()
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('online', visibility)
    window.removeEventListener('offline', visibility)
  }
}
