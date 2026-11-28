/**
 * Whether this browser will hand out a WebGL context at all.
 *
 * three.js throws from the `WebGLRenderer` constructor when it cannot get one,
 * and a privacy-hardened browser refuses on purpose: Firefox's
 * `webgl.disabled`, which LibreWolf ships set, or Brave's fingerprinting
 * blocking on strict. Asking first lets a page leave the 3D out and show what
 * it can rather than break on a thrown constructor.
 */

/** The answer, kept once found: see `probe` for why it is not asked twice. */
let cached: boolean | null = null

export function webglAvailable(): boolean {
  if (cached === null) cached = probe()
  return cached
}

/**
 * A throwaway canvas is cheap; the context it asks for is not. Browsers cap
 * how many may be alive at once, and a probe that held one would be spending
 * part of that budget to find out whether the budget exists - so the context
 * is handed straight back, and the verdict cached rather than re-asked.
 */
function probe(): boolean {
  if (typeof document === 'undefined') return false
  try {
    const canvas = document.createElement('canvas')
    const context = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as
      | WebGLRenderingContext
      | WebGL2RenderingContext
      | null
    if (!context) return false
    context.getExtension('WEBGL_lose_context')?.loseContext()
    return true
  } catch {
    // Hardened browsers throw here rather than return null.
    return false
  }
}

/** Forgets the cached verdict. For tests, which ask it more than once. */
export function resetWebglSupport(): void {
  cached = null
}
