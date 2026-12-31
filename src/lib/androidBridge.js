// The Activity hands the top-level staff document a private port after navigation.
// No native JS interface, access tokens, customer details or arbitrary URLs.
export function supportsAndroidAlerts(ua = globalThis.navigator?.userAgent || '') {
  const match = ua.match(/(?:^|\s)RestOSPlusAndroid\/(\d+)\.(\d+)(?:\.\d+)*(?:\s|$)/)
  return Boolean(match && (+match[1] > 1 || (+match[1] === 1 && +match[2] >= 2)))
}

let port, listener
if (supportsAndroidAlerts() && window.top === window && location.origin === 'https://restosplus.com'
    && !location.pathname.startsWith('/menu/')) {
  window.addEventListener('message', event => {
    if (event.source || event.data !== 'restos:alerts:v1' || event.ports?.length !== 1) return
    port?.close()
    port = event.ports[0]
    port.onmessage = ({ data }) => {
      if (typeof data !== 'string' || data.length > 512) return
      let message
      try { message = JSON.parse(data) } catch { return }
      listener?.(message)
    }
    listener?.({ type:'connected' })
  })
}

export function postAndroid(message) {
  try { port?.postMessage(JSON.stringify(message)) } catch { /* Activity closing */ }
}

export function listenAndroid(handler) {
  listener = handler
  if (port) handler({ type:'connected' })
  return () => { if (listener === handler) listener = null }
}
