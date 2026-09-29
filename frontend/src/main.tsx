import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import App from './App'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { UpdateBanner } from '@/components/UpdateBanner'
import { Toaster } from '@/components/ui/toaster'
import { queryClient } from '@/lib/queryClient'
import { reportClientError } from '@/lib/reportError'
import './index.css'

// Catch errors that happen OUTSIDE React's render tree (event handlers, async,
// unhandled promise rejections) — the ErrorBoundary only sees render errors.
window.addEventListener('error', (e) => {
  reportClientError(e.message || 'Uncaught error', e.error?.stack)
})
window.addEventListener('unhandledrejection', (e) => {
  const reason: any = e.reason
  reportClientError(
    reason?.message || 'Unhandled promise rejection',
    reason?.stack || (typeof reason === 'string' ? reason : undefined)
  )
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <UpdateBanner />
          <App />
          <Toaster />
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
)

// Register the service worker (production builds only) so the app is installable
// and has a basic offline shell. Network-first SW — see public/sw.js.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
