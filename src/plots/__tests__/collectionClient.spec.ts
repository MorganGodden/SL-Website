import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fetchCollection, fetchLeaderboard } from '../collectionClient'
import { getLeaderboard } from '@/data/leaderboardService'

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('Collection Log client', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('serves Season 1 from its frozen file: ranked, logged, and nobody on 0 points', async () => {
    const rows = await getLeaderboard('s1')

    expect(fetch).not.toHaveBeenCalled()
    expect(rows.map((r) => r.rank)).toEqual(rows.map((_, i) => i + 1))
    expect(rows.every((r) => r.score > 0 && r.collection && r.collection.total > 0)).toBe(true)
    expect(rows.some((r) => r.playerName === 'RikkunFops')).toBe(false)
  })

  it('refuses a format it does not know rather than guessing at it', async () => {
    vi.mocked(fetch).mockResolvedValue(response({ formatVersion: 2, total: 0, players: [] }))
    await expect(fetchLeaderboard()).rejects.toThrow('unsupported leaderboard format 2')
  })

  it('reads a frozen snapshot file in place of the plugin', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response({ formatVersion: 1 }))
    await fetchCollection('00000000-0000-0000-0000-000000000001')
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(
      '/data/s1/collection/00000000-0000-0000-0000-000000000001.json'
    )
  })

  it('reads a 404 for a player as nobody the server has seen, and other failures as errors', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response('no such player', 404))
    expect(await fetchCollection('00000000-0000-0000-0000-000000000001')).toBeNull()

    vi.mocked(fetch).mockResolvedValueOnce(response('unauthorized', 401))
    await expect(fetchCollection('00000000-0000-0000-0000-000000000001')).rejects.toThrow('401')
  })
})
