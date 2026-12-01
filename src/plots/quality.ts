/**
 * How rich a picture the board draws, and when to stop asking for one the
 * machine cannot keep up with.
 *
 * Integrated graphics can satisfy every one of this renderer's requirements and
 * still not keep up with it: the board asks for a multisampled half-float
 * buffer, a twelve-tap lens, a five-level bloom and a tone map on every frame,
 * at up to twice the device's pixel count. What it cannot do is ask the driver
 * what it is - `WEBGL_debug_renderer_info` is masked or spoofed in every
 * browser that takes fingerprinting seriously, and a name-based guess at "is
 * this an Intel UHD" would be both unreliable and itself a fingerprinting
 * signal. So the board watches how long its own frames take and draws less when
 * they stop fitting.
 */

/** The two pictures the board knows how to draw. */
export type QualityTier = "high" | "low";

/** Everything a tier changes about the way a frame is drawn. */
export interface QualityLevel {
  /**
   * Ceiling on the device pixel ratio.
   *
   * The single biggest cost on a hidpi screen, because every one of the passes
   * above is paid for per pixel: halving this quarters all of them at once.
   */
  pixelRatioCap: number;
  /**
   * Multisampling on the off-screen scene buffer, or 0 for none.
   *
   * FXAA runs either way, so dropping this does not leave the picture jagged -
   * it leaves it softer, which is what FXAA alone looks like.
   */
  samples: number;
  /** The glow around bright blocks: five mip levels of blur, down and back up. */
  bloom: boolean;
  /** The lens that softens the board away from whatever the camera looks at. */
  depthOfField: boolean;
  /** Square side of the sun's shadow map, in texels. */
  shadowMapSize: number;
  /**
   * Whether the pointer is tested against the board every frame or every other
   * one. Picking walks each drawn plot block by block on the CPU, which is a
   * cost the lattice multiplies.
   */
  pickEveryFrame: boolean;
}

export const QUALITY_LEVELS: Record<QualityTier, QualityLevel> = {
  high: {
    pixelRatioCap: 2,
    samples: 4,
    bloom: true,
    depthOfField: true,
    shadowMapSize: 2048,
    pickEveryFrame: true,
  },
  low: {
    pixelRatioCap: 1,
    samples: 0,
    bloom: false,
    depthOfField: false,
    shadowMapSize: 1024,
    pickEveryFrame: false,
  },
};

/**
 * How long a frame may take before the rich picture is given up on, in
 * milliseconds. Just over a 60Hz frame: a board that consistently misses vsync
 * by this much is running at 45 frames a second or worse.
 */
const DEMOTE_MS = 22;

/**
 * How short a frame has to get before the rich picture is tried again.
 *
 * This has to sit *above* a 60Hz frame, not below it. Frames are paced by the
 * compositor, so a board comfortably hitting vsync on a 60Hz panel measures
 * 16.7ms and no less however much headroom it has - a threshold under that
 * would never be met on the commonest display there is, and the board would
 * stay on the simple picture forever.
 */
const PROMOTE_MS = 17.5;

/** Frames per verdict. At 60Hz this is about a second of evidence. */
const WINDOW = 60;

/**
 * Consecutive good windows before the rich picture is tried again.
 *
 * Demotion answers one bad window, because a visitor watching the board stutter
 * should not have to wait; promotion is the speculative direction, so it asks
 * for more than that.
 */
const PROMOTE_WINDOWS = 2;

/** Drawn frames to ignore at the start, before anything is judged. */
const WARMUP_FRAMES = 90;

/** And milliseconds, whichever finishes last. */
const WARMUP_MS = 2000;

/**
 * A gap longer than this is not a slow frame.
 *
 * The board stops drawing while a pointer is held and nothing has changed, and
 * a hidden tab stops being given frames at all. Neither says anything about how
 * fast the machine is, and both would read as a catastrophic one.
 */
const STALL_MS = 500;

/** How long after a tier change before the next one is considered. */
const COOLDOWN_MS = 20_000;

/**
 * ...doubling for every promotion that had to be taken back, up to this.
 *
 * A machine that draws the simple picture at exactly 60 and the rich one at
 * exactly 45 satisfies both thresholds in turn and would otherwise swap
 * pictures every twenty seconds for as long as the tab was open.
 */
const MAX_COOLDOWN_MS = 300_000;

export interface QualityMonitorOptions {
  tier?: QualityTier;
  demoteMs?: number;
  promoteMs?: number;
  window?: number;
  promoteWindows?: number;
  warmupFrames?: number;
  warmupMs?: number;
  cooldownMs?: number;
}

/**
 * Watches frame times and says when the board should change what it draws.
 *
 * Knows nothing about three, the DOM or the clock: it is told when a frame was
 * drawn and at what timestamp, and answers with a tier when its mind changes.
 * That is what makes the awkward part - which intervals are frame times at all
 * - testable without a GPU.
 */
export class QualityMonitor {
  private current: QualityTier;
  private readonly demoteMs: number;
  private readonly promoteMs: number;
  private readonly window: number;
  private readonly promoteWindows: number;
  private readonly warmupFrames: number;
  private readonly warmupMs: number;
  private readonly baseCooldownMs: number;

  /** Frame times since the last verdict. */
  private samples: number[] = [];
  /** Timestamp of the last frame that was drawn, or null after a gap. */
  private lastDrawnAt: number | null = null;
  /** When the first frame was seen, for the warm-up. */
  private startedAt: number | null = null;
  private drawnFrames = 0;
  /** Consecutive windows that met the promotion threshold. */
  private goodWindows = 0;
  private changedAt: number | null = null;
  /** How many promotions have had to be taken back. */
  private retractions = 0;

  constructor(options: QualityMonitorOptions = {}) {
    this.current = options.tier ?? "high";
    this.demoteMs = options.demoteMs ?? DEMOTE_MS;
    this.promoteMs = options.promoteMs ?? PROMOTE_MS;
    this.window = options.window ?? WINDOW;
    this.promoteWindows = options.promoteWindows ?? PROMOTE_WINDOWS;
    this.warmupFrames = options.warmupFrames ?? WARMUP_FRAMES;
    this.warmupMs = options.warmupMs ?? WARMUP_MS;
    this.baseCooldownMs = options.cooldownMs ?? COOLDOWN_MS;
  }

  get tier(): QualityTier {
    return this.current;
  }

  get level(): QualityLevel {
    return QUALITY_LEVELS[this.current];
  }

  /**
   * Tells the monitor a frame is about to be drawn, at the timestamp
   * `requestAnimationFrame` gave. Returns the new tier if this frame's evidence
   * changed its mind, and null otherwise.
   */
  sample(now: number): QualityTier | null {
    if (this.startedAt === null) this.startedAt = now;

    const previous = this.lastDrawnAt;
    this.lastDrawnAt = now;
    this.drawnFrames++;

    // Nothing to measure from: this is either the first frame or the first one
    // after a gap, and the interval behind it spans the gap rather than a frame.
    if (previous === null) return null;

    const frameMs = now - previous;
    if (frameMs <= 0 || frameMs > STALL_MS) return null;

    // Everything slow happens at the start: the atlas arrives, the sky is run
    // through PMREM, the first columns are decoded and meshed, and each of the
    // five materials compiles the first time it is drawn with. Judged on those
    // frames, every machine looks like a bad one.
    if (this.drawnFrames <= this.warmupFrames) return null;
    if (now - this.startedAt < this.warmupMs) return null;

    this.samples.push(frameMs);
    if (this.samples.length < this.window) return null;

    const typical = median(this.samples);
    this.samples = [];
    return this.judge(typical, now);
  }

  /**
   * Tells the monitor that no frame was drawn, so the interval across it is not
   * a frame time. Call it wherever the loop turns back early, and when frames
   * start again after the tab was hidden.
   */
  skip(): void {
    this.lastDrawnAt = null;
  }

  /** Forgets everything measured so far, keeping the tier. Used by tests. */
  reset(): void {
    this.samples = [];
    this.lastDrawnAt = null;
    this.startedAt = null;
    this.drawnFrames = 0;
    this.goodWindows = 0;
    this.changedAt = null;
    this.retractions = 0;
  }

  /** What one window's worth of frame times means for the tier. */
  private judge(typical: number, now: number): QualityTier | null {
    const resting =
      this.changedAt === null || now - this.changedAt >= this.cooldownMs();

    if (this.current === "high") {
      this.goodWindows = 0;
      if (typical <= this.demoteMs) return null;
      // A demotion that undoes a promotion is the flap this is guarding
      // against, and it buys a longer wait before the next attempt.
      if (this.changedAt !== null) this.retractions++;
      return this.change("low", now);
    }

    if (typical >= this.promoteMs) {
      this.goodWindows = 0;
      return null;
    }

    this.goodWindows++;
    if (this.goodWindows < this.promoteWindows || !resting) return null;
    return this.change("high", now);
  }

  private change(tier: QualityTier, now: number): QualityTier {
    this.current = tier;
    this.changedAt = now;
    this.goodWindows = 0;
    return tier;
  }

  private cooldownMs(): number {
    return Math.min(
      this.baseCooldownMs * 2 ** this.retractions,
      MAX_COOLDOWN_MS,
    );
  }
}

/**
 * The middle frame time, which is what a window is judged on.
 *
 * Not the mean: one garbage collection in sixty frames moves a mean enough to
 * change the verdict, and the question being asked is what a frame usually
 * costs rather than what sixty of them cost altogether.
 */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

const STORAGE_KEY = "sl.plots.quality";

/** Whether a string is one of the tiers. */
function isTier(value: unknown): value is QualityTier {
  return value === "high" || value === "low";
}

/**
 * The tier to open on, and whether the monitor is allowed to change it.
 *
 * A machine that was measured as slow last visit is slow again this visit, and
 * rediscovering that costs it a second of stutter every time - so the verdict
 * is remembered. `?quality=high`, `?quality=low` or `?quality=auto` in the URL
 * overrides both the memory and the monitor, which is what makes either picture
 * reproducible to look at and to screenshot.
 */
export function openingQuality(
  search = typeof window === "undefined" ? "" : window.location.search,
): {
  tier: QualityTier;
  automatic: boolean;
} {
  let asked: string | null = null;
  try {
    asked = new URLSearchParams(search).get("quality");
  } catch {
    // A malformed query string is not worth failing the board over.
  }

  if (isTier(asked)) return { tier: asked, automatic: false };
  if (asked === "auto") return { tier: "high", automatic: true };

  const remembered = readTier();
  return { tier: remembered ?? "high", automatic: true };
}

/**
 * Storage is read and written behind `try`, because it is not always there to
 * be used: Safari's private browsing, a blocked third-party context and a
 * full quota all throw rather than return nothing, and none of them is a
 * reason for the board not to draw.
 */
function readTier(): QualityTier | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isTier(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function rememberQuality(tier: QualityTier): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, tier);
  } catch {
    // See readTier.
  }
}
