import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import SeasonOneView from '../SeasonOneView.vue'
import LeaderboardOverlay from '@/components/season1/leaderboardOverlay.vue'

/*
 * jsdom hands out no WebGL context, so the real probe would report every test
 * as a browser that cannot draw the board. The verdict is stood in for here
 * and set per test, which is also the only way to reach the no-board page.
 */
const { webgl } = vi.hoisted(() => ({ webgl: { available: true } }))
vi.mock('@/plots/webglSupport', () => ({ webglAvailable: () => webgl.available }))

beforeEach(() => {
  webgl.available = true
})

const SAM = '0b1f6c3d-2e4a-4f7b-9c8d-1a2b3c4d5e6f'

/** The board, minus the WebGL: it only has to be pointed at and to report back. */
const focusPlayer = vi.fn(() => true)
const PlotSceneStub = defineComponent({
  emits: ['plots', 'focused', 'status', 'dismiss', 'escape'],
  methods: { focusPlayer },
  render: () => h('div')
})

async function mountAt(query: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/s1', component: { render: () => h('div') } }]
  })
  await router.push(`/s1${query}`)
  await router.isReady()

  const wrapper = shallowMount(SeasonOneView, {
    global: { plugins: [router], stubs: { PlotScene: PlotSceneStub } }
  })
  return { wrapper, router, scene: wrapper.findComponent(PlotSceneStub) }
}

describe('season 1 plot permalinks', () => {
  it('focuses the plot named in the URL once the board has it', async () => {
    focusPlayer.mockClear()
    const { scene } = await mountAt('?plot=Alex')

    // Nothing to focus before the first poll comes back.
    expect(focusPlayer).not.toHaveBeenCalled()

    scene.vm.$emit('plots', ['whoever'])
    await nextTick()
    expect(focusPlayer).toHaveBeenCalledWith('Alex')

    // Asked for once: a link that has been honoured is not re-applied on every
    // later poll, which would drag the visitor back off whatever they picked.
    scene.vm.$emit('plots', ['whoever', 'someone-else'])
    await nextTick()
    expect(focusPlayer).toHaveBeenCalledTimes(1)
  })

  it('writes the focused plot into the URL and clears it when the plot is let go', async () => {
    const { router, scene } = await mountAt('')

    scene.vm.$emit('focused', { uuid: SAM, name: 'Sam' })
    await flushPromises()
    expect(router.currentRoute.value.query.plot).toBe('Sam')

    scene.vm.$emit('focused', null)
    await flushPromises()
    expect(router.currentRoute.value.query.plot).toBeUndefined()
  })
})

describe('season 1 without WebGL', () => {
  it('leaves the board out rather than mounting a renderer that cannot start', async () => {
    webgl.available = false
    const { wrapper, scene } = await mountAt('')

    expect(scene.exists()).toBe(false)
    expect(wrapper.find('.board').exists()).toBe(false)
  })

  it('pins the leaderboard open and says why the board is missing', async () => {
    webgl.available = false
    const { wrapper } = await mountAt('')
    const overlay = wrapper.findComponent(LeaderboardOverlay)

    expect(overlay.props('pinned')).toBe(true)
    expect(overlay.props('notice')).toMatch(/WebGL/)
    // Left unset rather than empty: an empty list would mark every row as
    // leading nowhere, which is the panel's cue to stop being a control.
    expect(overlay.props('plotted')).toBeUndefined()
  })

  it('keeps a plot link in the URL, having nothing to point it at', async () => {
    webgl.available = false
    const { router } = await mountAt('?plot=Alex')
    await flushPromises()

    expect(router.currentRoute.value.query.plot).toBe('Alex')
  })

  it('still shows the board and its status when WebGL is there', async () => {
    const { wrapper, scene } = await mountAt('')

    expect(scene.exists()).toBe(true)
    expect(wrapper.findComponent(LeaderboardOverlay).props('pinned')).toBe(false)
  })
})
