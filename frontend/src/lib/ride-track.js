// What a ride file (lib/ride-file.js) leaves on its activity (lib/activities.js): a few summary
// numbers, the route as a short encoded line, and a small resampled track for charts. Pure, no
// DOM, so the Garmin Connect sync can reuse it later on whatever samples it reads.
//
// Size is the constraint. Every activity lives in the one profile document that syncs (one PUT,
// at most 5 MB, api/server.js MAX_BODY), so a ride keeps about 3 KB, not its 10,000 samples:
//
//   movMin, avgW, maxW, np, avgHr, maxHr, avgCad, elevUpM, elevDownM, maxKmh, kcal: numbers
//   indoor: true for a trainer ride (no route)
//   fmt: 'fit' | 'gpx', the file it came from
//   route: Google's encoded polyline (precision 5), simplified to at most ROUTE_MAX points
//   track: { t: [s from start], ele, hr, pw, cad, spd: [m/s] }, parallel arrays resampled to at
//          most TRACK_MAX points, null where the file had nothing; a channel the file never
//          recorded is left out
//
// A sample, as the parsers hand them over: { t: ms, lat?, lon?, ele? (m), hr?, pw? (W), cad?,
// spd? (m/s), dist? (m from start) }, in time order.

export const ROUTE_MAX = 200
export const TRACK_MAX = 120
const CHANNELS = ['ele', 'hr', 'pw', 'cad', 'spd']
// Guess: below this a ride counts as stopped (about 3.6 km/h), and a gap longer than MAX_GAP_S
// between two samples is a pause, not riding. Garmin's own auto-pause sits close to both.
const MOVING_MS = 1
const MAX_GAP_S = 30
// Guess: climbs smaller than this are altimeter noise, not elevation gain (a hysteresis band).
const CLIMB_BAND_M = 3

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const round = (v, dp = 0) => { const f = 10 ** dp; return Math.round(v * f) / f }

/* ------------------------------------------------------------------ distance ---- */

const R = 6371008.8
const rad = d => d * Math.PI / 180
/** Metres between two points (haversine). */
export function metresBetween(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}
const hasPos = s => num(s?.lat) != null && num(s?.lon) != null && Math.abs(s.lat) <= 90 && Math.abs(s.lon) <= 180

/* ------------------------------------------------------------------- summary ---- */

// Speed at each sample: the file's own, else from distance, else from positions.
function speeds(samples) {
  const out = new Array(samples.length).fill(null)
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    if (num(s.spd) != null) { out[i] = s.spd; continue }
    const p = samples[i - 1]
    if (!p) continue
    const dt = (s.t - p.t) / 1000
    if (!(dt > 0)) continue
    if (num(s.dist) != null && num(p.dist) != null) out[i] = Math.max(0, s.dist - p.dist) / dt
    else if (hasPos(s) && hasPos(p)) out[i] = metresBetween(p, s) / dt
  }
  return out
}

/** Distance in km: the last cumulative distance, else the positions walked. */
export function distanceKm(samples) {
  let last = null
  for (const s of samples) if (num(s.dist) != null) last = s.dist
  if (last != null && last > 0) return last / 1000
  let m = 0, prev = null
  for (const s of samples) {
    if (!hasPos(s)) continue
    if (prev) m += metresBetween(prev, s)
    prev = s
  }
  return m / 1000
}

/** Elevation gain and loss in metres, with a band so altimeter noise does not add up. */
export function climb(samples) {
  let up = 0, down = 0, ref = null
  for (const s of samples) {
    const e = num(s.ele)
    if (e == null) continue
    if (ref == null) { ref = e; continue }
    if (e - ref >= CLIMB_BAND_M) { up += e - ref; ref = e } else if (ref - e >= CLIMB_BAND_M) { down += ref - e; ref = e }
  }
  return { up: Math.round(up), down: Math.round(down) }
}

/**
 * Normalized power (Coggan): power held over each second, a 30-second rolling mean, the mean of
 * its fourth powers, the fourth root. Null under a minute of power. Gaps over MAX_GAP_S count as
 * zero watts, which is what a head unit records while stopped.
 */
export function normalizedPower(samples) {
  const pts = samples.filter(s => num(s.pw) != null)
  if (pts.length < 2) return null
  const t0 = pts[0].t, secs = Math.floor((pts[pts.length - 1].t - t0) / 1000) + 1
  if (secs < 60 || secs > 7 * 86400) return null
  const series = new Float64Array(secs)
  for (let i = 0; i < pts.length; i++) {
    const from = Math.max(0, Math.round((pts[i].t - t0) / 1000))
    const next = i + 1 < pts.length ? Math.round((pts[i + 1].t - t0) / 1000) : from + 1
    const hold = next - from > MAX_GAP_S ? 1 : next - from
    for (let k = from; k < Math.min(secs, from + Math.max(1, hold)); k++) series[k] = pts[i].pw
  }
  let sum = 0, acc = 0, n = 0
  for (let k = 0; k < secs; k++) {
    sum += series[k]
    if (k >= 30) sum -= series[k - 30]
    if (k >= 29) { acc += (sum / 30) ** 4; n++ }
  }
  return n ? Math.round((acc / n) ** 0.25) : null
}

const avgOf = (vals, skipZero) => {
  let s = 0, n = 0
  for (const v of vals) if (v != null && !(skipZero && v === 0)) { s += v; n++ }
  return n ? s / n : null
}
const maxOf = vals => { let m = null; for (const v of vals) if (v != null && (m == null || v > m)) m = v; return m }

/**
 * The summary of a list of samples: { min, movMin, km, avgW?, maxW?, np?, avgHr?, maxHr?, avgCad?,
 * elevUpM, elevDownM, maxKmh? }. `min` is the elapsed time from first to last sample. Power is
 * averaged with its zeros (coasting counts, as Garmin and Strava do); heart rate and cadence
 * without (a zero there is a dropped strap or not pedalling).
 */
export function summarize(samples) {
  const s = (Array.isArray(samples) ? samples : []).filter(x => num(x?.t) != null)
  if (s.length < 2) return null
  const spd = speeds(s)
  let moving = 0
  for (let i = 1; i < s.length; i++) {
    const dt = (s[i].t - s[i - 1].t) / 1000
    if (dt > 0 && dt <= MAX_GAP_S && (spd[i] ?? 0) >= MOVING_MS) moving += dt
  }
  const pw = s.map(x => num(x.pw)), hr = s.map(x => num(x.hr)), cad = s.map(x => num(x.cad))
  const { up, down } = climb(s)
  const out = {
    min: (s[s.length - 1].t - s[0].t) / 60e3,
    movMin: moving / 60,
    km: distanceKm(s),
    elevUpM: up, elevDownM: down,
  }
  const avgW = avgOf(pw, false), avgHr = avgOf(hr, true), avgCad = avgOf(cad, true), top = maxOf(spd)
  if (avgW != null) { out.avgW = avgW; out.maxW = maxOf(pw); const np = normalizedPower(s); if (np) out.np = np }
  if (avgHr != null) { out.avgHr = avgHr; out.maxHr = maxOf(hr) }
  if (avgCad != null) out.avgCad = avgCad
  if (top != null && top > 0) out.maxKmh = top * 3.6
  return out
}

/* ------------------------------------------------------------------- route ---- */

// Douglas-Peucker on a flat projection around the route (fine at the scale of a ride), with a
// stack, since a long ride is tens of thousands of points.
function simplifyIdx(xy, tol) {
  const n = xy.length
  if (n < 3) return xy.map((_, i) => i)
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1
  const stack = [[0, n - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()
    const [ax, ay] = xy[a], [bx, by] = xy[b]
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy
    let far = -1, best = tol * tol
    for (let i = a + 1; i < b; i++) {
      const [px, py] = xy[i]
      let u = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0
      u = Math.max(0, Math.min(1, u))
      const ex = ax + u * dx - px, ey = ay + u * dy - py, d2 = ex * ex + ey * ey
      if (d2 > best) { best = d2; far = i }
    }
    if (far > 0) { keep[far] = 1; stack.push([a, far], [far, b]) }
  }
  const out = []
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i)
  return out
}

/** The positions of `samples` simplified to at most `max` points, as [[lat, lon], …]. */
export function simplifyRoute(samples, max = ROUTE_MAX) {
  const pts = (Array.isArray(samples) ? samples : []).filter(hasPos)
  if (pts.length < 2) return []
  const lat0 = rad(pts[0].lat), k = Math.cos(lat0)
  const xy = pts.map(p => [rad(p.lon) * k * R, rad(p.lat) * R])
  let tol = 5, idx = simplifyIdx(xy, tol), prev = null
  while (idx.length > max && tol < 1e6) { prev = idx; tol *= 1.6; idx = simplifyIdx(xy, tol) }
  // A route of many small bends (a criterium of laps) can drop from too many points to almost
  // none in one step; then the last result over the cap is thinned evenly instead.
  if (prev && idx.length < max / 4) idx = Array.from({ length: max }, (_, k) => prev[Math.round(k * (prev.length - 1) / (max - 1))])
  return idx.map(i => [round(pts[i].lat, 5), round(pts[i].lon, 5)])
}

// Google's encoded polyline: deltas of 1e-5 degrees, zigzag, 5-bit chunks offset by 63.
function encodeNum(v) {
  let x = v < 0 ? ~(v << 1) : v << 1, out = ''
  while (x >= 0x20) { out += String.fromCharCode((0x20 | (x & 0x1f)) + 63); x >>= 5 }
  return out + String.fromCharCode(x + 63)
}
/** [[lat, lon], …] as an encoded polyline string. */
export function encodeRoute(points) {
  let pLat = 0, pLon = 0, out = ''
  for (const [lat, lon] of points) {
    const a = Math.round(lat * 1e5), b = Math.round(lon * 1e5)
    out += encodeNum(a - pLat) + encodeNum(b - pLon)
    pLat = a; pLon = b
  }
  return out
}
/** An encoded polyline back to [[lat, lon], …]; [] for anything broken. */
export function decodeRoute(str) {
  const s = typeof str === 'string' ? str : ''
  const out = []
  let i = 0, lat = 0, lon = 0
  const next = () => {
    let shift = 0, res = 0, b
    do {
      if (i >= s.length) return null
      b = s.charCodeAt(i++) - 63
      if (b < 0 || b > 63) return null
      res |= (b & 0x1f) << shift; shift += 5
    } while (b >= 0x20 && shift < 35)
    return res & 1 ? ~(res >> 1) : res >> 1
  }
  while (i < s.length) {
    const a = next(), b = next()
    if (a == null || b == null) return []
    lat += a; lon += b
    if (Math.abs(lat) > 9e6 || Math.abs(lon) > 18e6) return []
    out.push([lat / 1e5, lon / 1e5])
  }
  return out
}

/* ------------------------------------------------------------------- track ---- */

const DP = { ele: 1, spd: 1, hr: 0, pw: 0, cad: 0 }

/**
 * The samples resampled into at most `max` equal slices of time, each the mean of what fell in
 * it (so a power spike is smoothed, not lost to aliasing). Null when there is nothing to chart.
 */
export function buildTrack(samples, max = TRACK_MAX) {
  const s = (Array.isArray(samples) ? samples : []).filter(x => num(x?.t) != null)
  if (s.length < 2) return null
  const t0 = s[0].t, span = s[s.length - 1].t - t0
  if (!(span > 0)) return null
  const spd = speeds(s)
  const present = CHANNELS.filter(c => s.some((x, i) => num(c === 'spd' ? spd[i] : x[c]) != null))
  if (!present.length) return null
  const n = Math.min(max, s.length)
  const sums = Object.fromEntries(present.map(c => [c, new Float64Array(n)]))
  const counts = Object.fromEntries(present.map(c => [c, new Uint32Array(n)]))
  for (let i = 0; i < s.length; i++) {
    const b = Math.min(n - 1, Math.floor((s[i].t - t0) / span * n))
    for (const c of present) {
      const v = num(c === 'spd' ? spd[i] : s[i][c])
      if (v != null) { sums[c][b] += v; counts[c][b]++ }
    }
  }
  const track = { t: Array.from({ length: n }, (_, b) => Math.round((b + 0.5) * span / n / 1000)) }
  for (const c of present) track[c] = Array.from(sums[c], (v, b) => (counts[c][b] ? round(v / counts[c][b], DP[c]) : null))
  return track
}

/** A stored track read back: the same shape, every array as long as `t`, or null. */
export function readTrack(track) {
  if (!track || typeof track !== 'object' || !Array.isArray(track.t)) return null
  const n = track.t.length
  if (n < 2 || n > 2 * TRACK_MAX) return null
  if (!track.t.every(v => num(v) != null && v >= 0)) return null
  const out = { t: track.t.slice() }
  for (const c of CHANNELS) {
    const a = track[c]
    if (Array.isArray(a) && a.length === n) out[c] = a.map(v => num(v))
  }
  return Object.keys(out).length > 1 ? out : null
}

/* ------------------------------------------------------------ on the entry ---- */

// The ride fields an activity entry may carry, each with its sane range and decimals.
const RIDE_NUM = {
  movMin: [0, 24 * 60, 1], avgW: [0, 3000, 0], maxW: [0, 5000, 0], np: [0, 3000, 0],
  avgHr: [20, 250, 0], maxHr: [20, 250, 0], avgCad: [0, 250, 0],
  elevUpM: [0, 20000, 0], elevDownM: [0, 20000, 0], maxKmh: [0, 200, 1], kcal: [0, 20000, 0],
}
export const RIDE_FIELDS = [...Object.keys(RIDE_NUM), 'indoor', 'fmt', 'route', 'track']

/** The ride fields of an entry, cleaned: only the ones present and in range. */
export function readRideFields(entry) {
  if (!entry || typeof entry !== 'object') return {}
  const out = {}
  for (const [k, [lo, hi, dp]] of Object.entries(RIDE_NUM)) {
    const v = num(entry[k])
    if (v != null && v >= lo && v <= hi) out[k] = round(v, dp)
  }
  if (entry.indoor === true) out.indoor = true
  if (entry.fmt === 'fit' || entry.fmt === 'gpx') out.fmt = entry.fmt
  if (typeof entry.route === 'string' && entry.route.length <= 4000 && decodeRoute(entry.route).length >= 2) out.route = entry.route
  const tr = readTrack(entry.track)
  if (tr) out.track = tr
  return out
}

/**
 * Samples (plus what the file's own summary says, which wins where a head unit measured it
 * better, like barometric climb) as the fields of an activity: { at, min, km, …ride fields }.
 */
export function rideFieldsOf(samples, fileSummary = {}) {
  const sum = summarize(samples)
  if (!sum) return null
  const f = fileSummary || {}
  const pick = (k, v) => (num(f[k]) != null && f[k] > 0 ? f[k] : v)
  const out = {
    at: samples.find(x => num(x?.t) != null).t,
    min: pick('min', sum.min),
    km: pick('km', sum.km),
    movMin: pick('movMin', sum.movMin),
    elevUpM: pick('elevUpM', sum.elevUpM),
    elevDownM: pick('elevDownM', sum.elevDownM),
  }
  for (const k of ['avgW', 'maxW', 'np', 'avgHr', 'maxHr', 'avgCad', 'maxKmh']) {
    const v = pick(k, sum[k])
    if (v != null) out[k] = v
  }
  if (num(f.kcal) != null && f.kcal > 0) out.kcal = f.kcal
  if (f.indoor) out.indoor = true
  const route = f.indoor ? [] : simplifyRoute(samples)
  if (route.length >= 2) out.route = encodeRoute(route)
  const track = buildTrack(samples)
  if (track) out.track = track
  return out
}
