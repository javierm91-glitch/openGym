// Rides read from .fit and .gpx files (lib/ride-file.js) as activities: their extra fields kept
// through a read, an edit and a 409 merge, and merged into the profile without doubles.
import { describe, it, expect } from 'vitest'
import { readActivity, withActivity, activitiesOf, mergeRideImports } from './activities.js'
import { stampChange, mergeStates } from './sync-merge.ts'
import { encodeRoute } from './ride-track.js'

const AT = Date.UTC(2026, 5, 6, 7)
const route = encodeRoute([[47, 8.5], [47.01, 8.52], [47.02, 8.5]])
const track = { t: [0, 60, 120], pw: [180, 220, null], hr: [130, 145, 150] }
const ride = (extra = {}) => ({
  id: 'fabc', d: '2026-06-06', sport: 'ride', min: 95, km: 52.3, at: AT, src: 'import', fmt: 'fit',
  movMin: 90, avgW: 205, maxW: 780, np: 228, avgHr: 142, maxHr: 176, avgCad: 88, elevUpM: 830, elevDownM: 815,
  maxKmh: 67.2, kcal: 1350, route, track, ...extra,
})

describe('readActivity with ride fields', () => {
  it('keeps them, and an edit through withActivity keeps them too', () => {
    const { id, ...a } = ride()
    const back = readActivity(a)
    expect(back).toMatchObject({ np: 228, elevUpM: 830, route, fmt: 'fit' })
    expect(back.track).toEqual(track)
    const map = withActivity({}, id, { ...back, title: 'Lake loop' }, 5)
    expect(map[id]).toMatchObject({ title: 'Lake loop', np: 228, route, _ts: 5 })
  })
  it('leaves a plain activity as it was', () => {
    expect(readActivity({ d: '2026-06-06', sport: 'run', min: 40, src: 'manual' })).toEqual({ d: '2026-06-06', sport: 'run', min: 40, src: 'manual' })
  })
})

describe('mergeRideImports', () => {
  it('adds a new ride once, however often the file comes in', () => {
    const S = { activities: {}, workouts: [] }
    expect(mergeRideImports(S, [ride()], 10)).toEqual({ added: 1, enriched: 0 })
    expect(mergeRideImports(S, [ride()], 11)).toEqual({ added: 0, enriched: 0 })
    expect(activitiesOf(S)).toHaveLength(1)
  })
  it('never brings back a ride that was removed', () => {
    const S = { activities: { fabc: { _ts: 9 } }, workouts: [] }
    expect(mergeRideImports(S, [ride()], 10).added).toBe(0)
  })
  it('adds the file\'s data to the same ride already read from Health Connect', () => {
    const S = { workouts: [], activities: { hc1: { d: '2026-06-06', sport: 'ride', min: 93, km: 52, at: AT + 60e3, title: 'Saturday', src: 'hc', _ts: 1 } } }
    expect(mergeRideImports(S, [ride({ title: 'Morning Ride' })], 10)).toEqual({ added: 0, enriched: 1 })
    expect(Object.keys(S.activities)).toEqual(['hc1'])
    expect(S.activities.hc1).toMatchObject({ title: 'Saturday', src: 'hc', np: 228, route, _ts: 10 })
    // and a second file of it changes nothing more
    expect(mergeRideImports(S, [ride({ id: 'fother' })], 11)).toEqual({ added: 0, enriched: 0 })
  })
  it('leaves out a ride over a workout logged here', () => {
    const S = { activities: {}, workouts: [{ id: 'w', d: '2026-06-06', start: AT + 10 * 60e3, end: AT + 40 * 60e3 }] }
    expect(mergeRideImports(S, [ride()], 10).added).toBe(0)
  })
})

describe('a ride in the 409 merge', () => {
  const clone = o => JSON.parse(JSON.stringify(o))
  const edit = (S, fn, wall) => { const n = clone(S); fn(n); n._ts = stampChange(S, n, wall); return n }
  for (const order of ['phone newer', 'laptop newer']) {
    it(`travels whole with its entry (${order})`, () => {
      const S = { _ts: 1000, unit: 'kg', workouts: [], routines: [], activities: {} }
      const phone = edit(S, s => { mergeRideImports(s, [ride()], 2000) }, order === 'phone newer' ? 5000 : 3000)
      const laptop = edit(S, s => { s.activities.m1 = { d: '2026-06-07', sport: 'run', min: 30, src: 'manual', _ts: 2500 } }, order === 'phone newer' ? 3000 : 5000)
      const m = mergeStates(laptop, phone)
      expect(m.activities.fabc).toMatchObject({ np: 228, avgHr: 142, route })
      expect(m.activities.fabc.track).toEqual(track)
      expect(m.activities.m1.sport).toBe('run')
    })
  }
})
