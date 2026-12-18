// Stats → Overview: the last few rides that came with a route or a track (road bike, FIT/GPX
// import), each opening its map and charts (RideDetail.jsx). Hidden until there is one.
import { t } from '../lib/i18n.js'
import { fmtDate, fmtNum } from '../lib/format.ts'
import { activityName } from '../lib/activities.js'
import { tappable } from '../lib/use-sheet-keyboard.js'
import { detailedRides, rideSheet, routeOfActivity } from './RideDetail.jsx'
import { distText } from './ActivitySheet.jsx'
import { rideSummary } from '../lib/ride-view.ts'
import Icon from './Icon.jsx'

export default function RidesCard({ S }) {
  const rides = detailedRides(S, 5)
  if (!rides.length) return null
  return <div data-rides-card>
    <h4 className="sec">{t('Rides')}</h4>
    <div className="list">{rides.map(a => {
      const s = rideSummary(a, routeOfActivity(a))
      const line = [fmtDate(a.d, true), s.km ? distText(S, s.km) : t('{0} min', a.min), s.avgW ? t('{0} W', fmtNum(s.avgW)) : null, s.avgHr ? t('{0} bpm', fmtNum(s.avgHr)) : null].filter(Boolean).join(' · ')
      return <div key={a.id} className="item act-row" data-ride={a.id} {...tappable(() => rideSheet(a.id))}>
        <span className="lrow-i act-i" aria-hidden="true" style={{ width: 34, height: 34, borderRadius: 8, fontSize: 19 }}><Icon name="bike" /></span>
        <div className="grow"><div className="tt">{activityName(a, t)}</div><div className="ss">{line}</div></div>
        <Icon name="chevronRight" className="chev" />
      </div>
    })}</div>
  </div>
}
