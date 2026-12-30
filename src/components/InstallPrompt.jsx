'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'

const DISMISS_KEY = 'cp-install-dismissed-at'
const INSTALLED_KEY = 'cp-install-installed'
const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000

function isStandalone() {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  )
}

function isIOSDevice() {
  const ua = window.navigator.userAgent || ''
  return /iphone|ipad|ipod/i.test(ua) || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1)
}

function recentlyDismissed() {
  try {
    const at = Number(window.localStorage.getItem(DISMISS_KEY) || 0)
    return Boolean(at && Date.now() - at < COOLDOWN_MS)
  } catch {
    return false
  }
}

export default function InstallPrompt() {
  const pathname = usePathname()
  const [deferred, setDeferred] = useState(null)
  const [ios, setIos] = useState(false)
  const [ready, setReady] = useState(false)
  const [showHelp, setShowHelp] = useState(false)

  // Prompt at the front door (login/signup) only — never over the live
  // console or a projector display screen.
  const eligible = pathname === '/login' || pathname === '/signup'

  useEffect(() => {
    if (!eligible || isStandalone()) return undefined

    let timer
    const maybeShow = () => {
      try {
        if (window.localStorage.getItem(INSTALLED_KEY)) return
      } catch {}
      if (recentlyDismissed()) return
      timer = window.setTimeout(() => setReady(true), 1200)
    }

    const onBeforeInstall = (event) => {
      event.preventDefault()
      setDeferred(event)
      maybeShow()
    }
    const onInstalled = () => {
      try {
        window.localStorage.setItem(INSTALLED_KEY, String(Date.now()))
      } catch {}
      setDeferred(null)
      setReady(false)
    }

    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    window.addEventListener('appinstalled', onInstalled)
    if (isIOSDevice()) {
      setIos(true)
      maybeShow()
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall)
      window.removeEventListener('appinstalled', onInstalled)
      if (timer) window.clearTimeout(timer)
    }
  }, [eligible])

  if (!eligible || !ready || (!deferred && !ios)) return null

  function dismiss() {
    try {
      window.localStorage.setItem(DISMISS_KEY, String(Date.now()))
    } catch {}
    setReady(false)
  }

  async function install() {
    if (deferred) {
      try {
        deferred.prompt()
        const choice = await deferred.userChoice
        if (choice?.outcome === 'accepted') {
          try {
            window.localStorage.setItem(INSTALLED_KEY, String(Date.now()))
          } catch {}
        }
      } catch {}
      setDeferred(null)
      setReady(false)
    } else if (ios) {
      setShowHelp(true)
    }
  }

  return (
    <div className="install-prompt" role="dialog" aria-label="Install Church Projection">
      <img src="/icons/icon-192.png" alt="" width="44" height="44" />
      <div className="install-prompt-text">
        <strong>Install app</strong>
        <span>{showHelp ? 'Tap Share, then “Add to Home Screen”.' : 'Quick access from your home screen.'}</span>
      </div>
      <div className="install-prompt-actions">
        {showHelp ? (
          <button type="button" className="btn btn-gold btn-sm" onClick={dismiss}>Got it</button>
        ) : (
          <>
            <button type="button" className="btn btn-gold btn-sm" onClick={install}>Install</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={dismiss}>Later</button>
          </>
        )}
      </div>
    </div>
  )
}
