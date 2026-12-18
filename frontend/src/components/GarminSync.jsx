// Garmin Connect sync in the app (lib/garmin-sync.js does the work): runs by itself while the
// app is open, when the server says this profile has its Garmin key (/api/config `garmin`), and
// shows a "Sync now" line on the Rides card.
import { useEffect, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api, apiBlob } from '../lib/api.js'
import { syncGarmin, readMemo, isDue, EVERY_MS } from '../lib/garmin-sync.js'
import { t, tn } from '../lib/i18n.js'
import { fmtAgo } from '../lib/format.ts'
import { Button } from './ui.jsx'

const EVENT = 'garmin-sync'
let running = null

const say = m => useUI.getState().toast(m)
const storage = () => { try { return window.localStorage } catch { return null } }

/** One sync, at most one at a time. `manual`: a tap, which also says when nothing was new. */
export function runGarminSync({ manual = false } = {}) {
  if (running) return running
  window.dispatchEvent(new CustomEvent(EVENT))
  running = (async () => {
    try {
      const res = await syncGarmin({
        getJson: path => api(path, { timeout: 60000 }),
        getBytes: async path => new Uint8Array(await (await apiBlob(path, { expectSize: 16 * 1024 * 1024 })).arrayBuffer()),
        getS: () => useStore.getState().S,
        update: fn => useStore.getState().update(fn),
        storage: storage(),
      })
      const parts = [
        res.added ? tn('{0} activity from Garmin', '{0} activities from Garmin', res.added) : '',
        res.enriched ? t('Existing activities updated from Garmin: {0}', res.enriched) : '',
      ].filter(Boolean)
      if (parts.length) say(parts.join(' · '))
      else if (manual) say(res.failed ? t('Garmin did not send every file. It will try again.') : t('Nothing new on Garmin'))
      return res
    } catch (e) {
      if (manual || e?.code === 'garmin-key') say(e?.message || t('Garmin could not be reached'))
      return null
    } finally {
      running = null
      window.dispatchEvent(new CustomEvent(EVENT))
    }
  })()
  return running
}

const garminOn = s => !!s.user && !!s.config?.garmin

/** In App: syncs on start, every half hour while open, and when the app comes back to the front. */
export function useGarminAutoSync() {
  const on = useStore(garminOn)
  useEffect(() => {
    if (!on) return
    const tick = () => { if (document.visibilityState !== 'hidden' && isDue(readMemo(storage()))) runGarminSync() }
    tick()
    const timer = setInterval(tick, EVERY_MS / 6)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick) }
  }, [on])
}

/** Whether to show Garmin's line (the Rides card shows itself for it, rides or not). */
export const useGarminOn = () => useStore(garminOn)

/** "Garmin: synced 5 min ago  [Sync now]". */
export function GarminSyncRow() {
  const [, redraw] = useState(0)
  useEffect(() => {
    const on = () => redraw(n => n + 1)
    window.addEventListener(EVENT, on)
    const timer = setInterval(on, 60e3)
    return () => { window.removeEventListener(EVENT, on); clearInterval(timer) }
  }, [])
  const { last } = readMemo(storage())
  const busy = !!running
  return <div className="row" data-garmin-sync style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '4px 0 8px' }}>
    <div className="grow ss dim">{busy ? t('Syncing with Garmin…') : last ? t('Garmin: synced {0}', fmtAgo(last)) : t('Garmin: not synced yet')}</div>
    <Button size="sm" variant="ghost" icon="repeat" disabled={busy} onClick={() => runGarminSync({ manual: true })}>{t('Sync now')}</Button>
  </div>
}
