import { afterEach, describe, it, expect, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import CollectionSheet from '../season1/collectionSheet.vue'
import type { CollectionDocument } from '@/plots/collectionClient'

const LOG: CollectionDocument = {
  formatVersion: 1,
  playerUuid: 'uuid-1',
  playerName: 'Ada',
  rank: 1,
  score: 11,
  collected: 2,
  total: 4,
  // Fewest points first, as the server sends them.
  tiers: [
    { name: 'common', points: 1, collected: 1, total: 2 },
    { name: 'rare', points: 10, collected: 1, total: 1 },
    { name: 'epic', points: 50, collected: 0, total: 1 }
  ],
  // Sorted by id, which mixes the tiers up.
  items: [
    { id: 'beacon', tier: 'epic', at: null },
    { id: 'diamond', tier: 'rare', at: 1 },
    { id: 'dirt', tier: 'common', at: 2 },
    { id: 'stone', tier: 'common', at: null }
  ]
}

vi.mock('@/plots/collectionClient', () => ({ fetchCollection: vi.fn(async () => LOG) }))

const { fetchCollection } = await import('@/plots/collectionClient')

afterEach(() => {
  vi.useRealTimers()
  vi.mocked(fetchCollection).mockClear()
})

describe('collection sheet', () => {
  it('lays the items out a section to a tier, easiest first', async () => {
    const wrapper = mount(CollectionSheet, { props: { uuid: 'uuid-1', name: 'Ada', below: 200 } })
    await flushPromises()

    const sections = wrapper.findAll('section section')
    expect(sections.map((section) => section.get('h3').text())).toEqual(['Common', 'Rare', 'Epic'])
    expect(sections.map((section) => section.findAll('li').length)).toEqual([2, 1, 1])
    wrapper.unmount()
  })

  it('says how old the log is and when it will be fetched again, and does fetch it', async () => {
    vi.useFakeTimers()
    const wrapper = mount(CollectionSheet, { props: { uuid: 'uuid-1', name: 'Ada', below: 200 } })
    await flushPromises()
    const line = () => wrapper.get('.checked').text()

    expect(line()).toBe('Checked just now · next in 30s')
    expect(fetchCollection).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(line()).toBe('Checked 10s ago · next in 20s')

    // The half minute is up: the server is asked again, and both times reset.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fetchCollection).toHaveBeenCalledTimes(2)
    expect(line()).toBe('Checked just now · next in 30s')
    wrapper.unmount()
  })

  it('keeps the log up when a later check fails, and says so', async () => {
    vi.useFakeTimers()
    const wrapper = mount(CollectionSheet, { props: { uuid: 'uuid-1', name: 'Ada', below: 200 } })
    await flushPromises()

    vi.mocked(fetchCollection).mockRejectedValueOnce(new Error('server down'))
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await vi.advanceTimersByTimeAsync(30_000)

    expect(wrapper.get('.checked').text()).toBe(
      'Checked 30s ago · could not reach · next in 30s'
    )
    // Still showing what it had.
    expect(wrapper.findAll('.items li').length).toBe(4)
    quiet.mockRestore()
    wrapper.unmount()
  })

  it('describes an item for the card that names it, logged or not', async () => {
    const wrapper = mount(CollectionSheet, { props: { uuid: 'uuid-1', name: 'Ada', below: 200 } })
    await flushPromises()

    const labels = wrapper
      .findAll('.items [role="img"]')
      .map((tile) => tile.attributes('aria-label'))
    expect(labels).toContain('Dirt · Common · 1 pt · Logged 1 Jan, 00:00')
    expect(labels).toContain('Beacon · Epic · 50 pts · Not logged yet')
    // Nothing is left to the browser's own tip any more.
    expect(wrapper.findAll('.items [title]')).toHaveLength(0)
    wrapper.unmount()
  })
})
