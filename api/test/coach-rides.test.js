/* Road rides in the Coach's payload (core/context.js ridesOf): duration, distance and, when the
 * ride recorded them, power and heart rate, so gym days land around the bike. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ridesOf, MAX_RIDES } from '../coach/core/context.js';
import { build } from '../coach/core/payload.js';

const NOW = Date.parse('2026-11-08T12:00:00Z'); // a Sunday
const day = n => new Date(NOW - n * 86400000).toISOString().slice(0, 10);
const ride = (n, extra = {}) => ({ d: day(n), sport: 'ride', min: 60, km: 30, src: 'manual', _ts: 1, ...extra });

test('rides: weekly load, days since, usual days and the recent rides with power and heart rate', () => {
  const S = { activities: {
    a: ride(1, { min: 150, km: 82.44, movMin: 141, avgW: 205, maxW: 900, np: 231.6, avgHr: 148, maxHr: 181, avgCad: 88, elevUpM: 1240, kcal: 2100, route: 'abc', track: [1, 2], indoor: false }),
    b: ride(3, { indoor: true }),
    c: ride(8, { min: 90, km: 45 }),
    d: ride(10),
    e: ride(15),
    f: ride(22),
    old: ride(40),
    run: { d: day(2), sport: 'run', min: 40, km: 8, src: 'manual', _ts: 1 },
    cleared: { _ts: 5 },
    future: ride(-2)
  } };
  const r = ridesOf(S, NOW);
  assert.deepEqual(r.last7, { n: 2, min: 210, km: 112.4 });
  assert.deepEqual(r.weeklyAvg, { n: 1.5, min: 120, km: 61.9 });
  assert.equal(r.daysSince, 1);
  // day(1) Sat, day(8) Sat, day(15) Sat, day(22) Sat; day(3) Thu, day(10) Thu
  assert.deepEqual(r.usualDays, [4, 6]);
  assert.equal(r.recent.length, 4, 'two weeks only');
  assert.deepEqual(r.recent[0], { d: day(1), min: 150, km: 82.4, movMin: 141, avgW: 205, np: 232, avgHr: 148, maxHr: 181, avgCad: 88, elevUpM: 1240 });
  assert.deepEqual(r.recent[1], { d: day(3), min: 60, km: 30, indoor: true });
});

test('rides: junk is bounded or dropped, nothing to say is null', () => {
  const S = { activities: {
    a: ride(1, { min: 'x' }),
    b: ride(2, { km: -3, avgW: 99999, avgHr: 'fast', maxHr: 0, indoor: 'yes', np: '210', title: 'secret road' }),
    c: { d: 'yesterday', sport: 'ride', min: 30 }
  } };
  const r = ridesOf(S, NOW);
  assert.equal(r.recent.length, 1);
  assert.deepEqual(r.recent[0], { d: day(2), min: 60, np: 210 });
  assert.equal(ridesOf({}, NOW), null);
  assert.equal(ridesOf({ activities: { r: { d: day(2), sport: 'run', min: 30 } } }, NOW), null);
  assert.equal(ridesOf({ activities: [] }, NOW), null);
});

test('rides: at most MAX_RIDES recent ones', () => {
  const activities = {};
  for (let i = 0; i < 14; i++) { activities['m' + i] = ride(i); activities['e' + i] = ride(i, { min: 20 }); }
  assert.equal(ridesOf({ activities }, NOW).recent.length, MAX_RIDES);
});

test('payload: rides go to review, ask, adapt and create, never to a debrief', () => {
  const S = { activities: { a: ride(1) }, workouts: [] };
  for (const kind of ['review', 'ask', 'adapt', 'create']) {
    assert.ok(build(S, { kind, now: NOW, handle: 'me' }).rides, kind);
  }
  assert.equal(build(S, { kind: 'debrief', now: NOW, handle: 'me' }).rides, undefined);
  assert.equal(build({ workouts: [] }, { kind: 'review', now: NOW, handle: 'me' }).rides, undefined);
});
