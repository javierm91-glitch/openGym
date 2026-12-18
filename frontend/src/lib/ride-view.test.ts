import { describe, it, expect } from 'vitest'
import { trackOf, hasRideDetail, seriesOf, routeKm, elevationGain, normalizedPower, rideSummary, elapsedLabel, routePath, metresBetween } from './ride-view.ts'

const ride = (over = {}) => ({
  d: '2026-12-01', sport: 'ride', min: 60, src: 'import',
  track: { t: [0, 600, 1200, 1800, 2400, 3000, 3600], pw: [150, 200, null, 250, 0, 300, 200], hr: [120, 140, 150, 155, 140, 165, 150], cad: [85, 90, 0, 92, 0, 95, 88], spd: [8, 9, 10, 8, 12, 7, 9], ele: [100, 102, 110, 130, 125, 150, 140] },
  ...over,
})

describe('trackOf', () => {
  it('reads a track and drops channels of the wrong length', () => {
    const tr = trackOf(ride({ track: { t: [0, 10, 20], hr: [100, 110, 120], pw: [1, 2] } }))
    expect(tr).toEqual({ t: [0, 10, 20], hr: [100, 110, 120] })
  })
  it('refuses a track with falling or missing times', () => {
    expect(trackOf(ride({ track: { t: [0, 20, 10] } }))).toBe(null)
    expect(trackOf(ride({ track: { t: [0] } }))).toBe(null)
    expect(trackOf(ride({ track: null }))).toBe(null)
    expect(trackOf(null)).toBe(null)
  })
  it('turns a broken sample into null', () => {
    expect(trackOf(ride({ track: { t: [0, 1], hr: ['x', 120] } }))?.hr).toEqual([null, 120])
  })
})

describe('hasRideDetail', () => {
  it('is true for a route or a channel with data, false for a plain activity', () => {
    expect(hasRideDetail(ride())).toBe(true)
    expect(hasRideDetail({ d: '2026-12-01', sport: 'ride', min: 30 })).toBe(false)
    expect(hasRideDetail({ d: '2026-12-01', sport: 'ride', min: 30 }, [[46, 7], [46.01, 7]])).toBe(true)
  })
})

describe('seriesOf', () => {
  it('leaves gaps out and gives speed in km/h', () => {
    const tr = trackOf(ride())
    expect(seriesOf(tr, 'pw').map(p => p.x)).toEqual([0, 600, 1800, 2400, 3000, 3600])
    expect(seriesOf(tr, 'spd')[0]).toEqual({ x: 0, y: 28.8 })
    expect(seriesOf(null, 'hr')).toEqual([])
  })
})

describe('route', () => {
  it('measures a degree of latitude as about 111 km', () => {
    expect(metresBetween(46, 7, 47, 7) / 1000).toBeCloseTo(111.2, 0)
    expect(routeKm([[46, 7], [47, 7]])).toBeCloseTo(111.19, 1)
    expect(routeKm([[46, 7]])).toBe(null)
  })
  it('fits the route into the box, north up', () => {
    const d = routePath([[0, 0], [1, 0]], 100, 100, 10)
    // Due north: same x, y goes from the bottom pad to the top pad.
    expect(d).toBe('M50 90 L50 10')
    expect(routePath([], 100, 100)).toBe('')
  })
})

describe('elevationGain', () => {
  it('sums real climbs and ignores jitter under the noise floor', () => {
    expect(elevationGain(trackOf(ride()))).toBe(30 + 25)
    expect(elevationGain({ t: [0, 1, 2, 3, 4], ele: [100, 101, 100, 102, 100] })).toBe(0)
  })
})

describe('normalizedPower', () => {
  it('equals steady power on a steady ride', () => {
    const t = Array.from({ length: 61 }, (_, i) => i * 10)
    expect(normalizedPower({ t, pw: t.map(() => 200) })).toBe(200)
  })
  it('reads above average power on an uneven ride', () => {
    const t = Array.from({ length: 61 }, (_, i) => i * 30)
    const pw = t.map((_, i) => (i % 2 ? 350 : 50))
    expect(normalizedPower({ t, pw })).toBeGreaterThan(200)
  })
  it('is null under five minutes or without power', () => {
    expect(normalizedPower({ t: [0, 60, 120], pw: [200, 200, 200] })).toBe(null)
    expect(normalizedPower({ t: [0, 600] })).toBe(null)
  })
})

describe('rideSummary', () => {
  it('prefers the stored numbers', () => {
    const s = rideSummary(ride({ km: 30, movMin: 50, avgW: 210, np: 230, maxHr: 170, elevUpM: 90, indoor: true }))
    expect(s.avgW).toBe(210)
    expect(s.np).toBe(230)
    expect(s.maxHr).toBe(170)
    expect(s.upM).toBe(90)
    expect(s.avgKmh).toBe(36)   // 30 km in 50 moving minutes
    expect(s.indoor).toBe(true)
  })
  it('works numbers out from the track when they are missing', () => {
    const s = rideSummary(ride())
    expect(s.avgW).toBe(Math.round((150 + 200 + 250 + 0 + 300 + 200) / 6))
    expect(s.maxW).toBe(300)
    expect(s.avgCad).toBe(Math.round((85 + 90 + 92 + 95 + 88) / 5))   // coasting zeros left out
    expect(s.maxKmh).toBe(43.2)
    expect(s.upM).toBe(55)
  })
  it('takes the distance from the route when the entry has none', () => {
    const s = rideSummary({ d: '2026-12-01', sport: 'ride', min: 60 }, [[46, 7], [46.1, 7]])
    expect(s.km).toBeCloseTo(11.12, 1)
    expect(s.avgKmh).toBeCloseTo(11.1, 1)
    expect(s.avgW).toBe(null)
  })
})

describe('elapsedLabel', () => {
  it('shows minutes under an hour and hours from there', () => {
    expect(elapsedLabel(45)).toBe('0:45')
    expect(elapsedLabel(3900)).toBe('1:05:00')
  })
})
