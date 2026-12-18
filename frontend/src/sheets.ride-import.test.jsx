// @vitest-environment happy-dom
// .fit and .gpx files picked under Import (Settings, Integrations) come in as activities at once,
// with a toast that says what happened (lib/ride-file.js, lib/activities.js mergeRideImports).
import { beforeEach, describe, expect, it } from 'vitest'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { importFromApp, isRideFile } from './sheets.jsx'

const T0 = Date.UTC(2026, 5, 6, 7)
const gpx = (n = 61, lon0 = 8.5) => `<?xml version="1.0"?><gpx version="1.1"><trk><name>Lake loop</name><type>cycling</type><trkseg>${
  Array.from({ length: n }, (_, i) => `<trkpt lat="47" lon="${(lon0 + i * 0.002).toFixed(4)}"><ele>${400 + i}</ele><time>${new Date(T0 + i * 20e3).toISOString()}</time><extensions><power>210</power></extensions></trkpt>`).join('')
}</trkseg></trk></gpx>`
const file = (text, name) => new File([text], name, { type: 'application/gpx+xml' })
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 5)) }

describe('importing ride files', () => {
  beforeEach(() => {
    useUI.setState({ sheets: [], toastMsg: '' })
    useStore.setState(s => ({ S: { ...s.S, workouts: [], activities: {} } }))
  })

  it('tells ride files by their name', () => {
    expect(isRideFile({ name: 'Morning_Ride.FIT' })).toBe(true)
    expect(isRideFile({ name: 'ride.gpx' })).toBe(true)
    expect(isRideFile({ name: 'export.csv' })).toBe(false)
  })

  it('brings a GPX ride in with its power and route, once', async () => {
    importFromApp(file(gpx(), 'Lake_loop.gpx'))
    await settle()
    const acts = Object.values(useStore.getState().S.activities)
    expect(acts).toHaveLength(1)
    expect(acts[0]).toMatchObject({ sport: 'ride', title: 'Lake loop', avgW: 210, fmt: 'gpx' })
    expect(typeof acts[0].route).toBe('string')
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(useUI.getState().toastMsg).toBe('1 activity imported')

    importFromApp([file(gpx(), 'a.gpx'), file(gpx(), 'b.gpx')])
    await settle()
    expect(Object.values(useStore.getState().S.activities)).toHaveLength(1)
    expect(useUI.getState().toastMsg).toBe('Nothing new to import')
  })

  it('says so when a file cannot be read', async () => {
    importFromApp(file('not a ride', 'broken.gpx'))
    await settle()
    expect(Object.values(useStore.getState().S.activities)).toHaveLength(0)
    expect(useUI.getState().toastMsg).toBe('Could not read that file')
  })
})
