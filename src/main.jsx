import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import { ThemeProvider } from './context/ThemeContext.jsx'

function mountApp() {
  window.__APP_MOUNTED__ = true

  const rootEl = document.getElementById('root')
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </React.StrictMode>
  )

  // Clean up inline boot skeleton styles once React has committed its first styled frame
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      document.documentElement.classList.remove('js-boot')
      document.getElementById('boot-critical-css')?.remove()
    })
  })
}

// Keep the inline shimmer boot skeleton on screen until the main stylesheet is active (zero FOUC)
const appSheet = document.getElementById('app-stylesheet')
const isStylesheetActive = (link) =>
  !link ||
  (link.rel === 'stylesheet' && link.media !== 'print' && (Boolean(link.sheet) || Boolean(window.__CSS_READY__)))

if (isStylesheetActive(appSheet)) {
  mountApp()
} else {
  let mounted = false
  let pollTimer = null
  const activateAndMount = () => {
    if (mounted) return
    if (appSheet.rel !== 'stylesheet') {
      appSheet.rel = 'stylesheet'
    }
    if (appSheet.media === 'print') {
      appSheet.media = 'all'
    }
    if (!appSheet.sheet) {
      // Wait for the browser to parse the promoted stylesheet (typically 1-2 frames)
      appSheet.addEventListener('load', finish, { once: true })
      return
    }
    finish()
  }
  const finish = () => {
    if (mounted) return
    mounted = true
    clearInterval(pollTimer)
    if (appSheet.rel !== 'stylesheet') appSheet.rel = 'stylesheet'
    if (appSheet.media === 'print') appSheet.media = 'all'
    window.__CSS_READY__ = true
    // Yield one animation frame so the browser applies the stylesheet before React swaps #root
    requestAnimationFrame(mountApp)
  }

  if (window.__CSS_READY__ || appSheet.sheet) {
    activateAndMount()
  } else {
    appSheet.addEventListener('load', activateAndMount, { once: true })
    appSheet.addEventListener('error', finish, { once: true })
  }
  pollTimer = setInterval(() => {
    if (appSheet.sheet) {
      finish()
    } else if (window.__CSS_READY__ && appSheet.rel !== 'stylesheet') {
      appSheet.rel = 'stylesheet'
    }
  }, 20)
  setTimeout(finish, 3000)
}
