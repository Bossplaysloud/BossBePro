import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { flushPendingSaves } from '../lib/pendingSaves'

/** Right after opening, nothing is under way yet: a new version can take over at once. */
const START_WINDOW_MS = 15_000

/** Pages where reloading loses nothing (no editor, no recognition or import in progress). */
const isQuietPage = () => /^#\/?(all|unsorted|section\/[^/]+|settings)?$/.test(window.location.hash || '#/')

/**
 * Keeps the app up to date. A new version found right after opening, or when the app comes back to
 * the foreground on a quiet page, takes over by itself; otherwise a bar offers it, so nothing being
 * edited or recognized is lost. Pending saves are written first.
 */
export function UpdatePrompt() {
  const { t } = useTranslation()
  const opened = useRef(Date.now())
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return
      // Look for a new version whenever the app comes back to the foreground (an installed app is
      // usually resumed, not reloaded), and every half hour while it stays open.
      const check = () => void registration.update().catch(() => {})
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check())
      window.setInterval(check, 30 * 60_000)
    },
  })

  const update = async () => {
    await flushPendingSaves().catch(() => {})
    await updateServiceWorker(true)
  }

  // Found just after opening, or while on a quiet page: take it over at once.
  useEffect(() => {
    if (needRefresh && (Date.now() - opened.current < START_WINDOW_MS || isQuietPage())) void update()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needRefresh])

  // Back in the foreground on a quiet page: take it over too.
  useEffect(() => {
    if (!needRefresh) return
    const onVisible = () => document.visibilityState === 'visible' && isQuietPage() && void update()
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needRefresh])

  if (!needRefresh) return null
  return (
    <div className="update-bar" role="status">
      <span>{t('update.available')}</span>
      <button className="btn" onClick={() => void update()}>{t('update.reload')}</button>
    </div>
  )
}
