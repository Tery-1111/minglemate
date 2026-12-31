import { StrictMode, Component } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import App from './App.jsx'

// Shown instead of a blank white screen if the app crashes.
export function CrashScreen() {
  return (
    <div
      style={{
        maxWidth: 480,
        margin: '0 auto',
        padding: '48px 24px',
        textAlign: 'center',
        fontFamily: 'sans-serif',
      }}
    >
      <h2>Something went wrong</h2>
      <p>We've been notified and will look into it. Please try again.</p>
      <button
        onClick={() => window.location.reload()}
        style={{ padding: '12px 24px', fontSize: 16, cursor: 'pointer' }}
      >
        Reload
      </button>
    </div>
  )
}

class CrashBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? <CrashScreen /> : this.props.children
  }
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <CrashBoundary>
      <App />
    </CrashBoundary>
  </StrictMode>,
)

function startMonitoring() {
  import('./lib/sentry').then(({ initSentry }) => initSentry())
  import('./lib/analytics').then(({ initAnalytics }) => initAnalytics())
}

function scheduleMonitoring() {
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(startMonitoring)
  } else {
    window.setTimeout(startMonitoring, 1)
  }
}

if (document.readyState === 'complete') {
  scheduleMonitoring()
} else {
  window.addEventListener('load', scheduleMonitoring, { once: true })
}
