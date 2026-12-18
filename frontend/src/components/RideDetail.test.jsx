// @vitest-environment happy-dom
// The ride detail sheet (road bike, FIT/GPX import): the numbers, the route and one chart per
// channel the ride has, in the profile's units; and which rows open it at all.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ S: null }))
vi.mock('../store/useStore.js', () => ({ useStore: selector => selector({ S: mocks.S, update: () => {} }) }))
vi.mock('../store/useUI.js', () => ({ useUI: { getState: () => ({ openSheet: () => {} }) } }))

import { RideDetail, opensRideDetail, detailedRides } from './RideDetail.jsx'
import RidesCard from './RidesCard.jsx'
import { setOfflineBuild } from '../lib/build-caps.js'
import { encodeRoute } from '../lib/ride-track.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let root, host
beforeAll(() => setOfflineBuild(true))   // the plain route card: no Leaflet, no tiles
afterEach(() => { act(() => root.unmount()); host.remove() })
function render(el) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(el))
}

const route = encodeRoute([[46.2, 6.1], [46.25, 6.15], [46.3, 6.1]])   // stored as the import stores it
const track = { t: [0, 900, 1800, 2700, 3600], pw: [180, 220, 250, 0, 200], hr: [120, 140, 155, 130, 150], cad: [88, 90, 92, 0, 85], spd: [8, 9, 7, 12, 9], ele: [400, 420, 480, 430, 410] }
const ride = { d: '2026-12-10', sport: 'ride', min: 60, km: 30.5, title: 'Lake loop', src: 'import', route, track, avgW: 205, np: 228, elevUpM: 85, _ts: 1 }
const tile = label => [...host.querySelectorAll('.tile')].find(x => x.querySelector('.l').textContent === label)?.querySelector('.v').textContent

describe('the ride detail sheet', () => {
  it('shows the numbers, the route and a chart per channel', () => {
    mocks.S = { unit: 'kg', activities: { r1: ride } }
    render(<RideDetail id="r1" close={() => {}} />)
    expect(host.querySelector('h3').textContent).toBe('Lake loop')
    expect(tile('Distance')).toBe('30.5 km')
    expect(tile('Avg power')).toBe('205 W')
    expect(tile('Normalized power')).toBe('228 W')
    expect(tile('Climbing')).toBe('85 m')
    expect(tile('Avg speed')).toBe('30.5 km/h')
    expect(host.querySelector('[data-ride-map="plain"] path').getAttribute('d')).toMatch(/^M[\d.]+ [\d.]+ L/)
    expect([...host.querySelectorAll('[data-ride-chart]')].map(c => c.dataset.rideChart)).toEqual(['Power', 'Heart rate', 'Cadence', 'Speed', 'Elevation'])
  })
  it('uses miles and feet next to lb, and leaves out speed and climbing indoors', () => {
    mocks.S = { unit: 'lb', activities: { r1: ride } }
    render(<RideDetail id="r1" close={() => {}} />)
    expect(tile('Distance')).toBe('19 mi')
    expect(tile('Climbing')).toBe('279 ft')
    act(() => root.unmount()); host.remove()
    mocks.S = { unit: 'kg', activities: { r1: { ...ride, indoor: true, route: undefined } } }
    render(<RideDetail id="r1" close={() => {}} />)
    expect(tile('Avg speed')).toBe(undefined)
    expect(tile('Climbing')).toBe(undefined)
    expect(host.querySelector('[data-ride-map]')).toBe(null)
    expect(host.querySelector('[data-ride-chart="Elevation"]')).toBe(null)
  })
  it('says so when the ride was removed', () => {
    mocks.S = { unit: 'kg', activities: { r1: { _ts: 2 } } }
    render(<RideDetail id="r1" close={() => {}} />)
    expect(host.textContent).toContain('This ride was removed.')
  })
})

describe('which rows open it', () => {
  it('is rides with a route or a track, not a plain logged ride or a run', () => {
    expect(opensRideDetail(ride)).toBe(true)
    expect(opensRideDetail({ ...ride, track: undefined })).toBe(true)
    expect(opensRideDetail({ d: '2026-12-10', sport: 'ride', min: 60 })).toBe(false)
    expect(opensRideDetail({ ...ride, sport: 'run' })).toBe(false)
  })
  it('lists them on the Stats card, newest first, and hides the card without one', () => {
    mocks.S = { unit: 'kg', activities: { r1: ride, r2: { ...ride, d: '2026-12-12', title: 'Hill repeats' }, m: { d: '2026-12-13', sport: 'ride', min: 30, src: 'manual' } } }
    expect(detailedRides(mocks.S).map(a => a.id)).toEqual(['r2', 'r1'])
    render(<RidesCard S={mocks.S} />)
    expect([...host.querySelectorAll('[data-ride] .tt')].map(x => x.textContent)).toEqual(['Hill repeats', 'Lake loop'])
    act(() => root.unmount()); host.remove()
    render(<RidesCard S={{ unit: 'kg', activities: {} }} />)
    expect(host.querySelector('[data-rides-card]')).toBe(null)
  })
})
