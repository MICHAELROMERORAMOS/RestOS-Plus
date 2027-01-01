import './lib/androidBridge.js'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { FeedbackHost } from './components/Feedback.jsx'

// Load one surface only. POS credentials and employee screens stay out of public QR visits.
const App = React.lazy(() => window.location.pathname.startsWith('/menu/')
  ? import('./pages/PublicQrMenu.jsx')
  : import('./App.jsx'))

class RootErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('RestOS+ root error:', error, info)
  }

  render() {
    if (this.state.error) {
      return (
        <main className="feedback-crash">
          <section>
            <img className="feedback-crash-logo" src="/branding/restosplus-logo.png" alt="RestOS+" />
            <h1>No pudimos abrir la aplicación</h1>
            <p>Vuelve a cargar la página. Si el problema continúa, contacta con el administrador.</p>
            <button type="button" className="feedback-btn primary" onClick={() => window.location.reload()}>Volver a cargar</button>
          </section>
        </main>
      )
    }

    return this.props.children
  }
}

window.__restosStarted = true
createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <React.Suspense fallback={<div id="boot-status"><div className="boot-card"><img className="boot-logo" src="/branding/restosplus-logo.png" alt="RestOS+" /><p>Cargando…</p></div></div>}>
        <App />
      </React.Suspense>
      <FeedbackHost />
    </RootErrorBoundary>
  </React.StrictMode>,
)
