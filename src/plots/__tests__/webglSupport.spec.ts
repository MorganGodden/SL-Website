import { describe, it, expect, vi, afterEach } from 'vitest'
import { webglAvailable, resetWebglSupport } from '../webglSupport'

/** A canvas whose `getContext` answers however the test wants it to. */
function canvasYielding(getContext: () => unknown): void {
  vi.spyOn(document, 'createElement').mockReturnValue({
    getContext
  } as unknown as HTMLCanvasElement)
}

const context = { getExtension: () => ({ loseContext: () => {} }) }

afterEach(() => {
  vi.restoreAllMocks()
  resetWebglSupport()
})

describe('webglAvailable', () => {
  it('is true when the browser gives out a context', () => {
    canvasYielding(() => context)
    expect(webglAvailable()).toBe(true)
  })

  it('is false when the browser refuses one', () => {
    canvasYielding(() => null)
    expect(webglAvailable()).toBe(false)
  })

  it('is false when asking throws, as a hardened browser does', () => {
    canvasYielding(() => {
      throw new Error('WebGL is disabled')
    })
    expect(webglAvailable()).toBe(false)
  })

  it('falls back to webgl1 when webgl2 is unavailable', () => {
    const asked: string[] = []
    canvasYielding(function (this: unknown, ...args: unknown[]) {
      const name = args[0] as string
      asked.push(name)
      return name === 'webgl2' ? null : context
    })

    expect(webglAvailable()).toBe(true)
    expect(asked).toEqual(['webgl2', 'webgl'])
  })

  it('asks once and keeps the answer: contexts are a capped resource', () => {
    const getContext = vi.fn(() => context)
    canvasYielding(getContext)

    expect(webglAvailable()).toBe(true)
    expect(webglAvailable()).toBe(true)
    expect(getContext).toHaveBeenCalledTimes(1)
  })

  it('hands the probe context straight back', () => {
    const loseContext = vi.fn()
    canvasYielding(() => ({ getExtension: () => ({ loseContext }) }))

    expect(webglAvailable()).toBe(true)
    expect(loseContext).toHaveBeenCalled()
  })
})
