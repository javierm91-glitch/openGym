// What the ride detail sheet (components/RideDetail.jsx) shows of an imported ride: the numbers
// across the top, one chart per channel, and the route when no map tiles load. Pure read-outs over
// the activity entry that the FIT/GPX import stores (lib/ride-track.js owns the stored shape):
//
//   flat, all optional: movMin, avgW, maxW, np, avgHr, maxHr, avgCad, elevUpM, elevDownM, maxKmh,
//                       kcal, indoor, fmt
//   route: an encoded polyline (decoded by the caller with ride-track.js decodeRoute, so this file
//          takes [[lat, lon], …])
//   track: { t: [seconds from start], ele?, hr?, pw?, cad?, spd? (m/s) }, parallel arrays, null
//          where a sample is missing
//
// A stored number always wins; a missing one is worked out from the track when it can be (an older
// import, a GPX file with no summary), and stays null when it cannot.

export const CHART_CHANNELS = ['pw', 'hr', 'cad', 'spd', 'ele'] as const
export type ChartChannel = typeof CHART_CHANNELS[number]
export type LatLon = [number, number]
export type RideTrack = { t: number[] } & { [K in ChartChannel]?: (number | null)[] }

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null)

/** The entry's track if it has one we can draw (rising times, at least two samples), else null. */
export function trackOf(a: unknown): RideTrack | null {
  const tr = isMap(a) ? a.track : null
  if (!isMap(tr) || !Array.isArray(tr.t) || tr.t.length < 2) return null
  const t = tr.t.map(Number)
  for (let i = 0; i < t.length; i++) if (!Number.isFinite(t[i]!) || (i > 0 && t[i]! < t[i - 1]!)) return null
  const out: RideTrack = { t }
  for (const ch of CHART_CHANNELS) {
    const arr = tr[ch]
    if (Array.isArray(arr) && arr.length === t.length) out[ch] = arr.map(num)
  }
  return out
}

const present = (arr: (number | null)[] | undefined) => (arr || []).filter((v): v is number => v !== null)

/** Whether the ride has anything for the detail sheet beyond what a plain activity row shows. */
export function hasRideDetail(a: unknown, route: LatLon[] = []): boolean {
  const tr = trackOf(a)
  return route.length >= 2 || (!!tr && CHART_CHANNELS.some(ch => present(tr[ch]).length > 1))
}

/** One channel as chart points `{ x: seconds from start, y }`, gaps left out; speed in km/h. */
export function seriesOf(track: RideTrack | null, ch: ChartChannel): { x: number, y: number }[] {
  const arr = track?.[ch]
  if (!track || !arr) return []
  const out: { x: number, y: number }[] = []
  for (let i = 0; i < track.t.length; i++) {
    const y = arr[i]
    if (y != null) out.push({ x: track.t[i]!, y: ch === 'spd' ? Math.round(y * 36) / 10 : y })
  }
  return out
}

/** Metres between two points on the earth (haversine). */
export function metresBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371e3, rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Length of the route in km (a simplified route reads a little short), or null without one. */
export function routeKm(route: LatLon[]): number | null {
  if (!Array.isArray(route) || route.length < 2) return null
  let m = 0
  for (let i = 1; i < route.length; i++) m += metresBetween(route[i - 1]![0], route[i - 1]![1], route[i]![0], route[i]![1])
  return Math.round(m / 10) / 100
}

/**
 * Climbing in metres from the elevation channel: a rise counts once it passes `noise` metres over
 * the last low point, so a barometer's jitter on the flat adds nothing.
 */
export function elevationGain(track: RideTrack | null, noise = 3): number | null {
  const e = present(track?.ele)
  if (e.length < 2) return null
  let gain = 0, low = e[0]!, high = e[0]!
  for (const v of e) {
    if (v > high) high = v
    if (high - v > noise) { if (high - low > noise) gain += high - low; low = v; high = v }
    else if (v < low) { low = v; high = v }
  }
  if (high - low > noise) gain += high - low
  return Math.round(gain)
}

/**
 * Normalized power (Coggan): the 30-second rolling mean of power, to the fourth power, averaged,
 * fourth root. On a resampled track (120 points over two hours is one a minute) the window is at
 * least one point, so this reads lower than the head unit's on a spiky ride: the import's own `np`,
 * worked out on every second of the file, wins whenever it is there. Null under five minutes.
 */
export function normalizedPower(track: RideTrack | null): number | null {
  if (!track?.pw || !track.pw.some(v => v != null && v > 0)) return null
  const t = track.t, span = t[t.length - 1]! - t[0]!
  if (span < 300) return null
  const step = span / Math.max(1, t.length - 1)
  const win = Math.max(1, Math.round(30 / Math.max(step, 1)))
  const p = track.pw.map(v => v ?? 0)
  const fourth: number[] = []
  let sum = 0
  for (let i = 0; i < p.length; i++) {
    sum += p[i]!
    if (i >= win) sum -= p[i - win]!
    if (i >= win - 1) fourth.push((sum / win) ** 4)
  }
  const m = mean(fourth)
  return m === null ? null : Math.round(m ** 0.25)
}

export type RideSummary = {
  min: number | null, movMin: number | null, km: number | null, upM: number | null,
  avgKmh: number | null, maxKmh: number | null,
  avgW: number | null, maxW: number | null, np: number | null,
  avgHr: number | null, maxHr: number | null, avgCad: number | null, kcal: number | null,
  indoor: boolean,
}

/**
 * The numbers across the top of the sheet. The activity's own fields first, then what the track
 * and route give. Average speed is over moving time when the import stored one. Average cadence
 * from the track leaves out the zeros (coasting), the way bike computers show it; power keeps them.
 */
export function rideSummary(a: unknown, route: LatLon[] = []): RideSummary {
  const e = isMap(a) ? a : {}
  const tr = trackOf(e)
  const r = (v: number | null) => (v === null ? null : Math.round(v))
  const max = (arr: number[]) => (arr.length ? Math.max(...arr) : null)
  const pw = present(tr?.pw), hr = present(tr?.hr), cad = present(tr?.cad).filter(v => v > 0), spd = present(tr?.spd)
  const min = num(e.min)
  const movMin = num(e.movMin)
  const km = num(e.km) ?? routeKm(route)
  const hours = (movMin ?? min ?? 0) / 60
  const pos = (v: number | null) => (v !== null && v > 0 ? v : null)
  return {
    min, movMin, km,
    upM: r(num(e.elevUpM) ?? elevationGain(tr)),
    avgKmh: km && hours > 0 ? Math.round(km / hours * 10) / 10 : (spd.length ? Math.round(mean(spd)! * 36) / 10 : null),
    maxKmh: num(e.maxKmh) ?? (spd.length ? Math.round(max(spd)! * 36) / 10 : null),
    avgW: pos(r(num(e.avgW) ?? mean(pw))), maxW: pos(num(e.maxW) ?? max(pw)), np: pos(num(e.np) ?? normalizedPower(tr)),
    avgHr: r(num(e.avgHr) ?? mean(hr)), maxHr: num(e.maxHr) ?? max(hr),
    avgCad: r(num(e.avgCad) ?? mean(cad)),
    kcal: r(num(e.kcal)),
    indoor: e.indoor === true,
  }
}

/**
 * Seconds as the chart's x label: "0:45" under an hour, "1:05:00" from there. The time into the
 * ride, not the clock.
 */
export function elapsedLabel(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`
}

/**
 * The route fitted into a `w` × `h` box with `pad` around it, as an SVG path ("M x y L x y …"),
 * for the map card when no tiles load (openGym Offline, no network). Equirectangular, with the
 * longitude squeezed by the cosine of the middle latitude so a loop keeps its shape.
 */
export function routePath(route: LatLon[], w: number, h: number, pad = 8): string {
  if (!Array.isArray(route) || route.length < 2) return ''
  const lats = route.map(p => p[0]), lons = route.map(p => p[1])
  const minLa = Math.min(...lats), maxLa = Math.max(...lats), minLo = Math.min(...lons), maxLo = Math.max(...lons)
  const k = Math.cos((minLa + maxLa) / 2 * Math.PI / 180)
  const spanX = Math.max((maxLo - minLo) * k, 1e-9), spanY = Math.max(maxLa - minLa, 1e-9)
  const s = Math.min((w - 2 * pad) / spanX, (h - 2 * pad) / spanY)
  const ox = (w - spanX * s) / 2, oy = (h - spanY * s) / 2
  const r1 = (v: number) => Math.round(v * 10) / 10
  return route.map(([la, lo], i) => `${i ? 'L' : 'M'}${r1(ox + (lo - minLo) * k * s)} ${r1(h - oy - (la - minLa) * s)}`).join(' ')
}
