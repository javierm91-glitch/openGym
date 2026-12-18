// A ride in full (road bike work): the numbers, the route on a map, and power, heart rate,
// cadence, speed and elevation over the ride. Opened from a ride row in History or the Rides card
// in Stats when the ride came from a FIT/GPX file (lib/ride-track.js stores the route and track,
// lib/ride-view.js reads them out). A ride without either still opens the plain activity sheet.
//
// The map is OpenStreetMap tiles through Leaflet, the way the gym map does it (GymMap.jsx), loaded
// only when the sheet opens. openGym Offline, or a failed import of Leaflet, draws the route as a
// plain line on a card instead, so the shape is always there.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { fmtDate, fmtNum } from '../lib/format.ts'
import { activitiesOf, activityName } from '../lib/activities.js'
import { decodeRoute } from '../lib/ride-track.js'
import { TILES } from '../lib/gym-places.js'
import { offlineBuild } from '../lib/build-caps.js'
import { trackOf, seriesOf, rideSummary, routePath, elapsedLabel, hasRideDetail, CHART_CHANNELS } from '../lib/ride-view.ts'
import { activitySheet, distText } from './ActivitySheet.jsx'
import { Button } from './ui.jsx'

const MI = 1.609344

// One chart per channel, in the order a rider reads them. The colours are the app's own tokens.
const CHANNEL = {
  pw: { label: 'Power', unit: 'W', color: 'var(--orange, #ff9f0a)' },
  hr: { label: 'Heart rate', unit: 'bpm', color: 'var(--red, #ff453a)' },
  cad: { label: 'Cadence', unit: 'rpm', color: 'var(--purple, #bf5af2)' },
  spd: { label: 'Speed', unit: 'km/h', color: 'var(--blue, #0a84ff)' },
  ele: { label: 'Elevation', unit: 'm', color: 'var(--green, #30d158)' },
}

/** The route of a stored activity, decoded, or [] without one (or a broken one). */
export function routeOfActivity(a) {
  if (typeof a?.route !== 'string' || !a.route) return []
  try { return decodeRoute(a.route) || [] } catch { return [] }
}

/** Whether a row should open this sheet rather than the plain activity editor. */
export const opensRideDetail = a => a?.sport === 'ride' && hasRideDetail(a, routeOfActivity(a))

/* ---------------------------------------------------------------- the map ---- */

function RouteMap({ route }) {
  const host = useRef(null)
  const [plain, setPlain] = useState(() => offlineBuild())
  useEffect(() => {
    if (plain || route.length < 2) return
    let gone = false, map = null
    Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')]).then(([mod]) => {
      const L = mod.default || mod
      if (gone || !host.current) return
      map = L.map(host.current, { zoomControl: false, attributionControl: true, scrollWheelZoom: false })
      map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>')
      L.tileLayer(TILES.url, { maxZoom: TILES.maxZoom, attribution: TILES.attribution, className: 'gym-tiles' }).addTo(map)
      const line = L.polyline(route, { className: 'ride-route', weight: 4, interactive: false }).addTo(map)
      L.circleMarker(route[0], { radius: 5, className: 'ride-start', interactive: false }).addTo(map)
      L.circleMarker(route[route.length - 1], { radius: 5, className: 'ride-end', interactive: false }).addTo(map)
      map.fitBounds(line.getBounds(), { padding: [16, 16] })
    }).catch(() => { if (!gone) setPlain(true) })
    return () => { gone = true; map?.remove() }
  }, [route, plain])
  if (route.length < 2) return null
  if (plain) {
    const d = routePath(route, 340, 200, 14)
    return <div className="card ride-map ride-map-plain" data-ride-map="plain">
      <svg viewBox="0 0 340 200" role="img" aria-label={t('Route')}>
        <path d={d} fill="none" stroke="var(--acc)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
    </div>
  }
  return <div className="card ride-map" data-ride-map="tiles"><div ref={host} className="gym-map" role="img" aria-label={t('Route')} /></div>
}

/* ------------------------------------------------------------- the charts ---- */

const CW = 340, CH = 120, PAD = { l: 36, r: 8, t: 8, b: 18 }

/** One channel over the ride: a line with its range on the left and the time along the bottom. */
export function StreamChart({ points, color, unit, label }) {
  const [hover, setHover] = useState(null)
  if (points.length < 2) return null
  const xs = points.map(p => p.x), ys = points.map(p => p.y)
  const x0 = xs[0], x1 = xs[xs.length - 1] || x0 + 1
  let y0 = Math.min(...ys), y1 = Math.max(...ys)
  if (y1 - y0 < 1) { y0 -= 1; y1 += 1 }
  const X = x => PAD.l + (x - x0) / (x1 - x0) * (CW - PAD.l - PAD.r)
  const Y = y => PAD.t + (1 - (y - y0) / (y1 - y0)) * (CH - PAD.t - PAD.b)
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)} ${Y(p.y).toFixed(1)}`).join(' ')
  const area = `${line} L${X(x1).toFixed(1)} ${CH - PAD.b} L${X(x0).toFixed(1)} ${CH - PAD.b} Z`
  const pick = e => {
    const box = e.currentTarget.getBoundingClientRect()
    const cx = ((e.touches?.[0]?.clientX ?? e.clientX) - box.left) / box.width * CW
    let best = points[0]
    for (const p of points) if (Math.abs(X(p.x) - cx) < Math.abs(X(best.x) - cx)) best = p
    setHover(best)
  }
  const avg = ys.reduce((s, v) => s + v, 0) / ys.length
  return <div className="ride-chart" data-ride-chart={label}>
    <div className="row between small"><span className="muted">{t(label)}</span>
      <span>{hover ? `${fmtNum(hover.y)} ${t(unit)} · ${elapsedLabel(hover.x)}` : t('Avg {0}', `${fmtNum(Math.round(avg))} ${t(unit)}`)}</span></div>
    <svg viewBox={`0 0 ${CW} ${CH}`} role="img" aria-label={`${t(label)}: ${fmtNum(Math.round(Math.min(...ys)))} – ${fmtNum(Math.round(Math.max(...ys)))} ${t(unit)}`}
      onMouseMove={pick} onTouchStart={pick} onTouchMove={pick} onMouseLeave={() => setHover(null)} onTouchEnd={() => setHover(null)}>
      <path d={area} fill={color} opacity="0.14" />
      <path d={line} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
      <text x={PAD.l - 4} y={PAD.t + 8} textAnchor="end" className="ride-tick">{fmtNum(Math.round(y1))}</text>
      <text x={PAD.l - 4} y={CH - PAD.b} textAnchor="end" className="ride-tick">{fmtNum(Math.round(y0))}</text>
      <text x={PAD.l} y={CH - 4} className="ride-tick">0:00</text>
      <text x={CW - PAD.r} y={CH - 4} textAnchor="end" className="ride-tick">{elapsedLabel(x1)}</text>
      {hover && <line x1={X(hover.x)} x2={X(hover.x)} y1={PAD.t} y2={CH - PAD.b} stroke="var(--label-2)" strokeWidth="1" />}
      {hover && <circle cx={X(hover.x)} cy={Y(hover.y)} r="3.5" fill={color} />}
    </svg>
  </div>
}

/* ------------------------------------------------------------ the sheet ---- */

const hm = min => (min >= 60 ? t('{0} h {1} min', Math.floor(min / 60), Math.round(min % 60)) : t('{0} min', Math.round(min)))

function Tile({ l, v }) {
  return <div className="tile"><div className="l">{l}</div><div className="v v-sm">{v}</div></div>
}

export function RideDetail({ id, close }) {
  const S = useStore(s => s.S)
  const a = activitiesOf(S).find(x => x.id === id)
  const route = useMemo(() => routeOfActivity(a), [a?.route]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!a) return <div className="empty small">{t('This ride was removed.')}</div>
  const s = rideSummary(a, route)
  const track = trackOf(a)
  const lb = S.unit === 'lb'
  const speed = v => (lb ? t('{0} mph', fmtNum(Math.round(v / MI * 10) / 10)) : t('{0} km/h', fmtNum(v)))
  const metres = v => (lb ? t('{0} ft', fmtNum(Math.round(v * 3.28084))) : t('{0} m', fmtNum(v)))
  const tiles = [
    s.km ? [t('Distance'), distText(S, s.km)] : null,
    s.min ? [s.movMin ? t('Moving time') : t('Time'), hm(s.movMin || s.min)] : null,
    s.avgKmh && !s.indoor ? [t('Avg speed'), speed(s.avgKmh)] : null,
    s.upM != null && !s.indoor ? [t('Climbing'), metres(s.upM)] : null,
    s.avgW ? [t('Avg power'), t('{0} W', fmtNum(s.avgW))] : null,
    s.np ? [t('Normalized power'), t('{0} W', fmtNum(s.np))] : null,
    s.maxW ? [t('Max power'), t('{0} W', fmtNum(s.maxW))] : null,
    s.avgHr ? [t('Avg heart rate'), t('{0} bpm', fmtNum(s.avgHr))] : null,
    s.maxHr ? [t('Max heart rate'), t('{0} bpm', fmtNum(s.maxHr))] : null,
    s.avgCad ? [t('Avg cadence'), t('{0} rpm', fmtNum(s.avgCad))] : null,
    s.kcal ? [t('Energy'), t('{0} kcal', fmtNum(s.kcal))] : null,
  ].filter(Boolean)
  // Speed and elevation in the profile's unit, like the tiles.
  const pointsOf = ch => {
    const pts = seriesOf(track, ch)
    if (!lb) return pts
    if (ch === 'spd') return pts.map(p => ({ x: p.x, y: Math.round(p.y / MI * 10) / 10 }))
    if (ch === 'ele') return pts.map(p => ({ x: p.x, y: Math.round(p.y * 3.28084) }))
    return pts
  }
  const charts = CHART_CHANNELS
    .filter(ch => !(s.indoor && ch === 'ele'))
    .map(ch => ({ ch, pts: pointsOf(ch) }))
    .filter(c => c.pts.length > 1)
  return <div className="ride-detail" data-ride-detail={a.id}>
    <h3>{activityName(a, t)}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{[fmtDate(a.d, true), s.indoor ? t('Indoor') : null].filter(Boolean).join(' · ')}</div>
    <RouteMap route={route} />
    {tiles.length > 0 && <div className="tiles ride-tiles">{tiles.map(([l, v]) => <Tile key={l} l={l} v={v} />)}</div>}
    {charts.length > 0 && <div className="card ride-charts">
      {charts.map(({ ch, pts }) => {
        const c = CHANNEL[ch]
        const unit = lb && ch === 'spd' ? 'mph' : lb && ch === 'ele' ? 'ft' : c.unit
        return <StreamChart key={ch} points={pts} color={c.color} unit={unit} label={c.label} />
      })}
    </div>}
    {a.note && <div className="small" style={{ margin: '12px 0' }}>{a.note}</div>}
    <div style={{ height: 8 }} />
    <Button variant="ghost" icon="pencil" onClick={() => { close(); activitySheet({ id: a.id }) }}>{t('Edit activity')}</Button>
  </div>
}

/** Open the ride with `id` in full. */
export const rideSheet = id => useUI.getState().openSheet(close => <RideDetail id={id} close={close} />)

/** The rides that have something to show, newest first (the Stats card). */
export const detailedRides = (S, n = 5) => activitiesOf(S).filter(opensRideDetail).slice(0, n)
