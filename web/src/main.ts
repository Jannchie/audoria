// Prevent pinch-zoom and double-tap zoom on mobile devices.
// viewport user-scalable=no is ignored by iOS 10+, so we also block gestures.
import { VueQueryPlugin } from '@tanstack/vue-query'
import { createApp } from 'vue'
import { client } from './api/client.gen'
import App from './App.vue'
import { i18n } from './i18n'
import { queryClient } from './queryClient'
import router from './router'
import '@unocss/reset/tailwind.css'
// Shared classes go in before the utilities, tokens after: see the note in style.css.
import './styles/components.css'
import 'virtual:uno.css'
import './style.css'

// iOS Safari's 100dvh includes/excludes the bottom toolbar unpredictably
function disableMobileZoom() {
  // Block iOS Safari pinch-zoom gesture events.
  document.addEventListener('gesturestart', e => e.preventDefault())
  document.addEventListener('gesturechange', e => e.preventDefault())
  document.addEventListener('gestureend', e => e.preventDefault())

  // Block multi-touch drag (covers Android browsers that respect preventDefault).
  document.addEventListener('touchmove', (e) => {
    if (e.touches.length > 1) {
      e.preventDefault()
    }
  }, { passive: false })
}

disableMobileZoom()

// Suppress the noisy THREE.Clock deprecation warning emitted by
// `@shader-gradient/vue`'s bundled three build. Not our code; can't patch.
const originalWarn = console.warn.bind(console)
console.warn = (...args: unknown[]): void => {
  const first = args[0]
  if (typeof first === 'string' && first.includes('THREE.Clock')) {
    return
  }
  originalWarn(...args)
}

// Register the service worker and auto-reload when a new version takes over,
// so users see fresh content without needing Ctrl+F5.
// SW is only generated during production build, not in dev mode.
async function setupPWAAutoUpdate() {
  // The desktop app updates itself as a whole and serves the pages locally, so
  // a service worker there would only pin stale copies.
  if (import.meta.env.DEV || !('serviceWorker' in navigator) || 'audoriaDesktop' in globalThis) {
    return
  }

  try {
    // updateViaCache: 'none' ensures the browser always fetches sw.js from
    // the network, never from HTTP cache.  This is critical: if sw.js is
    // served stale (e.g. by a CDN), the old precache manifest keeps the
    // entire app frozen at the previous deploy.
    const registration = await navigator.serviceWorker.register('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    })

    const isUpdate = Boolean(registration.active)

    // When the new SW has claimed this client, reload.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (isUpdate) {
        globalThis.location.reload()
      }
    })

    function notify(worker: ServiceWorker | null) {
      if (!worker) {
        return
      }
      worker.postMessage({ type: 'SKIP_WAITING' })
    }

    // An update may already be in progress when this script runs.
    notify(registration.installing)
    notify(registration.waiting)

    // Listen for updates that start after the page loads.
    registration.addEventListener('updatefound', () => notify(registration.installing))

    // Periodically check for SW updates (every 5 minutes).  The browser also
    // checks on navigation / focus, but if the user keeps the tab open the
    // default 24 h check interval is too long.
    setInterval(() => {
      registration.update().catch(() => { /* ignore network errors */ })
    }, 5 * 60 * 1000)
  }
  catch (error) {
    console.warn('[PWA] SW registration failed:', error)
  }
}

setupPWAAutoUpdate()

// The desktop app draws its own title bar, brand included, above the page.
if ('audoriaDesktop' in globalThis) {
  document.documentElement.classList.add('desktop-app')
}

const apiBase = import.meta.env.VITE_API_BASE ?? '/api/v1'
client.setConfig({
  baseUrl: apiBase,
  fetch: (input, init) => globalThis.fetch(input, { ...init, credentials: 'include' }),
})

createApp(App).use(i18n).use(router).use(VueQueryPlugin, { queryClient }).mount('#app')
