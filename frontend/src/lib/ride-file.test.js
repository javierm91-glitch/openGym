// Ride files (lib/ride-file.js): a FIT reader written from the protocol document, a GPX reader,
// and the activity they make. The FIT files here are built byte by byte by a small writer of the
// test's own (signed fields, compressed timestamps, big-endian definitions), independent of
// lib/fit-export.js, whose files are read back too.
import { describe, it, expect } from 'vitest'
import { readFit, isFit, rideFromFit, rideFromGpx, activityFromRideFile } from './ride-file.js'
import { encodeFit, workoutFit, FIT_EPOCH_OFFSET } from './fit-export.js'
import { decodeRoute } from './ride-track.js'

/* ------------------------------------------------------------ a FIT writer -- */

const TYPES = { enum: [0x00, 1], uint8: [0x02, 1], uint16: [0x84, 2], sint32: [0x85, 4], uint32: [0x86, 4] }
// records: { def: [local, global, [[num, type], …], bigEndian?] } | { data: [local, [values…]], ts?: offset }
function fitFile(records) {
  const out = []
  const defs = {}
  const put = (n, size, big, signed) => {
    const b = new Uint8Array(size), v = new DataView(b.buffer)
    if (size === 1) v.setUint8(0, n)
    else if (size === 2) v.setUint16(0, n, !big)
    else if (signed) v.setInt32(0, n, !big)
    else v.setUint32(0, n, !big)
    out.push(...b)
  }
  for (const r of records) {
    if (r.def) {
      const [local, global, fields, big] = r.def
      defs[local] = { fields, big }
      out.push(0x40 | local, 0, big ? 1 : 0)
      put(global, 2, big)
      out.push(fields.length)
      for (const [num, type] of fields) out.push(num, TYPES[type][1], TYPES[type][0])
    } else {
      const [local, values] = r.data
      const d = defs[local]
      out.push(r.ts != null ? 0x80 | (local << 5) | (r.ts & 0x1F) : local)
      d.fields.forEach(([, type], i) => {
        const size = TYPES[type][1]
        const inv = { 1: 0xFF, 2: 0xFFFF, 4: type === 'sint32' ? 0x7FFFFFFF : 0xFFFFFFFF }[size]
        put(values[i] ?? inv, size, d.big, type === 'sint32')
      })
    }
  }
  const head = new Uint8Array(14)
  const hv = new DataView(head.buffer)
  head[0] = 14; head[1] = 0x10; hv.setUint16(2, 2132, true); hv.setUint32(4, out.length, true)
  head.set([0x2E, 0x46, 0x49, 0x54], 8)
  return Uint8Array.from([...head, ...out, 0, 0])
}

const T0 = Date.UTC(2026, 5, 6, 7, 0, 0)
const fitS = ms => Math.round(ms / 1000) - FIT_EPOCH_OFFSET
const SEMI = 2 ** 31 / 180
const REC = [[253, 'uint32'], [0, 'sint32'], [1, 'sint32'], [2, 'uint16'], [3, 'uint8'], [4, 'uint8'], [5, 'uint32'], [6, 'uint16'], [7, 'uint16']]
const SES = [[2, 'uint32'], [5, 'enum'], [6, 'enum'], [7, 'uint32'], [8, 'uint32'], [9, 'uint32'], [11, 'uint16'], [20, 'uint16'], [22, 'uint16'], [23, 'uint16'], [34, 'uint16']]

// An hour east along 47°N at 30 km/h, one sample every 5 s, 200 W, 140 bpm, 90 rpm, a 100 m hill.
function hourRide({ sport = 2, sub = 7, session = true, lon0 = 8.5 } = {}) {
  const recs = [{ def: [0, 20, REC] }]
  const v = 30 / 3.6
  for (let s = 0; s <= 3600; s += 5) {
    const dist = v * s
    const lon = lon0 + dist / (111320 * Math.cos(47 * Math.PI / 180))
    const ele = 400 + 100 * Math.sin(Math.PI * s / 3600)
    recs.push({ data: [0, [fitS(T0 + s * 1000), Math.round(47 * SEMI), Math.round(lon * SEMI), Math.round((ele + 500) * 5), 140, 90, Math.round(dist * 100), Math.round(v * 1000), 200]] })
  }
  if (session) {
    recs.push({ def: [1, 18, SES] })
    recs.push({ data: [1, [fitS(T0), sport, sub, 3600 * 1000, 3550 * 1000, 30 * 100000, 900, 200, 104, 98, 201]] })
  }
  return fitFile(recs)
}

describe('readFit', () => {
  it('reads definitions and data, signed fields and the invalid values left out', () => {
    const f = fitFile([
      { def: [0, 20, [[253, 'uint32'], [0, 'sint32'], [3, 'uint8']]] },
      { data: [0, [1000, -12345, null]] },
    ])
    expect(isFit(f)).toBe(true)
    const [m] = readFit(f)
    expect(m.num).toBe(20)
    expect(m.f).toEqual({ 253: 1000, 0: -12345 })
  })

  it('reads a big-endian definition', () => {
    const f = fitFile([{ def: [2, 20, [[253, 'uint32'], [7, 'uint16']], true] }, { data: [2, [123456, 250]] }])
    expect(readFit(f)[0]).toEqual({ num: 20, f: { 253: 123456, 7: 250 } })
  })

  it('fills in compressed timestamps, rolling over the 5-bit offset', () => {
    const base = 1000 // 1000 & 31 = 8
    const f = fitFile([
      { def: [0, 20, [[253, 'uint32'], [7, 'uint16']]] },
      { data: [0, [base, 100]] },
      { def: [1, 20, [[7, 'uint16']]] },
      { data: [1, [110]], ts: 10 },   // 1002
      { data: [1, [120]], ts: 3 },    // rolled over: 1027
    ])
    expect(readFit(f).map(m => m.f[253])).toEqual([1000, 1002, 1027])
  })

  it('skips developer fields by their size', () => {
    const f = fitFile([{ def: [0, 20, [[253, 'uint32']]] }])
    // patch a dev-data definition by hand: header 0x60, one dev field of 2 bytes
    const bytes = Array.from(f.slice(0, 14))
    const body = [0x60, 0, 0, 20, 0, 1, 253, 4, 0x86, 1, 0, 2, 0, 0x00, 0xE8, 0x03, 0, 0, 0xAA, 0xBB]
    const file = new Uint8Array([...bytes, ...body, 0, 0])
    new DataView(file.buffer).setUint32(4, body.length, true)
    expect(readFit(file)).toEqual([{ num: 20, f: { 253: 1000 } }])
  })

  it('filters by message number, and throws on what is not FIT', () => {
    expect(readFit(hourRide(), new Set([18])).length).toBe(1)
    expect(() => readFit(new Uint8Array([1, 2, 3]))).toThrow()
  })

  it('reads back a file lib/fit-export.js wrote', () => {
    const f = encodeFit([{ global: 18, fields: [[5, 'enum', 2], [7, 'uint32', 60000]] }])
    expect(readFit(f)).toEqual([{ num: 18, f: { 5: 2, 7: 60000 } }])
    const w = { d: '2026-06-06', start: T0, end: T0 + 1800e3, entries: [] }
    expect(() => readFit(workoutFit(w))).not.toThrow()
  })
})

describe('rideFromFit', () => {
  it('turns records into samples in real units, and the session into totals', () => {
    const r = rideFromFit(hourRide())
    expect(r.sport).toBe('ride')
    expect(r.indoor).toBe(false)
    expect(r.samples.length).toBe(721)
    const s = r.samples[0]
    expect(s.t).toBe(T0)
    expect(s.lat).toBeCloseTo(47, 5)
    expect(s.ele).toBeCloseTo(400, 0)
    expect(s.spd).toBeCloseTo(8.333, 2)
    expect(s).toMatchObject({ hr: 140, cad: 90, pw: 200 })
    expect(r.summary).toMatchObject({ min: 60, km: 30, kcal: 900, avgW: 200, elevUpM: 104, np: 201 })
    expect(r.summary.movMin).toBeCloseTo(59.17, 1)
  })

  it('marks a trainer ride indoor, and leaves walks and gym machines out', () => {
    expect(rideFromFit(hourRide({ sub: 6 }))).toMatchObject({ sport: 'ride', indoor: true })
    expect(rideFromFit(hourRide({ sport: 11, sub: 0 })).error).toBe('not-sport')
    expect(rideFromFit(hourRide({ sport: 1, sub: 0 })).sport).toBe('run')
  })

  it('says what went wrong', () => {
    expect(rideFromFit(new Uint8Array(20)).error).toBe('unreadable')
    expect(rideFromFit(fitFile([{ def: [1, 18, SES] }, { data: [1, [fitS(T0), 2, 7]] }])).error).toBe('no-samples')
  })
})

const GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Garmin Connect" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <metadata><time>2026-06-06T07:00:00Z</time></metadata>
  <trk>
    <name>Morning Ride &amp; coffee</name>
    <type>road_biking</type>
    <trkseg>
${Array.from({ length: 121 }, (_, i) => `      <trkpt lat="47.0" lon="${(8.5 + i * 0.0011).toFixed(5)}">
        <ele>${400 + i}</ele>
        <time>${new Date(T0 + i * 10e3).toISOString()}</time>
        <extensions><power>250</power><gpxtpx:TrackPointExtension><gpxtpx:hr>150</gpxtpx:hr><gpxtpx:cad>85</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions>
      </trkpt>`).join('\n')}
    </trkseg>
  </trk>
</gpx>`

describe('rideFromGpx', () => {
  it('reads points, extensions, the name and the type', () => {
    const r = rideFromGpx(GPX)
    expect(r.sport).toBe('ride')
    expect(r.title).toBe('Morning Ride & coffee')
    expect(r.samples.length).toBe(121)
    expect(r.samples[3]).toMatchObject({ lat: 47, ele: 403, hr: 150, cad: 85, pw: 250 })
  })

  it('guesses the sport by speed when the file does not say, and leaves walks out', () => {
    const plain = GPX.replace(/<type>.*<\/type>/, '').replace(/<name>.*<\/name>/, '')
    expect(rideFromGpx(plain).sport).toBe('ride')    // ~30 km/h
    expect(rideFromGpx(GPX.replace('road_biking', 'walking')).error).toBe('not-sport')
    expect(rideFromGpx('<html></html>').error).toBe('unreadable')
  })
})

describe('activityFromRideFile', () => {
  it('makes an activity with power, heart rate, climb, route and track', () => {
    const a = activityFromRideFile(hourRide())
    expect(a).toMatchObject({ sport: 'ride', min: 60, km: 30, avgW: 200, maxW: 200, np: 201, avgHr: 140, maxHr: 140, avgCad: 90, elevUpM: 104, elevDownM: 98, kcal: 900, src: 'import', fmt: 'fit', at: T0 })
    expect(a.maxKmh).toBeCloseTo(30, 0)
    expect(a.id).toMatch(/^f/)
    const route = decodeRoute(a.route)
    expect(route.length).toBeGreaterThanOrEqual(2)
    expect(route.length).toBeLessThanOrEqual(200)
    expect(a.track.t.length).toBeLessThanOrEqual(120)
    expect(a.track.pw.every(v => v === 200)).toBe(true)
    // the stored size stays small
    expect(JSON.stringify(a).length).toBeLessThan(6000)
  })

  it('gives the same file the same id, and a trainer ride no route', () => {
    expect(activityFromRideFile(hourRide()).id).toBe(activityFromRideFile(hourRide()).id)
    const indoor = activityFromRideFile(hourRide({ sub: 6 }))
    expect(indoor.indoor).toBe(true)
    expect(indoor.route).toBeUndefined()
  })

  it('reads a GPX file from its bytes, computing what the file does not total', () => {
    const a = activityFromRideFile(new TextEncoder().encode(GPX))
    expect(a).toMatchObject({ sport: 'ride', min: 20, title: 'Morning Ride & coffee', fmt: 'gpx', avgW: 250, np: 250, avgHr: 150, elevUpM: 120 })
    expect(a.km).toBeCloseTo(120 * 0.0011 * 111.32 * Math.cos(47 * Math.PI / 180), 0)
  })

  it('refuses a ride under five minutes', () => {
    const short = GPX.replace(/<trkpt[\s\S]*<\/trkseg>/, m => m.split('</trkpt>').slice(0, 20).join('</trkpt>') + '</trkpt></trkseg>')
    expect(activityFromRideFile(new TextEncoder().encode(short)).error).toBe('too-short')
  })
})
