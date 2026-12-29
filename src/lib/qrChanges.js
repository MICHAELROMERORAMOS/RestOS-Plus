// Private Broadcast carries only invalidations. Fetch through the same permission-checked RPC.
// Coalesce multiple line updates from one ticket and reconcile after connection gaps.
export function subscribeQrChanges(client, topic, refresh, fallbackMs = 15000) {
  let stopped = false, channel, timer, burst, generation = 0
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
    if (channel) void client.removeChannel(channel)
    channel = null
  }
  function start() {
    if (channel || stopped || document.visibilityState !== 'visible' || !navigator.onLine) return
    const seq = ++generation
    timer = setInterval(notify, fallbackMs)
    channel = client.channel(topic, { config: { private: true } })
      .on('broadcast', { event: 'changed' }, notify)
      .subscribe(status => {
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
