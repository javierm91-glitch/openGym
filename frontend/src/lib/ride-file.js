// A ride (or a run, a hike) from a file a bike computer or watch wrote: Garmin's .fit, or a .gpx
// from Garmin Connect, Strava, Wahoo, Komoot. Read here into samples and a summary, turned into an
// activity by lib/ride-track.js, merged by lib/activities.js mergeRideImports.
//
// FIT is the reverse of lib/fit-export.js: a header, then definition and data records, then a
// CRC. A definition says which fields a local message type carries and in which base types; data
// records follow it field by field. readFit is a general reader (any message, any field), so the
// Garmin Connect sync can hand it the same files later; rideFromFit picks the few messages a ride
// needs: record (20) per sample, session (18) for the head unit's own totals.
import { readActivity, SPORTS } from './activities.js'
import { hashId } from './weigh-ins.js'
import { rideFieldsOf } from './ride-track.js'
import { FIT_EPOCH_OFFSET } from './fit-export.js'

/* ------------------------------------------------------------------ FIT reader ---- */

// Base type number (low 5 bits) to [size, reader name, invalid value].
const BASE = {
  0: [1, 'getUint8', 0xFF], 1: [1, 'getInt8', 0x7F], 2: [1, 'getUint8', 0xFF],
  3: [2, 'getInt16', 0x7FFF], 4: [2, 'getUint16', 0xFFFF], 5: [4, 'getInt32', 0x7FFFFFFF],
  6: [4, 'getUint32', 0xFFFFFFFF], 8: [4, 'getFloat32', NaN], 9: [8, 'getFloat64', NaN],
  10: [1, 'getUint8', 0], 11: [2, 'getUint16', 0], 12: [4, 'getUint32', 0],
}

/** Whether bytes look like a FIT file (".FIT" at offset 8). */
export function isFit(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || [])
  return b.length >= 12 && b[8] === 0x2E && b[9] === 0x46 && b[10] === 0x49 && b[11] === 0x54
}

/**
 * Every message of a FIT file as { num, f: { fieldNumber: value } }, raw values (no scale, no
 * offset; invalid ones left out). `want`, a Set of message numbers, keeps only those. Fields that
 * are arrays or strings and developer fields are skipped. Throws on a file that is not FIT or is
 * cut short; a bad CRC is not checked (a head unit's file cut by a crash still has its rides).
 */
export function readFit(bytes, want = null) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (!isFit(b)) throw new Error('not a FIT file')
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const headerSize = b[0]
  const dataEnd = Math.min(b.length, headerSize + dv.getUint32(4, true))
  const defs = new Map()
  const out = []
  let p = headerSize, lastTs = 0
  while (p < dataEnd) {
    const h = b[p++]
    if (h & 0x80) {
      // compressed timestamp header: local type in bits 5-6, a 5-bit time offset
      const def = defs.get((h >> 5) & 0x3)
      if (!def) throw new Error('data before its definition')
      const off = h & 0x1F
      lastTs = (lastTs & ~0x1F) + off + (off >= (lastTs & 0x1F) ? 0 : 0x20)
      const msg = readData(dv, p, def)
      p += def.size
      if (!(253 in msg.f)) msg.f[253] = lastTs
      if (!want || want.has(def.num)) out.push(msg)
      continue
    }
    const local = h & 0x0F
    if (h & 0x40) {
      // definition: reserved, architecture, global number, field count, fields, dev fields
      if (p + 5 > dataEnd) throw new Error('cut short')
      const little = b[p + 1] === 0
      const num = dv.getUint16(p + 2, little)
      const n = b[p + 4]
      p += 5
      const fields = []
      let size = 0
      for (let i = 0; i < n; i++, p += 3) {
        fields.push({ num: b[p], size: b[p + 1], type: b[p + 2] & 0x1F })
        size += b[p + 1]
      }
      if (h & 0x20) {
        const dn = b[p++]
        for (let i = 0; i < dn; i++, p += 3) size += b[p + 1]
      }
      defs.set(local, { num, little, fields, size })
      continue
    }
    const def = defs.get(local)
    if (!def) throw new Error('data before its definition')
    if (p + def.size > b.length) throw new Error('cut short')
    const msg = readData(dv, p, def)
    p += def.size
    if (typeof msg.f[253] === 'number') lastTs = msg.f[253]
    if (!want || want.has(def.num)) out.push(msg)
  }
  return out
}

function readData(dv, p, def) {
  const f = {}
  for (const fd of def.fields) {
    const base = BASE[fd.type]
    if (base && base[0] === fd.size && p + fd.size <= dv.byteLength) {
      const v = dv[base[1]](p, def.little)
      if (!(v === base[2] || Number.isNaN(v))) f[fd.num] = v
    }
    p += fd.size
  }
  return { num: def.num, f }
}

/* ------------------------------------------------------------------ FIT ride ---- */

const fitMs = s => (s + FIT_EPOCH_OFFSET) * 1000
const SEMI = 180 / 2 ** 31
const alt = v => (v == null ? undefined : v / 5 - 500)

// FIT sport (and sub_sport) to ours. Walks, strength and gym machines are not activities here,
// as everywhere else in lib/activities.js; a trainer ride is a ride, marked indoor.
const FIT_SPORT = { 1: 'run', 2: 'ride', 5: 'swim', 12: 'ski', 13: 'ski', 15: 'row', 17: 'hike', 19: 'row', 37: 'row' }
const NOT_SPORT = new Set([4, 10, 11]) // fitness_equipment, training, walking
const INDOOR_SUB = new Set([5, 6, 58]) // spin, indoor_cycling, virtual_activity
function fitSport(sport, sub) {
  if ((sport === 2 || sport === 4) && INDOOR_SUB.has(sub)) return { sport: 'ride', indoor: true }
  if (NOT_SPORT.has(sport)) return null
  return { sport: FIT_SPORT[sport] || 'other', indoor: false }
}

/**
 * A FIT activity file as { samples, sport, indoor, summary } or { error }. `summary` is the head
 * unit's own session totals, in the units lib/ride-track.js uses.
 */
export function rideFromFit(bytes) {
  let msgs
  try { msgs = readFit(bytes, new Set([12, 18, 20])) } catch { return { error: 'unreadable' } }
  const samples = []
  for (const { num, f } of msgs) {
    if (num !== 20 || typeof f[253] !== 'number') continue
    const s = { t: fitMs(f[253]) }
    if (f[0] != null && f[1] != null) { s.lat = f[0] * SEMI; s.lon = f[1] * SEMI }
    const ele = alt(f[78] ?? f[2])
    if (ele != null) s.ele = ele
    if (f[3] != null) s.hr = f[3]
    if (f[4] != null) s.cad = f[4]
    if (f[5] != null) s.dist = f[5] / 100
    const spd = f[73] ?? f[6]
    if (spd != null) s.spd = spd / 1000
    if (f[7] != null) s.pw = f[7]
    samples.push(s)
  }
  samples.sort((a, b) => a.t - b.t)
  const ses = msgs.find(m => m.num === 18)?.f || {}
  const sp = msgs.find(m => m.num === 12)?.f || {}
  const kind = fitSport(ses[5] ?? sp[0], ses[6] ?? sp[1])
  if (!kind) return { error: 'not-sport' }
  if (samples.length < 2) return { error: 'no-samples' }
  const summary = {
    min: ses[7] != null ? ses[7] / 60000 : undefined,
    movMin: ses[8] != null ? ses[8] / 60000 : undefined,
    km: ses[9] != null ? ses[9] / 100000 : undefined,
    kcal: ses[11], avgHr: ses[16], maxHr: ses[17], avgCad: ses[18],
    avgW: ses[20], maxW: ses[21], np: ses[34],
    elevUpM: ses[22], elevDownM: ses[23],
    maxKmh: (ses[125] ?? ses[15]) != null ? (ses[125] ?? ses[15]) / 1000 * 3.6 : undefined,
    indoor: kind.indoor,
  }
  return { samples, sport: kind.sport, indoor: kind.indoor, summary }
}

/* ------------------------------------------------------------------ GPX ride ---- */

const tagText = (s, name) => {
  const m = new RegExp('<(?:\\w+:)?' + name + '\\b[^>]*>\\s*([^<]*?)\\s*</(?:\\w+:)?' + name + '>', 'i').exec(s)
  return m ? m[1] : null
}
const numTag = (s, names) => {
  for (const n of names) { const v = Number(tagText(s, n)); if (tagText(s, n) != null && Number.isFinite(v)) return v }
  return undefined
}
const unescape = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')

// A GPX <type> (Garmin "road_biking", Strava "cycling" or "1") or its name to a sport. Guess for
// a file that says neither: average speed over 14 km/h is a ride, else a run.
function gpxSport(type, name, kmh) {
  const s = `${type || ''} ${name || ''}`.toLowerCase()
  if (/walk/.test(s)) return null
  if (/cycl|bik|ride|velo|^\s*1\b/.test(s)) return 'ride'
  if (/run|jog|^\s*9\b/.test(s)) return 'run'
  if (/hik/.test(s)) return 'hike'
  if (/swim/.test(s)) return 'swim'
  if (/row|kayak|canoe|paddl/.test(s)) return 'row'
  if (/ski|snowboard/.test(s)) return 'ski'
  return kmh > 14 ? 'ride' : 'run'
}

/** A GPX file's first track as { samples, sport, indoor: false, summary: {}, title } or { error }. */
export function rideFromGpx(text) {
  const s = String(text || '')
  if (!/<gpx[\s>]/i.test(s)) return { error: 'unreadable' }
  const trk = /<trk[\s>][\s\S]*?(<\/trk>|$)/i.exec(s)?.[0] || ''
  const head = trk.split(/<trkseg/i)[0]
  const title = unescape(tagText(head, 'name') || '').trim()
  const type = tagText(head, 'type')
  const samples = []
  const re = /<trkpt\b([^>]*?)(\/>|>([\s\S]*?)<\/trkpt>)/gi
  let m
  while ((m = re.exec(trk))) {
    const attrs = m[1], body = m[3] || ''
    const lat = Number(/\blat\s*=\s*["']([^"']+)/.exec(attrs)?.[1])
    const lon = Number(/\blon\s*=\s*["']([^"']+)/.exec(attrs)?.[1])
    const t = Date.parse(tagText(body, 'time') || '')
    if (!Number.isFinite(t)) continue
    const x = { t }
    if (Number.isFinite(lat) && Number.isFinite(lon)) { x.lat = lat; x.lon = lon }
    const ele = numTag(body, ['ele']); if (ele != null) x.ele = ele
    const hr = numTag(body, ['hr', 'heartrate']); if (hr != null) x.hr = hr
    const cad = numTag(body, ['cad', 'cadence']); if (cad != null) x.cad = cad
    const pw = numTag(body, ['power', 'PowerInWatts', 'watts']); if (pw != null) x.pw = pw
    const spd = numTag(body, ['speed']); if (spd != null) x.spd = spd
    samples.push(x)
  }
  samples.sort((a, b) => a.t - b.t)
  if (samples.length < 2) return { error: 'no-samples' }
  const fields = rideFieldsOf(samples)
  const kmh = fields && fields.movMin > 0 ? fields.km / (fields.movMin / 60) : 0
  const sport = gpxSport(type, title, kmh)
  if (!sport) return { error: 'not-sport' }
  return { samples, sport, indoor: false, summary: {}, title }
}

/* ------------------------------------------------------------- as an activity ---- */

const isoLocal = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

/**
 * A ride file's bytes as an activity to import: { id, d, sport, min, km, at, title?,
 * src: 'import', fmt, …ride fields } or { error: 'unreadable' | 'not-sport' | 'no-samples' |
 * 'too-short' }. The id comes from the start and the sport, so the same file imported twice, or
 * on two devices, is one activity.
 */
export function activityFromRideFile(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || [])
  const fit = isFit(b)
  const parsed = fit ? rideFromFit(b) : rideFromGpx(new TextDecoder().decode(b))
  if (parsed.error) return parsed
  const f = rideFieldsOf(parsed.samples, parsed.summary)
  if (!f) return { error: 'no-samples' }
  const sport = SPORTS.includes(parsed.sport) ? parsed.sport : 'other'
  const a = readActivity({
    ...f, d: isoLocal(f.at), sport, min: Math.round(f.min), title: parsed.title || '', src: 'import', fmt: fit ? 'fit' : 'gpx',
  })
  if (!a || a.min < 5) return { error: 'too-short' }
  return { id: 'f' + hashId(`${f.at}|${sport}`), ...a }
}
