// Garmin Connect sync: rides, runs and hikes from the server's Garmin Personal API key
// (api/garmin.js), read with the same FIT reader as a file picked by hand (ride-file.js) and
// merged the same way (activities.js mergeRideImports), so a ride that is already here, from a
// file, Health Connect or a Strava archive, is never there twice.
//
// Garmin does not push: the app asks when it opens and every half hour while it stays open
// (App.jsx), and when "Sync now" is tapped. What was fetched is remembered on this device only
// (MEMO_KEY), so each .FIT file is downloaded once per device; another device that asks again
// gets the same ids from mergeRideImports and adds nothing.
import { activityFromRideFile } from './ride-file.js'
import { mergeRideImports, readActivity } from './activities.js'

export const MEMO_KEY = 'gym_garmin_v1'
export const EVERY_MS = 30 * 60e3
const FIRST_DAYS = 30
const OVERLAP_DAYS = 2        // a ride saved to Garmin late (a head unit synced the next day)
const SEEN_MAX = 500
const PER_RUN = 25            // the first sync of a busy month goes in a few runs, not one long one
const SAME_START_MS = 5 * 60e3

const day = ms => new Date(ms).toISOString().slice(0, 10)

/** The device's memo: { last: ms of the last good sync, seen: [Garmin ids already read] }. */
export function readMemo(storage) {
  try {
    const m = JSON.parse(storage?.getItem(MEMO_KEY) || 'null')
    return { last: Number(m?.last) > 0 ? Number(m.last) : 0, seen: Array.isArray(m?.seen) ? m.seen.filter(x => typeof x === 'string').slice(-SEEN_MAX) : [] }
  } catch { return { last: 0, seen: [] } }
}
export function writeMemo(storage, memo) {
  try { storage?.setItem(MEMO_KEY, JSON.stringify({ last: memo.last, seen: memo.seen.slice(-SEEN_MAX) })) } catch { /* private mode: asks again next time */ }
}

/** The first day to ask Garmin for: a month back the first time, else the last sync less two days. */
export function sinceOf(memo, now = Date.now()) {
  return day(memo.last > 0 ? memo.last - OVERLAP_DAYS * 86400e3 : now - FIRST_DAYS * 86400e3)
}

/** Whether the sync is due: never ran, or the last good one was `EVERY_MS` ago. */
export const isDue = (memo, now = Date.now()) => !(memo.last > 0) || now - memo.last >= EVERY_MS

/**
 * The Garmin activities still to download: not read on this device yet, and with no activity
 * here of the same sport, starting within five minutes, that already carries a file's data.
 * Oldest first, at most PER_RUN.
 */
export function toFetch(list, S, memo) {
  const seen = new Set(memo.seen)
  const have = Object.values(S?.activities || {}).map(readActivity).filter(a => a && a.fmt && a.at > 0)
  return (Array.isArray(list) ? list : [])
    .filter(g => g && typeof g.id === 'string' && !seen.has(g.id))
    .filter(g => !(g.at > 0 && have.some(a => a.sport === g.sport && Math.abs(a.at - g.at) < SAME_START_MS)))
    .sort((a, b) => (a.at || 0) - (b.at || 0))
    .slice(0, PER_RUN)
}

/**
 * One sync. `io`: { getJson(path), getBytes(path) → Uint8Array, getS(), update(fn), storage, now }.
 * Returns { added, enriched, failed, more } or throws the server's refusal (status 404 code
 * 'garmin-off' when the server has no key for this profile).
 */
export async function syncGarmin(io) {
  const now = io.now ? io.now() : Date.now()
  const memo = readMemo(io.storage)
  const { activities = [] } = await io.getJson('/api/garmin/activities?since=' + sinceOf(memo, now))
  const want = toFetch(activities, io.getS(), memo)
  const list = []
  let failed = 0
  for (const g of want) {
    let a
    try { a = activityFromRideFile(await io.getBytes('/api/garmin/fit?id=' + encodeURIComponent(g.id))) }
    catch { failed++; continue }   // left unseen: asked again next time
    memo.seen.push(g.id)
    if (a.error) continue          // a run with no samples, a 3-minute spin: nothing to keep, never asked again
    list.push(g.title && !a.title ? { ...a, title: g.title } : a)
  }
  let res = { added: 0, enriched: 0 }
  if (list.length) io.update(s => { res = mergeRideImports(s, list, now) })
  const more = toFetch(activities, io.getS(), memo).length > 0
  // A run that left files behind does not move `last`, so the next one asks for the same days.
  if (!failed && !more) memo.last = now
  writeMemo(io.storage, memo)
  return { ...res, failed, more }
}
