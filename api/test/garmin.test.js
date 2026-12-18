import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createGarmin, garminRoutes, sportOfType, startMs, summarize, fitFromDownload, TOKEN_PATH, LIST_PATH, FIT_PATH, DEFAULT_BASE } from '../garmin.js';

// A one-file zip, deflated or stored, the way Garmin's download service sends an original file.
function zipOf(name, data, deflate = true) {
  const body = deflate ? zlib.deflateRawSync(data) : Buffer.from(data);
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(deflate ? 8 : 0, 8);
  local.writeUInt32LE(0, 18); local.writeUInt32LE(0, 22);   // sizes left to the directory, as with a data descriptor
  local.writeUInt16LE(n.length, 26);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(deflate ? 8 : 0, 10);
  cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(n.length, 28); cen.writeUInt32LE(0, 42);
  const cdStart = 30 + n.length + body.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(cdStart, 16);
  return Buffer.concat([local, n, body, cen, n, end]);
}

const FIT = Buffer.from([14, 0x20, 0, 0, 4, 0, 0, 0, 0x2E, 0x46, 0x49, 0x54, 0, 0, 1, 2, 3, 4]);

// A Garmin stand-in: records every request, answers by path.
function fakeGarmin({ token = '{"access_token":"tok1","expires_in":86400}', pages = [[]], fit = zipOf('123_ACTIVITY.fit', FIT), tokenStatus = 200, expireOnce = false } = {}) {
  const calls = [];
  let expired = expireOnce;
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, q: Object.fromEntries(u.searchParams), auth: init.headers?.Authorization, method: init.method || 'GET' });
    const res = (status, body) => ({ status, text: async () => String(body), json: async () => JSON.parse(body), arrayBuffer: async () => body });
    if (u.pathname === TOKEN_PATH) return res(tokenStatus, token);
    if (expired) { expired = false; return res(401, '{}'); }
    if (u.pathname === LIST_PATH) return res(200, JSON.stringify(pages[Number(u.searchParams.get('start')) / 100] || []));
    if (u.pathname.startsWith(FIT_PATH)) return res(200, fit);
    return res(404, '{}');
  };
  return { calls, fetchFn };
}

const NOW = Date.parse('2026-12-18T12:00:00Z');
const env = { GARMIN_API_KEY: 'k-123' };
const one = [{ id: 'u1' }];

test('sport of a Garmin type key', () => {
  assert.equal(sportOfType('road_biking'), 'ride');
  assert.equal(sportOfType('indoor_cycling'), 'ride');
  assert.equal(sportOfType('virtual_ride'), 'ride');
  assert.equal(sportOfType('gravel_cycling'), 'ride');
  assert.equal(sportOfType('trail_running'), 'run');
  assert.equal(sportOfType('hiking'), 'hike');
  assert.equal(sportOfType('walking'), null);
  assert.equal(sportOfType('strength_training'), null);
  assert.equal(sportOfType(undefined), null);
});

test('start time from GMT text or epoch', () => {
  assert.equal(startMs({ startTimeGMT: '2026-12-17 08:00:00' }), Date.parse('2026-12-17T08:00:00Z'));
  assert.equal(startMs({ beginTimestamp: 5, startTimeGMT: '2026-12-17 08:00:00' }), 5);
  assert.equal(startMs({}), 0);
});

test('summarize keeps rides, runs and hikes, with a safe id', () => {
  const a = { activityId: 17345678901, activityName: 'Morning ride', activityType: { typeKey: 'road_biking' }, startTimeGMT: '2026-12-17 08:00:00', duration: 3725, distance: 42195.4 };
  assert.deepEqual(summarize(a), { id: '17345678901', sport: 'ride', at: Date.parse('2026-12-17T08:00:00Z'), type: 'road_biking', title: 'Morning ride', min: 62, km: 42.2 });
  assert.equal(summarize({ ...a, activityType: { typeKey: 'yoga' } }), null);
  assert.equal(summarize({ ...a, activityId: '../x' }), null);
});

test('the .fit inside a zip, deflated or stored, or bytes that are not a zip as they are', () => {
  assert.deepEqual(fitFromDownload(zipOf('a.fit', FIT)), FIT);
  assert.deepEqual(fitFromDownload(zipOf('a.FIT', FIT, false)), FIT);
  assert.deepEqual(fitFromDownload(FIT), FIT);
  assert.throws(() => fitFromDownload(zipOf('a.gpx', FIT)), /without a \.fit/);
});

test('only the profile the key is for may use it', () => {
  assert.equal(createGarmin({ env: {}, users: () => one }).allowed('u1'), false);
  assert.equal(createGarmin({ env, users: () => one }).allowed('u1'), true);
  assert.equal(createGarmin({ env, users: () => [...one, { id: 'u2' }] }).allowed('u1'), false);
  const named = createGarmin({ env: { ...env, GARMIN_UID: 'u2' }, users: () => [...one, { id: 'u2' }] });
  assert.equal(named.allowed('u2'), true);
  assert.equal(named.allowed('u1'), false);
});

test('list: one token for many calls, pages until a short one, sports filtered', async () => {
  const ride = i => ({ activityId: i, activityType: { typeKey: 'road_biking' }, startTimeGMT: '2026-12-10 08:00:00', duration: 3600, distance: 30000 });
  const page0 = Array.from({ length: 100 }, (_, i) => ride(i + 1));
  const page1 = [ride(101), { activityId: 102, activityType: { typeKey: 'walking' } }];
  const g = fakeGarmin({ pages: [page0, page1] });
  const garmin = createGarmin({ env, fetchFn: g.fetchFn, now: () => NOW, users: () => one });
  const list = await garmin.list('2026-12-01');
  assert.equal(list.length, 101);
  assert.equal(g.calls.filter(c => c.path === TOKEN_PATH).length, 1);
  assert.equal(g.calls[0].auth, 'ApiKey k-123');
  assert.equal(g.calls[0].method, 'POST');
  const lists = g.calls.filter(c => c.path === LIST_PATH);
  assert.deepEqual(lists.map(c => c.q.start), ['0', '100']);
  assert.equal(lists[0].q.startDate, '2026-12-01');
  assert.equal(lists[0].auth, 'Bearer tok1');
  await garmin.list();
  assert.equal(g.calls.filter(c => c.path === TOKEN_PATH).length, 1, 'the token is kept');
  assert.equal(g.calls.at(-1).q.startDate, '2026-11-18', 'thirty days by default');
});

test('a plain-text token works, a 401 gets one fresh token, a refused key says so', async () => {
  const g = fakeGarmin({ token: '"eyJabc"', expireOnce: true });
  const garmin = createGarmin({ env, fetchFn: g.fetchFn, now: () => NOW, users: () => one });
  assert.deepEqual(await garmin.list('2026-12-01'), []);
  assert.equal(g.calls.filter(c => c.path === TOKEN_PATH).length, 2);
  assert.equal(g.calls.at(-1).auth, 'Bearer eyJabc');

  const bad = createGarmin({ env, fetchFn: fakeGarmin({ tokenStatus: 401 }).fetchFn, now: () => NOW, users: () => one });
  await assert.rejects(bad.list(), e => e.status === 502 && e.code === 'garmin-key');
});

test('fit: the unzipped file, and ids checked before Garmin is asked', async () => {
  const g = fakeGarmin();
  const garmin = createGarmin({ env, fetchFn: g.fetchFn, now: () => NOW, users: () => one });
  assert.deepEqual(await garmin.fit('123'), FIT);
  assert.equal(g.calls.at(-1).path, FIT_PATH + '123');
  await assert.rejects(garmin.fit('1/../2'), e => e.status === 400);
});

test('routes: 401 without a session, 404 garmin-off for anyone else, bytes for the owner', async () => {
  const g = fakeGarmin();
  const garmin = createGarmin({ env, fetchFn: g.fetchFn, now: () => NOW, users: () => one });
  let who = null;
  const sent = [];
  const json = (res, code, body) => sent.push({ code, body });
  const routes = garminRoutes({ json, readSession: () => who, garmin });
  await routes['GET /api/garmin/activities']({ url: '/api/garmin/activities' }, {});
  assert.equal(sent.at(-1).code, 401);
  who = { id: 'someone-else' };
  await routes['GET /api/garmin/activities']({ url: '/api/garmin/activities' }, {});
  assert.equal(sent.at(-1).code, 404);
  assert.equal(sent.at(-1).body.code, 'garmin-off');
  who = { id: 'u1' };
  const res = { head: null, body: null, writeHead(c, h) { this.head = { c, h }; }, end(b) { this.body = b; } };
  await routes['GET /api/garmin/fit']({ url: '/api/garmin/fit?id=123' }, res);
  assert.equal(res.head.c, 200);
  assert.deepEqual(res.body, FIT);
  assert.equal(DEFAULT_BASE, 'https://personal.connectapi.garmin.com');
});
