import { describe, it, expect, vi } from 'vitest'

// The FIT reader has its own tests (ride-file.test.js); here a "file" is the activity it reads as.
vi.mock('./ride-file.js', () => ({
  activityFromRideFile: bytes => JSON.parse(new TextDecoder().decode(bytes)),
}))
const { readMemo, writeMemo, sinceOf, isDue, toFetch, syncGarmin, MEMO_KEY, EVERY_MS } = await import('./garmin-sync.js')

const NOW = Date.parse('2026-12-18T12:00:00Z')
const AT = Date.parse('2026-12-17T08:00:00Z')
const store = (init = {}) => { const m = { ...init }; return { getItem: k => m[k] ?? null, setItem: (k, v) => { m[k] = v }, m } }
const ride = (over = {}) => ({ id: 'f1', d: '2026-12-17', sport: 'ride', min: 62, km: 30, at: AT, src: 'import', fmt: 'fit', avgW: 200, ...over })
const bytes = o => new TextEncoder().encode(JSON.stringify(o))

describe('memo', () => {
  it('reads what it wrote, and nothing from junk', () => {
    const s = store()
    writeMemo(s, { last: 5, seen: ['1', '2'] })
    expect(readMemo(s)).toEqual({ last: 5, seen: ['1', '2'] })
    expect(readMemo(store({ [MEMO_KEY]: '{bad' }))).toEqual({ last: 0, seen: [] })
    expect(readMemo(store({ [MEMO_KEY]: '{"last":-1,"seen":[1,"a"]}' }))).toEqual({ last: 0, seen: ['a'] })
  })
  it('asks a month back the first time, then from two days before the last sync', () => {
    expect(sinceOf({ last: 0 }, NOW)).toBe('2026-11-18')
    expect(sinceOf({ last: NOW }, NOW)).toBe('2026-12-16')
  })
  it('is due when it never ran or half an hour went by', () => {
    expect(isDue({ last: 0 }, NOW)).toBe(true)
    expect(isDue({ last: NOW - EVERY_MS + 1 }, NOW)).toBe(false)
    expect(isDue({ last: NOW - EVERY_MS }, NOW)).toBe(true)
  })
})

describe('toFetch', () => {
  const g = (id, at = AT, sport = 'ride') => ({ id, at, sport })
  it('skips what this device read and what is already here with file data, oldest first', () => {
    const S = { activities: { a: { d: '2026-12-17', sport: 'ride', min: 60, at: AT + 60e3, fmt: 'fit' } } }
    const list = [g('3', AT + 86400e3), g('1'), g('2', AT - 86400e3), g('4', AT - 2 * 86400e3)]
    expect(toFetch(list, S, { seen: ['4'] }).map(x => x.id)).toEqual(['2', '3'])
  })
  it('still fetches when the session here has no file data (Health Connect), to add the power and route', () => {
    const S = { activities: { a: { d: '2026-12-17', sport: 'ride', min: 60, at: AT } } }
    expect(toFetch([g('1')], S, { seen: [] }).map(x => x.id)).toEqual(['1'])
  })
})

describe('syncGarmin', () => {
  function io({ list, files, S = { activities: {} }, storage = store(), fail = new Set() }) {
    const asked = []
    return {
      asked, S, storage, now: () => NOW,
      getJson: async p => { asked.push(p); return { activities: list } },
      getBytes: async p => { asked.push(p); const id = p.split('id=')[1]; if (fail.has(id)) throw new Error('offline'); return bytes(files[id]) },
      getS: () => S,
      update: fn => fn(S),
    }
  }

  it('adds new rides with Garmin\'s title, remembers them, and moves the last sync', async () => {
    const x = io({ list: [{ id: '11', at: AT, sport: 'ride', title: 'Lake loop' }], files: { 11: ride() } })
    const res = await syncGarmin(x)
    expect(res).toEqual({ added: 1, enriched: 0, failed: 0, more: false })
    expect(x.asked[0]).toBe('/api/garmin/activities?since=2026-11-18')
    expect(x.S.activities.f1.title).toBe('Lake loop')
    expect(x.S.activities.f1.avgW).toBe(200)
    expect(readMemo(x.storage)).toEqual({ last: NOW, seen: ['11'] })
    // The next run downloads nothing.
    x.asked.length = 0
    expect(await syncGarmin(x)).toEqual({ added: 0, enriched: 0, failed: 0, more: false })
    expect(x.asked).toEqual(['/api/garmin/activities?since=2026-12-16'])
  })

  it('a file that will not read is not asked for again; one that failed to download is', async () => {
    const x = io({ list: [{ id: '1', at: AT, sport: 'ride' }, { id: '2', at: AT + 86400e3, sport: 'ride' }], files: { 1: { error: 'too-short' } }, fail: new Set(['2']) })
    const res = await syncGarmin(x)
    expect(res.failed).toBe(1)
    expect(res.more).toBe(true)
    expect(readMemo(x.storage)).toEqual({ last: 0, seen: ['1'] })
  })

  it('a refusal from the server is the caller\'s to read', async () => {
    const x = io({ list: [], files: {} })
    x.getJson = async () => { throw Object.assign(new Error('off'), { status: 404, code: 'garmin-off' }) }
    await expect(syncGarmin(x)).rejects.toMatchObject({ code: 'garmin-off' })
  })
})
