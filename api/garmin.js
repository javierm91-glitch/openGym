/* Garmin Connect sync: the instance owner's own rides, read through Garmin's Personal API.
 *
 * Garmin opened the Connect Developer Program to individuals in October 2026: a "Personal API
 * key" made in Garmin Connect's web settings (it lasts 30 days to a year and is shown once). The
 * key buys a bearer token at the token endpoint (24 hours, no refresh token: ask again), and the
 * token reads that one account's activities and their original .FIT files. Pull only: Garmin does
 * not call us when a ride is saved, so the app asks when it opens and every half hour after.
 *
 * Off unless the admin sets GARMIN_API_KEY. The key is the owner's own, so only one profile may
 * use it: the uid in GARMIN_UID, or, with that unset, the only profile on an instance that has
 * exactly one. Everyone else gets 404 'garmin-off', as on a server without the key.
 *
 * The parsing stays in the app: the api image cannot import frontend/src/lib/ride-file.js, so
 * this module only lists activities and hands the .FIT bytes over (unzipped; Garmin sends the
 * original file inside a zip). The app reads them with activityFromRideFile, exactly as a file
 * picked by hand, and merges them with mergeRideImports, so the same ride is never there twice.
 *
 * Endpoints (Personal API, host personal.connectapi.garmin.com): taken from Garmin's swagger as
 * reported by working open-source clients; GARMIN_API_BASE overrides the host.
 * `fetchFn` is the network, injectable for the tests. */
import zlib from 'node:zlib';

export const DEFAULT_BASE = 'https://personal.connectapi.garmin.com';
export const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
export const LIST_PATH = '/activitylist-service/activities/search/activities';
export const FIT_PATH = '/download-service/files/activity/';
const TOKEN_MS = 23 * 3600_000;    // a little under Garmin's 24 hours
const TIMEOUT_MS = 20_000;
const MAX_FIT = 8 * 1024 * 1024;   // a long ride with power is a few MB at most
const PAGE = 100;
const MAX_DAYS = 365;

/** A Garmin activity type key to the sport the app keeps, or null for one it does not import. */
export function sportOfType(typeKey) {
  const k = String(typeKey || '').toLowerCase();
  if (/walk/.test(k)) return null;
  if (/cycl|bik|ride|bmx/.test(k)) return 'ride';
  if (/run/.test(k)) return 'run';
  if (/hik/.test(k)) return 'hike';
  return null;
}

/** Garmin's "2026-12-17 08:01:02" (GMT) or epoch ms to epoch ms, or 0. */
export function startMs(a) {
  if (Number.isFinite(a?.beginTimestamp) && a.beginTimestamp > 0) return a.beginTimestamp;
  const s = typeof a?.startTimeGMT === 'string' ? a.startTimeGMT.trim() : '';
  const ms = s ? Date.parse(s.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z')) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

/** One list entry as the app sees it, or null for a sport it does not import. */
export function summarize(a) {
  const id = a?.activityId;
  if (!(typeof id === 'number' || (typeof id === 'string' && /^\d{1,20}$/.test(id)))) return null;
  const sport = sportOfType(a.activityType?.typeKey);
  if (!sport) return null;
  return {
    id: String(id), sport, at: startMs(a),
    type: String(a.activityType?.typeKey || '').slice(0, 40),
    title: typeof a.activityName === 'string' ? a.activityName.slice(0, 120) : '',
    min: Number.isFinite(a.duration) ? Math.round(a.duration / 60) : null,
    km: Number.isFinite(a.distance) ? Math.round(a.distance / 10) / 100 : null,
  };
}

/** The first stored file of a zip whose name ends in .fit (or the bytes as they are, if not a zip). */
export function fitFromDownload(buf) {
  const b = Buffer.from(buf);
  if (!(b.length >= 4 && b.readUInt32LE(0) === 0x04034b50)) return b;
  // Walk the central directory: sizes in local headers can be zero when a data descriptor follows.
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip without a directory');
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= b.length; n++) {
    if (b.readUInt32LE(p) !== 0x02014b50) break;
    const method = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20), usize = b.readUInt32LE(p + 24);
    const nlen = b.readUInt16LE(p + 28), xlen = b.readUInt16LE(p + 30), clen = b.readUInt16LE(p + 32);
    const local = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (!/\.fit$/i.test(name)) continue;
    if (usize > MAX_FIT) throw new Error('file too large');
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const data = b.subarray(start, start + csize);
    if (method === 0) return Buffer.from(data);
    if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_FIT });
    throw new Error('unsupported zip method ' + method);
  }
  throw new Error('zip without a .fit file');
}

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

export function createGarmin({ env = process.env, fetchFn = globalThis.fetch, now = Date.now, users = () => [] } = {}) {
  const key = String(env.GARMIN_API_KEY || '').trim();
  const base = String(env.GARMIN_API_BASE || DEFAULT_BASE).replace(/\/$/, '');
  const onlyUid = String(env.GARMIN_UID || '').trim();
  const on = !!key;
  let token = null, tokenUntil = 0, tokenAsk = null;

  /** Whether this profile may use the instance's key. */
  function allowed(uid) {
    if (!on || !uid) return false;
    if (onlyUid) return uid === onlyUid;
    const all = users();
    return all.length === 1 && all[0].id === uid;
  }

  async function call(url, init) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try { return await fetchFn(url, { ...init, signal: ctl.signal }); }
    catch { throw fail(502, 'garmin-unreachable', 'Garmin did not answer.'); }
    finally { clearTimeout(timer); }
  }

  async function newToken() {
    const r = await call(base + TOKEN_PATH, { method: 'POST', headers: { Authorization: 'ApiKey ' + key, Accept: 'application/json, text/plain, */*' } });
    if (r.status === 401 || r.status === 403) throw fail(502, 'garmin-key', 'Garmin refused the API key. It may have expired: make a new one in Garmin Connect and put it in GARMIN_API_KEY.');
    if (r.status < 200 || r.status >= 300) throw fail(502, 'garmin-http', `Garmin answered ${r.status} to the token request.`);
    const text = String(await r.text()).trim();
    let t = text.replace(/^"|"$/g, ''), ttl = TOKEN_MS;
    if (text.startsWith('{')) {
      let j = {};
      try { j = JSON.parse(text); } catch { /* not JSON after all */ }
      t = j.access_token || j.accessToken || j.token || '';
      if (Number(j.expires_in) > 60) ttl = Math.min(TOKEN_MS, (Number(j.expires_in) - 60) * 1000);
    }
    if (!t) throw fail(502, 'garmin-token', 'Garmin sent no access token.');
    token = t; tokenUntil = now() + ttl;
    return t;
  }
  async function bearer(fresh = false) {
    if (!fresh && token && now() < tokenUntil) return token;
    // Two requests at once ask Garmin once.
    if (!tokenAsk) tokenAsk = newToken().finally(() => { tokenAsk = null; });
    return tokenAsk;
  }

  // A GET with the token; a 401 gets one fresh token and one more try.
  async function get(pathAndQuery, accept) {
    for (let attempt = 0; ; attempt++) {
      const r = await call(base + pathAndQuery, { headers: { Authorization: 'Bearer ' + await bearer(attempt > 0), Accept: accept } });
      if (r.status === 401 && attempt === 0) continue;
      if (r.status === 429) throw fail(429, 'garmin-busy', 'Garmin asks to slow down. Try again later.');
      if (r.status === 404) throw fail(404, 'garmin-missing', 'Garmin has no such activity.');
      if (r.status < 200 || r.status >= 300) throw fail(502, 'garmin-http', `Garmin answered ${r.status}.`);
      return r;
    }
  }

  const day = ms => new Date(ms).toISOString().slice(0, 10);

  /** Rides, runs and hikes that started on or after `since` (YYYY-MM-DD), newest first. */
  async function list(since) {
    const today = now();
    let from = /^\d{4}-\d{2}-\d{2}$/.test(String(since || '')) ? String(since) : day(today - 30 * 86400_000);
    if (Date.parse(from) < today - MAX_DAYS * 86400_000) from = day(today - MAX_DAYS * 86400_000);
    const out = [];
    for (let start = 0; start < 2000; start += PAGE) {
      const q = new URLSearchParams({ start: String(start), limit: String(PAGE), startDate: from, endDate: day(today + 86400_000) });
      const r = await get(LIST_PATH + '?' + q, 'application/json');
      let j;
      try { j = await r.json(); } catch { throw fail(502, 'garmin-http', 'Garmin sent a list that does not read as JSON.'); }
      const page = Array.isArray(j) ? j : Array.isArray(j?.activityList) ? j.activityList : Array.isArray(j?.activities) ? j.activities : null;
      if (!page) throw fail(502, 'garmin-http', 'Garmin sent a list in a shape this server does not know.');
      for (const a of page) { const s = summarize(a); if (s) out.push(s); }
      if (page.length < PAGE) break;
    }
    return out;
  }

  /** The original .FIT file of one activity, as bytes. */
  async function fit(id) {
    if (!/^\d{1,20}$/.test(String(id || ''))) throw fail(400, 'bad-id', 'Not a Garmin activity id.');
    const r = await get(FIT_PATH + id, '*/*');
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_FIT * 2) throw fail(502, 'garmin-too-large', 'That activity file is too large.');
    try { return fitFromDownload(buf); }
    catch (e) { throw fail(502, 'garmin-file', 'Garmin sent a file this server cannot open: ' + e.message); }
  }

  return { on, allowed, list, fit, _reset: () => { token = null; tokenUntil = 0; } };
}

/** The routes, handed the session helper by server.js like coach/routes.js. */
export function garminRoutes({ json, readSession, garmin }) {
  const guard = fn => async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    if (!garmin.allowed(user.id)) return json(res, 404, { error: 'Garmin sync is off on this server.', code: 'garmin-off' });
    try { await fn(req, res, user); }
    catch (e) {
      if (!e?.status) throw e;
      json(res, e.status, { error: e.message, code: e.code });
    }
  };
  const query = req => new URL(req.url, 'http://x').searchParams;
  return {
    'GET /api/garmin/activities': guard(async (req, res) => {
      json(res, 200, { activities: await garmin.list(query(req).get('since')) });
    }),
    'GET /api/garmin/fit': guard(async (req, res) => {
      const bytes = await garmin.fit(query(req).get('id'));
      res.writeHead(200, { 'Content-Type': 'application/vnd.ant.fit', 'Content-Length': String(bytes.length), 'Cache-Control': 'no-store' });
      res.end(bytes);
    }),
  };
}
