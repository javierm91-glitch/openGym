// The numbers, route and track a ride file leaves on its activity (lib/ride-track.js).
import { describe, it, expect } from 'vitest'
import {
  encodeRoute, decodeRoute, simplifyRoute, normalizedPower, climb, summarize, buildTrack, readTrack,
  readRideFields, rideFieldsOf, metresBetween, ROUTE_MAX, TRACK_MAX,
} from './ride-track.js'

const T0 = Date.UTC(2026, 5, 6, 7)
const line = (n, f) => Array.from({ length: n }, (_, i) => ({ t: T0 + i * 1000, ...f(i) }))

describe('encoded route', () => {
  it('is Google\'s polyline format', () => {
    // the example in Google's documentation
    const pts = [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]
    expect(encodeRoute(pts)).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@')
    expect(decodeRoute('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual(pts)
  })
  it('decodes anything broken as nothing', () => {
    expect(decodeRoute('_p~iF~ps|U_')).toEqual([])
    expect(decodeRoute(42)).toEqual([])
  })
})

describe('simplifyRoute', () => {
  it('keeps a straight line as its two ends, and caps a wiggly one', () => {
    expect(simplifyRoute(line(500, i => ({ lat: 47, lon: 8 + i * 1e-4 }))).length).toBe(2)
    const wiggle = simplifyRoute(line(5000, i => ({ lat: 47 + 0.01 * Math.sin(i / 7), lon: 8 + i * 1e-4 })))
    expect(wiggle.length).toBeLessThanOrEqual(ROUTE_MAX)
    expect(wiggle.length).toBeGreaterThan(50)
  })
})

describe('normalizedPower', () => {
  it('is the power itself when it is steady, and above the average when it is not', () => {
    expect(normalizedPower(line(600, () => ({ pw: 220 })))).toBe(220)
    // 1 min at 400 W, 1 min at 0 W: average 200, NP well above
    const np = normalizedPower(line(1200, i => ({ pw: Math.floor(i / 60) % 2 ? 0 : 400 })))
    expect(np).toBeGreaterThan(260)
  })
  it('is null under a minute of power', () => {
    expect(normalizedPower(line(30, () => ({ pw: 300 })))).toBeNull()
  })
})

describe('climb', () => {
  it('adds up real climbs, not altimeter noise', () => {
    const noisy = line(1000, i => ({ ele: 500 + (i % 2) * 2 }))
    expect(climb(noisy)).toEqual({ up: 0, down: 0 })
    const hill = line(201, i => ({ ele: 500 + (i <= 100 ? i : 200 - i) }))
    expect(climb(hill)).toEqual({ up: 99, down: 99 })
  })
})

describe('summarize', () => {
  it('counts moving time, skipping stops, and averages power with its zeros', () => {
    // 10 min riding at 10 m/s, 5 min stopped, 10 more riding
    const s = line(1500, i => ({ spd: i >= 600 && i < 900 ? 0 : 10, pw: i >= 600 && i < 900 ? 0 : 300, hr: i >= 600 && i < 900 ? 0 : 150 }))
    const r = summarize(s)
    expect(r.min).toBeCloseTo(24.98, 1)
    expect(r.movMin).toBeCloseTo(20, 0)
    expect(r.avgW).toBeCloseTo(240, 0)
    expect(r.avgHr).toBe(150)
    expect(r.maxKmh).toBe(36)
  })
  it('measures distance from positions when the file has none', () => {
    const s = line(101, i => ({ lat: 47, lon: 8 + i * 1e-4 }))
    expect(summarize(s).km).toBeCloseTo(metresBetween({ lat: 47, lon: 8 }, { lat: 47, lon: 8.01 }) / 1000, 3)
  })
})

describe('buildTrack and readTrack', () => {
  it('resamples to at most TRACK_MAX points, leaving out channels the file never had', () => {
    const tr = buildTrack(line(3600, i => ({ pw: 200 + (i % 2) * 100, ele: 400 })))
    expect(tr.t.length).toBe(TRACK_MAX)
    expect(tr.pw.every(v => v === 250)).toBe(true)
    expect(tr.hr).toBeUndefined()
    expect(readTrack(tr)).toEqual(tr)
  })
  it('keeps a gap as null', () => {
    const s = [...line(10, () => ({ hr: 120 })), ...line(10, () => ({})).map(x => ({ t: x.t + 10000 }))]
    const tr = buildTrack(s, 4)
    expect(tr.hr.slice(0, 2)).toEqual([120, 120])
    expect(tr.hr.slice(2)).toEqual([null, null])
  })
  it('refuses a broken track', () => {
    expect(readTrack({ t: [0, 1, 2], hr: [1, 2] })).toBeNull()
    expect(readTrack({ t: [0, 'x'], hr: [1, 2] })).toBeNull()
    expect(readTrack({ t: [0, 1], hr: [1, 'x'] })).toEqual({ t: [0, 1], hr: [1, null] })
    expect(readTrack(null)).toBeNull()
  })
})

describe('readRideFields', () => {
  it('keeps the fields in range and drops the rest', () => {
    expect(readRideFields({ avgW: 212.4, np: -3, avgHr: 999, maxKmh: 61.27, indoor: 'yes', fmt: 'tcx', route: '??', elevUpM: 830 }))
      .toEqual({ avgW: 212, maxKmh: 61.3, elevUpM: 830 })
  })
})

describe('rideFieldsOf', () => {
  it('prefers the head unit\'s own totals where it has them', () => {
    const s = line(600, i => ({ ele: 400 + i * 0.1, spd: 8, pw: 200 }))
    const f = rideFieldsOf(s, { elevUpM: 70, kcal: 300 })
    expect(f.elevUpM).toBe(70)
    expect(f.kcal).toBe(300)
    expect(f.avgW).toBe(200)
    expect(f.at).toBe(T0)
  })
})
