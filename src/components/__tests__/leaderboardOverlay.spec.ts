import { describe, it, expect } from 'vitest'
import { h } from 'vue'
import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import LeaderboardOverlay from '../season1/leaderboardOverlay.vue'
import type { LeaderboardEntry } from '@/common/interfaces'

const ROWS: LeaderboardEntry[] = [
  { rank: 1, playerName: 'Ada', playerUuid: 'uuid-1', score: 300 },
  { rank: 2, playerName: 'Bo', playerUuid: 'uuid-2', score: 200 },
  { rank: 3, playerName: 'Cy', playerUuid: 'uuid-3', score: 100 },
  { rank: 4, playerName: 'Di', playerUuid: 'uuid-4', score: 50 }
]

async function mountOverlay(props: Record<string, unknown>) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/s0', component: { render: () => h('div') } },
      { path: '/s1', component: { render: () => h('div') } },
      { path: '/s1/modpack', component: { render: () => h('div') } }
    ]
  })
  // The panel carries the season nav, so it wants somewhere to already be.
  await router.push('/s1')
  return mount(LeaderboardOverlay, {
    props: { rows: [], ...props },
    global: { plugins: [router] }
  })
}

describe('leaderboard overlay', () => {
  it('stands placeholder rows in for the list while scores are loading', async () => {
    const wrapper = await mountOverlay({ loading: true })

    // Eight rows of five bars each, in the shape the real rows will take:
    // rank, head, name with its progress under it, score.
    expect(wrapper.findAll('.skeleton')).toHaveLength(40)
    // The wait is still announced, now that there is no line of text saying so.
    expect(wrapper.get('[role="status"]').attributes('aria-label')).toBe('Fetching scores')
    // And it is placeholders rather than rows: nothing here is a control.
    expect(wrapper.findAll('#leaderboard-panel button')).toHaveLength(0)
  })

  it('drops the placeholders once the rows arrive', async () => {
    const wrapper = await mountOverlay({ rows: ROWS, loading: false })

    expect(wrapper.findAll('.skeleton')).toHaveLength(0)
    expect(wrapper.findAll('#leaderboard-panel li')).toHaveLength(ROWS.length)
  })

  it('links to the modpack under the list', async () => {
    const wrapper = await mountOverlay({ rows: ROWS })

    expect(wrapper.get('#leaderboard-panel a[href="/s1/modpack"]').text()).toBe(
      'Optional modpack →'
    )
  })
})

describe('leaderboard overlay pinned', () => {
  it('stays open and drops the fold button when it is the page', async () => {
    // `expanded` false and pinned true: pinned wins, and the page keeps
    // ownership of the model rather than having `true` written back into it.
    const wrapper = await mountOverlay({ rows: ROWS, pinned: true, expanded: false })

    expect(wrapper.find('#leaderboard-panel').exists()).toBe(true)
    expect(wrapper.find('button[aria-controls="leaderboard-panel"]').exists()).toBe(false)
  })

  it('keeps the fold button when it is not pinned', async () => {
    const wrapper = await mountOverlay({ rows: ROWS })

    expect(wrapper.find('button[aria-controls="leaderboard-panel"]').exists()).toBe(true)
  })

  it('shows a notice when given one', async () => {
    const wrapper = await mountOverlay({ rows: ROWS, pinned: true, notice: 'No board here' })

    expect(wrapper.text()).toContain('No board here')
    expect(wrapper.find('.pi-exclamation-triangle').exists()).toBe(true)
  })

  it('shows no notice, and no icon, when given none', async () => {
    const wrapper = await mountOverlay({ rows: ROWS })

    expect(wrapper.find('.pi-exclamation-triangle').exists()).toBe(false)
  })
})
