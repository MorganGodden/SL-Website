<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useMediaQuery, useResizeObserver } from '@vueuse/core'
import PlayerPanel from '@/components/season1/playerPanel.vue'
import { PlotRenderer, type RenderSlot } from '@/plots/plotRenderer'
import { PlotBoard, type BoardState, type BoardStatus } from '@/plots/plotBoard'
import { resolvePlot } from '@/plots/plotLink'
import { plotsConfigured } from '@/plots/plotsClient'
import {
  ASSUMED_PLOT_WIDTH,
  SCROLL_DIRECTION,
  boardPitch,
  layoutGrid,
  pickStride,
  readyToLayOut,
  rescaleScroll,
  screenDeltaToWorld,
  widestPlot
} from '@/plots/boardLayout'
import {
  QUALITY_LEVELS,
  QualityMonitor,
  openingQuality,
  rememberQuality,
  type QualityTier
} from '@/plots/quality'
import type { DecodeSuccess } from '@/plots/decode.worker'
import type { LeaderboardEntry, PlayerRef } from '@/common/interfaces'
import { getMedalEmoji } from '@/common/utilities'

const props = defineProps<{
  /** Leaderboard rows, joined to columns on playerUuid. */
  rows: LeaderboardEntry[]
  /**
   * Whether something is covering the board.
   *
   * A covered board is still a board - it goes on drifting behind whatever is
   * over it - but it stops answering the pointer: nothing hovers, nothing is
   * dragged and nothing is picked up. A click on it asks for the cover to go.
   */
  covered?: boolean
}>()

const emit = defineEmits<{
  status: [BoardStatus]
  /** The plot that has taken the stage, or null when one is let go of. */
  focused: [{ uuid: string; name: string } | null]
  /** The board was clicked while something was covering it. */
  dismiss: []
  /** Escape was pressed and the board had no use for it. */
  escape: []
  /** Which players the board is actually drawing a plot for. */
  plots: [string[]]
  /** The focused player's collection log was asked for. */
  log: [{ uuid: string; name: string }]
  /** How far up from the bottom of the window the focused plot's card reaches, head and all, in CSS pixels. */
  dock: [number]
}>()

/**
 * Picking a plot is not only the board's to do: the leaderboard over it names
 * the same players, and a row there is a way of pointing at a plot.
 */
defineExpose({ focusPlayer })

/**
 * World units per second of automatic scrolling. A plot is twenty units across,
 * so the board moves by roughly one plot every fifteen seconds: enough that a
 * display left running keeps showing new builds, slow enough to read a name.
 */
const SCROLL_SPEED = 1.3
/** How long a manual scrub suspends the automatic scroll. */
const RESUME_AFTER_MS = 4000

/**
 * How long the board will sit with nothing arriving before it lays out whatever
 * it has.
 *
 * This is an idle window, not a deadline: every plot that arrives restarts it,
 * so a slow batch is waited out rather than cut off half-placed. It is only
 * reached when the board has stopped hearing anything and is still not live -
 * a server that goes quiet mid-batch, or scores that never load.
 */
const SETTLE_GRACE_MS = 1500
/**
 * How far a pointer must travel before a press counts as a drag.
 *
 * A press that never moves this far is a poke at the board, and should not be
 * treated as the visitor asking for room to look around.
 */
const DRAG_SLOP_PX = 6
/**
 * How long the pointer must rest on one plot before its card appears.
 *
 * Without it, sweeping across a board full of plots flickers a card per plot.
 * The wait runs again for every plot, so a card only ever belongs to a plot the
 * pointer actually settled on.
 */
const HOVER_DELAY_MS = 220
/** How far a hovered plot rises out of its shaft, in blocks. */
const HOVER_LIFT = 2
/**
 * Time constant of that rise. The plot moves most of the way within about two
 * of these and settles within four, so it reads as a lift rather than a jump
 * while still keeping up with a pointer sweeping across the board.
 */
const LIFT_TAU_MS = 52
/** Lift below which a plot is treated as back down and stops being animated. */
const LIFT_EPSILON = 0.01
/**
 * Time constant of a plot coming forward when it is clicked, and how close to
 * the end of that it has to get before it is called done.
 *
 * Slower than the hover lift: this one is a change of scene rather than a
 * flick of feedback, and the board fading out behind it has to keep up.
 */
const FOCUS_TAU_MS = 95
const FOCUS_EPSILON = 0.002
/**
 * Time constant of the board washing out behind a plot that has been picked.
 *
 * Slower than the camera's own, which is the whole point of having two: the
 * camera sets off first and the board only starts to go once it is clearly on
 * its way, so the move reads as going somewhere rather than as a light being
 * switched off. Slower on the way back as well, so the board comes back after
 * the camera has pulled out rather than before it.
 */
const VEIL_TAU_MS = 240
/**
 * Radians the view of a focused plot turns per pixel dragged.
 *
 * A drag across the width of a phone comes to most of a full turn, which is
 * enough to get round the back of a build without a second grab.
 */
const SPIN_PER_PIXEL = 0.011
/** Layers one notch of the wheel moves the cut by. */
const SLICE_PER_NOTCH = 1
/**
 * How far the view may be brought in or pushed back, as a factor of the framing
 * the board picks for itself.
 *
 * Deliberately a narrow band: the board is a field of plots at a set size, and
 * letting it be zoomed far in or far out turns it into either one plot or a
 * carpet of dots, neither of which is what it is for.
 */
const ZOOM_MIN = 0.82
const ZOOM_MAX = 1.3
/**
 * Zoom per pixel of wheel travel, eased so a mouse notch and a trackpad's
 * gentler stream of events both feel like the same gesture.
 */
const ZOOM_PER_PIXEL = 0.0012
/**
 * How far the board pulls back while something is covering it, and how quickly.
 *
 * Kept apart from the zoom the visitor sets: the two are multiplied, so the
 * board stands back from whatever is over it without forgetting how far in
 * they had brought it.
 */
const COVERED_ZOOM = 0.9
const COVER_TAU_MS = 110
/**
 * How far down the screen the leaderboard's folded bar reaches. A focused plot
 * keeps the same room clear above it as below, so it is kept clear of the bar
 * by whichever of the two is the taller: the bar, or the card under the plot.
 */
const BAR_CLEARANCE = 88

/**
 * A drawn copy of a plot, tagged with the lattice cell it sits in.
 *
 * The renderer only needs somewhere to put the geometry; the scene also needs
 * to recognise the cell again on the next frame, which the world position
 * cannot do because the scroll moves it.
 */
interface HoverSlot extends RenderSlot {
  key: string
}

interface ColumnRecord {
  playerUuid: string
  playerName: string
  plotIndex: number
  occupiedHeight: number
  surfaceLevel: number
  /** Footprint in blocks, as published. The lattice is sized from these. */
  sizeX: number
  sizeZ: number
  /** World y of layer 0, so a cut can be named by the height it stands at. */
  minY: number
}

/** The one plot under the pointer, and where to put its card. */
interface Label {
  name: string
  score: string | null
  rank: number | null
  medal: string | null
  x: number
  y: number
}

/** What the focused plot's own controls need to know about it. */
interface FocusState {
  uuid: string
  name: string
  score: string | null
  rank: number | null
  medal: string | null
  /** The plots either side of this one in board order, for stepping through. */
  prev: PlayerRef | null
  next: PlayerRef | null
  /** Layers currently drawn, from 1 to `layers`. */
  cut: number
  /** Layers the plot has anything in at all. */
  layers: number
  /** Layer index of the plot's grass, which the rail marks. */
  surface: number
  /** World y of the topmost layer still drawn. */
  worldY: number
}

const canvas = ref<HTMLCanvasElement | null>(null)
const message = ref<string | null>('Connecting...')
/**
 * Whether the board has been shown to the viewer yet.
 *
 * Nothing is drawn at all until the board has laid itself out - see `settled` -
 * so the first painted frame would otherwise snap a flat page into a complete
 * board, floor, shaft walls and every plot at once. The canvas is held
 * transparent until that frame is on screen and then faded up, so what comes in
 * is the finished board rather than the parts it is made of.
 */
const revealed = ref(false)
const hovered = shallowRef<Label | null>(null)
/** Non-null while a plot is on the stage, which is what puts its controls up. */
const focus = shallowRef<FocusState | null>(null)
/** Which gestures the card under a focused plot offers, and how it is laid out. */
const landscape = useMediaQuery('(orientation: landscape)')
/** The card under a focused plot, measured so the plot is framed clear of it. */
const cardBox = ref<HTMLElement | null>(null)

let renderer: PlotRenderer | null = null
let board: PlotBoard | null = null
let resizeObserver: ResizeObserver | null = null
let frameHandle: number | null = null

const columns = new Map<string, ColumnRecord>()
/** The player list in display order; the board repeats over it. */
let order: string[] = []
let plotWidth = ASSUMED_PLOT_WIDTH
let spacing = boardPitch(plotWidth)
/**
 * Quarter turns only keep a plot inside its shaft while its footprint is
 * square, which every plot published so far is. A rectangular one is turned by
 * half turns instead rather than left sticking out over the floor.
 */
let squarePlots = true
let tallest = 24
/**
 * Whether the board has laid itself out yet.
 *
 * Until it has, decoded plots are kept and their geometry handed to the
 * renderer, but no cell is assigned and the camera is not framed: `order` stays
 * empty, which is also what stops `frame` drawing. The board then appears laid
 * out rather than sorting itself in front of the viewer. Afterwards every
 * arrival is placed as it lands, which is what a live board should do.
 */
let settled = false
/** The last state heard from the poller: `live` is what settling waits on. */
let boardState: BoardState | null = null
let settleTimer: number | undefined

/** Where the board has drifted to, on both floor axes. */
const scroll = { x: 0, z: 0 }
/** Pointer position in CSS pixels relative to the canvas, or null when away. */
let pointer: { x: number; y: number } | null = null
/** The lattice cell the pointer is resting on, or null while it is over none. */
let hoverKey: string | null = null
/** When the pointer landed on that cell. */
let hoverSince = 0
/**
 * Cells that are part way out of their shafts, hovered or still settling back.
 *
 * Only cells actually off the ground are held, and each is dropped again once
 * it lands, so a cell that scrolls away mid-lift is not left behind here: the
 * board runs for hours and the lattice coordinates it is keyed by never repeat.
 */
const lifts: { key: string; height: number }[] = []
/** Last frame's drawn copies, so a tap can pick without waiting for a frame. */
let lastSlots: HoverSlot[] = []
/**
 * The cell holding the stage, kept until it has finished going back so that
 * letting a plot go is animated rather than a cut.
 */
let focusKey: string | null = null
/**
 * Cells held to the player they were holding when a plot was picked from them.
 *
 * The lattice is dealt out again whenever the board's order changes - more
 * plots arriving after a shared link has already put one on the stage, a new
 * plot published, a rank changing - and the cell would go on to hold somebody
 * else, under the name of the player who was picked. A pin outlasts the focus
 * until its cell is off screen, so a plot that has gone back to a cell now
 * dealt to someone else is not swapped for theirs in front of the visitor.
 */
const pins = new Map<string, string>()
/** 1 while the camera is going in to the focused plot, 0 while it comes out. */
let focusTarget = 0
let focusProgress = 0
/** The same journey, trailing behind: how far the board has washed out. */
let veilProgress = 0
/** How far the focused plot has been spun, in radians. */
let focusSpin = 0
/**
 * How far the view has been zoomed, shared by the board and the plot on it.
 *
 * One level rather than one each: the two views are a moment apart, and a plot
 * that jumped to a different zoom the instant it was picked up would read as
 * the board having moved rather than as the plot coming forward.
 */
let zoom = 1
/** How far the board has stood back for whatever is covering it, 0 to 1. */
let coverEase = 0
/** Pointers currently down, and the span between them while pinching. */
const contacts = new Map<number, { x: number; y: number }>()
let pinchSpan = 0
/**
 * The cut the focused plot is meshed at, and the one it should be meshed at.
 *
 * They differ while a re-mesh is in flight: the cut can be dragged through a
 * dozen layers in the time one of them is meshed, and only the layer it lands
 * on is worth drawing. Everything in between is skipped rather than queued.
 */
let sliceDrawn = 0
let sliceWanted = 0
let slicing = false
let lastFrameAt = 0
let manualUntil = 0
/** Frames actually drawn, which paces the work that runs on only some of them. */
let drawnFrames = 0
/**
 * Which picture to open on, and whether frame times are allowed to change it.
 *
 * Read once, before the renderer is built, because the tier decides how its
 * buffers are made rather than being applied to them afterwards.
 */
const opening = openingQuality()
const quality = new QualityMonitor({ tier: opening.tier })
/**
 * A tier the monitor has asked for and the board has not taken up yet.
 *
 * Swapping buffers underneath a plot on the stage would re-fit the shadow
 * camera and rebuild the ground in the middle of the one shot where the board
 * is most closely looked at, so a verdict reached during a focus waits for the
 * board to come back.
 */
let pendingTier: QualityTier | null = null
/**
 * Set whenever something changes that the last drawn frame does not show, so a
 * board sitting still is not redrawn sixty times a second for the whole event.
 */
let needsRender = true

/**
 * Display order: leaderboard rank first, then anyone with a plot but no
 * leaderboard row (a player who joined before scoring picked them up).
 */
function recomputeOrder(): void {
  const rankOf = new Map(props.rows.map((row) => [row.playerUuid, row.rank]))
  order = [...columns.keys()].sort((a, b) => {
    const ra = rankOf.get(a)
    const rb = rankOf.get(b)
    if (ra !== undefined && rb !== undefined) return ra - rb
    if (ra !== undefined) return -1
    if (rb !== undefined) return 1
    return (columns.get(a)?.plotIndex ?? 0) - (columns.get(b)?.plotIndex ?? 0)
  })
  // This is the board's answer to "whose plot can be pointed at": the
  // leaderboard over it lists players the board may have nothing to show for.
  emit('plots', order)
  // A shared link puts a plot on the stage as soon as it arrives, before the
  // rest of the board has, so its neighbours are worked out again as they do.
  if (focus.value) focus.value = { ...focus.value, ...neighbours(focus.value.uuid) }
  needsRender = true
}

function frame(now: number): void {
  frameHandle = requestAnimationFrame(frame)
  if (!renderer || order.length === 0) {
    quality.skip()
    return
  }

  const deltaMs = lastFrameAt === 0 ? 0 : Math.min(now - lastFrameAt, 100)
  lastFrameAt = now

  // The board always repeats, so it always has somewhere to scroll to. It does
  // not scroll at all while a plot is being looked at: the rest of the board
  // has faded out, and the plot on the stage is not going anywhere.
  const drifting = now > manualUntil && !holding()
  if (drifting) {
    // The drift runs along a world axis, which an isometric camera shows as a
    // screen diagonal. Scrubbing is free to leave that axis.
    scroll.x += (SCROLL_SPEED * SCROLL_DIRECTION.x * deltaMs) / 1000
    scroll.z += (SCROLL_SPEED * SCROLL_DIRECTION.z * deltaMs) / 1000
  } else if (!needsRender) {
    // A board with nothing to redraw is not a slow board: the gap across this
    // frame says nothing about how fast the machine is.
    quality.skip()
    return
  }
  needsRender = false
  drawnFrames++

  // Measured from the timestamps of frames that were drawn, which is what the
  // compositor paces: a frame the GPU cannot finish in time shows up here as
  // the next one arriving late.
  if (opening.automatic) {
    const verdict = quality.sample(now)
    if (verdict) pendingTier = verdict
  }

  // Blocks that have just been placed or broken are growing in or shrinking
  // away, which the board has to keep drawing until they have settled.
  if (renderer.settling) needsRender = true

  applyCover(deltaMs)
  renderer.setScroll(scroll.x, scroll.z)

  const cells = layoutGrid(order.length, spacing, scroll.x, scroll.z, renderer.viewExtent)

  const renderSlots: HoverSlot[] = []
  const inView = new Set<string>()
  for (const cell of cells) {
    const key = `${cell.gx}:${cell.gz}`
    inView.add(key)
    const uuid = pins.get(key) ?? order[cell.playerIndex]
    if (!columns.has(uuid)) continue
    renderSlots.push({
      uuid,
      x: cell.x,
      z: cell.z,
      turn: squarePlots ? cell.turn : cell.turn & 2,
      key
    })
  }
  for (const key of pins.keys()) if (key !== focusKey && !inView.has(key)) pins.delete(key)

  renderer.syncPlots(renderSlots)
  lastSlots = renderSlots
  // Picking first, then lifting: the pick decides what is hovered, and it has
  // to test the plots where they rest rather than where the lift has taken
  // them. The card is placed last of all, so it rides up with its plot.
  let picked: number | null = null
  if (props.covered) {
    // Nothing under a cover is hoverable, and a plot left lit under one would
    // stay lit for as long as it was there.
    clearHover()
  } else if (!holding()) {
    // On the simple picture the ray is cast every other frame. Picking walks
    // every drawn plot block by block, which the lattice multiplies, and a card
    // that follows its plot one frame late is not a card anybody can catch out.
    if (renderer.quality.pickEveryFrame || drawnFrames % 2 === 0) {
      picked = pickHover(renderSlots, now)
    }
  } else {
    // Nothing on the board behind the focused plot is hoverable, and the plot
    // itself is no longer where the ray would look for it.
    clearHover()
  }

  applyLifts(renderSlots, deltaMs)
  applyGlint(renderSlots)
  applyFocus(renderSlots, deltaMs)
  showCard(renderSlots, picked, now)
  renderer.renderNow()
  flushQuality()
  // Faded in from here rather than from `settle`, so the fade has a drawn board
  // to bring up instead of an empty canvas. See `revealed`.
  if (!revealed.value) revealed.value = true
}

/**
 * Eases every lifted cell towards where it belongs and hands the heights to the
 * renderer.
 *
 * Exponential easing rather than a fixed duration: a plot that is caught on the
 * way down turns around from wherever it had got to, which is what a pointer
 * sweeping back over a plot it has just left should look like.
 */
function applyLifts(slots: HoverSlot[], deltaMs: number): void {
  if (!renderer) return
  if (hoverKey !== null && !lifts.some((lift) => lift.key === hoverKey)) {
    lifts.push({ key: hoverKey, height: 0 })
  }
  if (lifts.length === 0) return

  const step = reduceMotion() ? 1 : 1 - Math.exp(-deltaMs / LIFT_TAU_MS)

  for (let i = lifts.length - 1; i >= 0; i--) {
    const lift = lifts[i]
    const target = lift.key === hoverKey ? HOVER_LIFT : 0
    lift.height += (target - lift.height) * step

    if (Math.abs(target - lift.height) < LIFT_EPSILON) {
      lift.height = target
      // Down and staying down: nothing left to animate or to raise.
      if (target === 0) lifts.splice(i, 1)
    }
  }

  // A board sitting still only redraws when something has changed. A plot off
  // the ground is either still moving or is glinting, and both need frames.
  if (lifts.length > 0) needsRender = true

  for (let i = 0; i < slots.length; i++) {
    const lift = lifts.find((entry) => entry.key === slots[i].key)
    if (lift) renderer.setLift(i, lift.height)
  }
}

/**
 * Puts the enchanted glint on the hovered plot, in step with its lift.
 *
 * Tying it to the lift rather than to the hover itself means it arrives and
 * leaves with the plot rather than snapping on under it.
 */
function applyGlint(slots: HoverSlot[]): void {
  if (!renderer) return

  // A plot on the stage has been picked already, and a glint on the board
  // behind it would only pull the eye back off it.
  const key = !holding() ? hoverKey : null
  const lift = key === null ? undefined : lifts.find((entry) => entry.key === key)
  if (!lift) {
    renderer.setGlint(null, 0)
    return
  }

  const index = slots.findIndex((slot) => slot.key === key)
  renderer.setGlint(index === -1 ? null : index, lift.height / HOVER_LIFT)
}

/**
 * Eases the camera in to the clicked plot, or back out to the board once it has
 * been let go, with the board washing out a beat behind it either way.
 */
function applyFocus(slots: HoverSlot[], deltaMs: number): void {
  if (!renderer || (focusKey === null && focusProgress === 0 && veilProgress === 0)) return

  const reduced = reduceMotion()
  const step = reduced ? 1 : 1 - Math.exp(-deltaMs / FOCUS_TAU_MS)
  const wash = reduced ? 1 : 1 - Math.exp(-deltaMs / VEIL_TAU_MS)
  focusProgress += (focusTarget - focusProgress) * step
  veilProgress += (focusTarget - veilProgress) * wash

  // The plot is only let go of once both have arrived: the wash is the one
  // still moving by then, and dropping the focus out from under it would take
  // the board back in a single frame.
  if (
    Math.abs(focusTarget - focusProgress) < FOCUS_EPSILON &&
    Math.abs(focusTarget - veilProgress) < FOCUS_EPSILON
  ) {
    focusProgress = focusTarget
    veilProgress = focusTarget
    // Back in its cell: the stage is free, and the board can drift again.
    if (focusTarget === 0) focusKey = null
  } else {
    needsRender = true
  }

  const index = focusKey === null ? -1 : slots.findIndex((slot) => slot.key === focusKey)
  renderer.setFocus(index === -1 ? null : index, focusProgress, veilProgress)
}

/**
 * Whether a plot is actually being held, as opposed to still going back.
 *
 * `focusKey` outlives a release: it is kept until the camera has pulled out and
 * the sky has faded, so that the way back can be animated at all. The board
 * itself has no reason to wait for that - the moment the plot is let go it is
 * the board again, and drags, hovers and clicks belong to it.
 */
function holding(): boolean {
  return focusTarget === 1
}

/** Takes the focused plot back to its cell, whole and the way round it was. */
function releaseFocus(): void {
  if (focusKey === null || focusTarget === 0) return
  focusTarget = 0
  focus.value = null
  focusSpin = 0
  sliceWanted = 0
  renderer?.setFocusSpin(0)
  renderer?.setFocusColumn(null)
  needsRender = true
  // Announced on the way out rather than on landing: whatever moved aside for
  // the plot can come back while it is still travelling.
  emit('focused', null)
}

/**
 * Cuts the focused plot off after `cut` layers.
 *
 * The plot is re-meshed rather than clipped, so that the cut comes back with a
 * surface on it. That is worker work, and only one is asked for at a time: a
 * cut dragged through twenty layers meshes the layer it started on, then the
 * one the visitor has arrived at by the time that comes back.
 */
function setSlice(cut: number): void {
  const column = focusedColumn()
  if (!column || !focus.value) return

  const clamped = Math.round(Math.min(Math.max(cut, 1), column.occupiedHeight))
  focus.value = { ...focus.value, cut: clamped, worldY: column.minY + clamped - 1 }
  sliceWanted = clamped
  void runSlice()
}

/** The record for whichever player is on the stage. */
function focusedColumn(): ColumnRecord | undefined {
  const uuid = focusKey === null ? undefined : pins.get(focusKey)
  return uuid === undefined ? undefined : columns.get(uuid)
}

async function runSlice(): Promise<void> {
  if (slicing) return
  const column = focusedColumn()
  if (!board || !renderer || !column || sliceWanted === sliceDrawn) return

  slicing = true
  try {
    while (sliceWanted !== sliceDrawn && focusKey !== null) {
      const wanted = sliceWanted
      // A plot cut at its own height is the plot, so the whole geometry it is
      // already sharing with the rest of the board is used rather than a
      // second copy of it.
      // Even going back to the whole plot goes through the worker, so that the
      // layers coming back fade in like every other move of the cut, and so
      // that the next move is compared against what is actually on screen.
      renderer.setFocusColumn(await board.slice(column.playerUuid, wanted, sliceDrawn))
      sliceDrawn = wanted
      needsRender = true
    }
  } catch (error) {
    // A plot can be dropped by the board while its slice is being meshed.
    console.warn('[plots] slice failed:', error)
  } finally {
    slicing = false
  }
}

/**
 * Brings the view in or pushes it back by a factor, within the band the board
 * allows.
 */
function zoomBy(factor: number): void {
  if (!renderer) return
  const next = Math.min(Math.max(zoom * factor, ZOOM_MIN), ZOOM_MAX)
  if (Math.abs(next - zoom) < 0.0005) return

  zoom = next
  pushZoom()
  needsRender = true
}

/** The zoom the visitor set, less however far the board has stood back. */
function pushZoom(): void {
  renderer?.setZoom(zoom * (1 - coverEase * (1 - COVERED_ZOOM)))
}

/**
 * Eases the board back while something covers it, and forward again when it
 * goes: a panel arriving over a board that does not move reads as a sticker on
 * the screen rather than as something in front of it.
 */
function applyCover(deltaMs: number): void {
  const target = props.covered ? 1 : 0
  if (coverEase === target) return

  const step = reduceMotion() ? 1 : 1 - Math.exp(-deltaMs / COVER_TAU_MS)
  coverEase += (target - coverEase) * step
  if (Math.abs(target - coverEase) < 0.002) coverEase = target
  else needsRender = true

  pushZoom()
}

/**
 * Takes up a tier the monitor asked for, once the board can stand the change.
 *
 * Held back while a plot is on the stage or on its way there: the switch
 * rebuilds the scene buffer and re-fits the shadow camera, and the one moment
 * the board is studied closely is the wrong one to do that in. It is let
 * through while something covers the board, which is the best moment of all,
 * because a focus is released whenever a cover arrives.
 */
function flushQuality(): void {
  if (!renderer || pendingTier === null) return
  if (focusProgress !== 0 || veilProgress !== 0) return

  const tier = pendingTier
  pendingTier = null
  renderer.setQuality(QUALITY_LEVELS[tier])
  rememberQuality(tier)
  needsRender = true
}

/** The span between the two fingers of a pinch. */
function span(): number {
  const [first, second] = [...contacts.values()]
  if (!first || !second) return 0
  return Math.hypot(first.x - second.x, first.y - second.y)
}

/** Whether the visitor has asked for less movement. */
function reduceMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * Finds the plot under the pointer, if any, and returns which drawn copy it is.
 *
 * Picking runs per frame rather than per pointer event because the board moves
 * underneath a still cursor.
 */
function pickHover(slots: HoverSlot[], now: number): number | null {
  if (!renderer || !pointer) {
    clearHover()
    return null
  }

  const index = renderer.pickSlot(pointer.x, pointer.y)
  const slot = index === null ? null : slots[index]
  if (index === null || !slot || !columns.has(slot.uuid)) {
    clearHover()
    return null
  }

  // Restarting on the cell rather than on the player: the same player is drawn
  // at many places on a repeating lattice, and moving between two copies of
  // them is still moving between two plots.
  if (slot.key !== hoverKey) {
    hoverKey = slot.key
    hoverSince = now
    // The card that was up belongs to the plot just left, so it goes now and
    // fades out while the new one is waiting its turn.
    hovered.value = null
  }

  return index
}

/**
 * Names and scores belong to whichever plot the pointer is over.
 *
 * The lattice fills the screen with plots, and a card on every one of them
 * buries the builds they are meant to identify. The plot itself rises straight
 * away; only the card is held back, so the board still answers the pointer
 * during the wait.
 */
function showCard(slots: HoverSlot[], index: number | null, now: number): void {
  if (!renderer || index === null) return

  const slot = slots[index]
  const column = columns.get(slot.uuid)
  if (!column) return

  if (now - hoverSince < HOVER_DELAY_MS) {
    // A board sitting still renders only when something changed, so the frame
    // that is meant to reveal the card has to be asked for.
    needsRender = true
    return
  }

  const projected = renderer.projectSlot(index)
  if (!projected) {
    clearHover()
    return
  }

  const entry = props.rows.find((row) => row.playerUuid === slot.uuid)
  hovered.value = {
    // The leaderboard name wins when there is one; the payload name is
    // captured at publish time and may be stale.
    name: entry?.playerName ?? column.playerName,
    score: entry ? entry.score.toLocaleString() : null,
    rank: entry?.rank ?? null,
    medal: entry ? getMedalEmoji(entry.rank) : null,
    x: projected.x,
    y: projected.y
  }
}

function clearHover(): void {
  hoverKey = null
  hoverSince = 0
  hovered.value = null
}

/**
 * Re-sizes the lattice to the plots actually on the board.
 *
 * Plot size is a server setting and is published per plot, so this is driven by
 * the widest one decoded rather than by any constant here. It runs on every
 * mesh because a wider plot can arrive at any time - a board that is all one
 * size settles on the first one and never moves again.
 */
function resizeLattice(): void {
  if (!renderer) return

  const plots = [...columns.values()]
  const width = widestPlot(plots)
  const pitch = boardPitch(width)
  if (width === plotWidth && pitch === spacing) return

  // Hold the board still: the scroll names a cell, and the cell just changed
  // size underneath it.
  scroll.x = rescaleScroll(scroll.x, spacing, pitch)
  scroll.z = rescaleScroll(scroll.z, spacing, pitch)

  plotWidth = width
  spacing = pitch
  squarePlots = plots.every((plot) => plot.sizeX === plot.sizeZ)
  renderer.setGrid(spacing, plotWidth)
}

function onMesh(mesh: DecodeSuccess): void {
  if (!renderer) return
  needsRender = true

  columns.set(mesh.playerUuid, {
    playerUuid: mesh.playerUuid,
    playerName: mesh.playerName,
    plotIndex: mesh.plotIndex,
    occupiedHeight: mesh.occupiedHeight,
    surfaceLevel: mesh.surfaceLevel,
    minY: mesh.minY,
    sizeX: mesh.sizeX,
    sizeZ: mesh.sizeZ
  })

  resizeLattice()

  // setColumn disposes the previous geometry for this player.
  renderer.setColumn(mesh.playerUuid, mesh)

  // Before the board has settled the plot is held, not placed: see `settled`.
  if (!settled) {
    touchSettleGrace()
    settle()
    return
  }

  reframe()
  recomputeOrder()
  message.value = null
}

/**
 * Sets the floor under the plots and frames the camera over them.
 *
 * The floor is flush with the plots' grass layer, so the columns descend into
 * it. Taken from the median across plots so one player's terracing does not
 * tilt the whole board.
 *
 * Re-framed from the current plots rather than from a high-water mark, so the
 * view tightens again if the tallest build is razed - and not only when
 * something gets taller, because the framing depends on the floor level, which
 * is not known until a plot has been decoded.
 */
function reframe(): void {
  if (!renderer) return

  const surfaces = [...columns.values()].map((c) => c.surfaceLevel).sort((a, b) => a - b)
  if (surfaces.length) {
    renderer.setFloorLevel(surfaces[Math.floor(surfaces.length / 2)])
  }

  const heights = [...columns.values()].map((c) => c.occupiedHeight)
  tallest = Math.max(...heights, renderer.floorLevel + 4)
  renderer.frame(tallest)
}

/**
 * Lays the board out, once the plots the server promised have arrived.
 *
 * `force` is the grace timer giving up on the ones that have not: whatever is
 * in hand by then is the board, and anything later is placed as it lands.
 */
function settle(force = false): void {
  if (settled) return

  // See `readyToLayOut` for what this waits on, and why the plot count on the
  // status is not it.
  if (!force && !readyToLayOut(boardState, props.rows.length > 0)) return

  settled = true
  clearSettleGrace()
  reframe()
  // Cells are assigned here, for every plot in hand, in one pass.
  recomputeOrder()
  if (columns.size > 0) message.value = null
  needsRender = true
}

/**
 * Restarts the idle window. Called whenever the board hears anything, so the
 * wait only runs out once it has gone quiet.
 */
function touchSettleGrace(): void {
  if (settled) return
  clearSettleGrace()
  settleTimer = window.setTimeout(() => {
    settleTimer = undefined
    // Gone quiet and still not live: show what arrived rather than nothing.
    settle(true)
  }, SETTLE_GRACE_MS)
}

function clearSettleGrace(): void {
  if (settleTimer === undefined) return
  clearTimeout(settleTimer)
  settleTimer = undefined
}

function onRemoved(uuid: string): void {
  needsRender = true
  // A plot that is no longer published has nothing left to stand on the stage.
  if (focus.value?.uuid === uuid) releaseFocus()
  for (const [key, pinned] of pins) if (pinned === uuid) pins.delete(key)
  renderer?.removeColumn(uuid)
  columns.delete(uuid)
  // Unsettled, this is one fewer plot to wait for rather than a board to redraw.
  if (settled) recomputeOrder()
  else settle()
}

function onStatus(status: BoardStatus): void {
  emit('status', status)
  // `live` is what settling waits on, and any status at all keeps the idle
  // window open: a poller still talking has not gone quiet.
  boardState = status.state
  touchSettleGrace()
  settle()
  if (columns.size === 0) {
    message.value =
      status.state === 'stale'
        ? 'Waiting for the server...'
        : status.plotCount === 0 && status.state === 'live'
          ? 'No plots published yet'
          : 'Connecting...'
  } else {
    message.value = null
  }
}

/**
 * Manual scrubbing suspends the automatic scroll briefly.
 *
 * Both floor axes move, so the board can be pushed anywhere on the lattice
 * rather than only back and forth along the drift.
 */
function scrub(dxPixels: number, dyPixels: number): void {
  if (!renderer) return
  // Negated: the board moves with the gesture, so the world slides the other
  // way underneath it.
  const delta = screenDeltaToWorld(-dxPixels, -dyPixels, renderer.unitsPerPixel)
  scroll.x += delta.x
  scroll.z += delta.z
  manualUntil = performance.now() + RESUME_AFTER_MS
  needsRender = true
}

/**
 * Whether Ctrl (or Cmd) is actually being held down.
 *
 * A pinch on a trackpad arrives as a wheel event with `ctrlKey` set, just as
 * Ctrl and the wheel together do, and the two ask for different things: the
 * pinch is a zoom, and Ctrl with the wheel is the slice. Only the real key
 * sends key events of its own, so that is what tells them apart.
 */
let ctrlHeld = false

function onModifiers(event: KeyboardEvent): void {
  ctrlHeld = event.ctrlKey || event.metaKey
}

/** A key let go of while the window was elsewhere never sends its keyup here. */
function onBlur(): void {
  ctrlHeld = false
}

/**
 * The wheel zooms, the board and a plot on it alike, and Ctrl with the wheel
 * takes a focused plot's cut up and down. It does not move the board: that is
 * done by dragging it.
 */
function onWheel(event: WheelEvent): void {
  // Always the board's: the page never scrolls, and Ctrl with the wheel would
  // otherwise zoom the whole page.
  event.preventDefault()
  if (props.covered) return

  if (focus.value && ctrlHeld && (event.ctrlKey || event.metaKey)) {
    setSlice(focus.value.cut - Math.sign(event.deltaY) * SLICE_PER_NOTCH)
    return
  }

  // Firefox can count a mouse's notches in lines, or even pages, rather than
  // pixels; left as they are, a notch would barely zoom at all.
  const pixels = event.deltaY * [1, 16, window.innerHeight][event.deltaMode]
  zoomBy(Math.exp(-pixels * ZOOM_PER_PIXEL))
}

/** Pointer position relative to the canvas, which the card is placed against. */
function trackPointer(event: PointerEvent): void {
  const bounds = canvas.value?.getBoundingClientRect()
  if (!bounds) return
  pointer = { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
  needsRender = true
}

let dragging = false
let dragX = 0
let dragY = 0
/** Distance travelled since the press, which tells a drag from a click. */
let dragDistance = 0
function onPointerDown(event: PointerEvent): void {
  if (props.covered) return
  contacts.set(event.pointerId, { x: event.clientX, y: event.clientY })
  if (contacts.size > 1) {
    // A second finger turns the gesture into a pinch: whatever the first one
    // had started doing stops there rather than being dragged along with it.
    dragging = false
    pinchSpan = span()
    return
  }

  dragging = true
  dragX = event.clientX
  dragY = event.clientY
  dragDistance = 0
  trackPointer(event)
  ;(event.target as Element).setPointerCapture?.(event.pointerId)
}
function onPointerMove(event: PointerEvent): void {
  if (props.covered) return
  if (contacts.has(event.pointerId)) {
    contacts.set(event.pointerId, { x: event.clientX, y: event.clientY })
  }

  if (contacts.size > 1) {
    const reach = span()
    if (pinchSpan > 0 && reach > 0) zoomBy(reach / pinchSpan)
    pinchSpan = reach
    return
  }

  trackPointer(event)
  if (!dragging) return

  const dx = event.clientX - dragX
  const dy = event.clientY - dragY
  dragX = event.clientX
  dragY = event.clientY
  dragDistance += Math.hypot(dx, dy)

  if (holding()) {
    // The board is frozen behind the focused plot, so a drag turns the view of
    // it instead of scrubbing what is no longer moving.
    //
    // Subtracted, because what actually moves is the camera: dragging right
    // swings it left around the plot, which is what carries the plot's right
    // side towards the viewer - the plot follows the hand rather than fleeing
    // it, the way turning something on a table does.
    focusSpin -= dx * SPIN_PER_PIXEL
    renderer?.setFocusSpin(focusSpin)
    needsRender = true
    return
  }

  scrub(dx, dy)
}
/**
 * A press that never became a drag is a click, and a click is a choice of plot.
 *
 * Any click while a plot is on the stage puts it back, wherever it lands: there
 * is nothing else on a faded board to click on.
 */
function onPointerUp(event: PointerEvent): void {
  // The one thing a covered board answers: a click asks for the cover to go.
  if (props.covered) {
    emit('dismiss')
    return
  }

  contacts.delete(event.pointerId)
  pinchSpan = 0

  const clicked = dragging && dragDistance <= DRAG_SLOP_PX
  dragging = false
  if (!clicked) return

  if (holding()) {
    releaseFocus()
    return
  }

  // A click on bare floor picks nothing and is left alone.
  const slot = slotUnderPointer()
  if (!slot) return
  takeFocus(slot.key, slot.uuid)
}

/**
 * Every player the board can show, by uuid and by whichever names they answer
 * to - the leaderboard's and the one captured with the plot.
 */
function boardPlayers(): { uuid: string; name: string }[] {
  return order.flatMap((uuid) => {
    const names = [
      props.rows.find((row) => row.playerUuid === uuid)?.playerName,
      columns.get(uuid)?.playerName
    ]
    return names.filter((name): name is string => !!name).map((name) => ({ uuid, name }))
  })
}

/**
 * Puts a named player's plot on the stage, the way clicking it would. The
 * player is named by uuid or by name, since a shared link carries a name.
 *
 * The lattice draws every player at many cells, so the copy nearest the middle
 * of the screen is the one brought forward. A board with more plots than the
 * view holds may not be drawing them anywhere, in which case the cell holding
 * them is brought to the middle first.
 *
 * Answers whether the board had that player at all: a link can name a plot
 * that has not been published yet, or one the board has since dropped.
 */
function focusPlayer(idOrName: string): boolean {
  const uuid = resolvePlot(idOrName, boardPlayers())
  const index = uuid === null ? -1 : order.indexOf(uuid)
  if (uuid === null || index === -1 || spacing <= 0) return false
  // Asking for a second plot while one is up is a change of mind, not a
  // dismissal: the one on the stage goes back and the new one comes forward.
  if (focusKey !== null) releaseFocus()

  const drawn = lastSlots.filter((entry) => entry.uuid === uuid)
  if (drawn.length) {
    const nearest = drawn.reduce((a, b) =>
      Math.hypot(a.x, a.z) <= Math.hypot(b.x, b.z) ? a : b
    )
    takeFocus(nearest.key, uuid)
    return true
  }

  // The row the board is already on is kept and the column solved for, so it
  // travels the short way to the nearest cell holding this player rather than
  // back to the lattice origin.
  const count = order.length
  const gz = Math.round(scroll.z / spacing)
  const here = Math.round(scroll.x / spacing)
  const wanted = (((index - gz * pickStride(count)) % count) + count) % count
  let step = (((wanted - here) % count) + count) % count
  if (step * 2 > count) step -= count
  const gx = here + step

  scroll.x = gx * spacing
  scroll.z = gz * spacing
  manualUntil = performance.now() + RESUME_AFTER_MS
  needsRender = true
  // The cell is not drawn until the next frame; the stage is keyed by the cell
  // rather than by that frame's slot, so it finds it when it is.
  takeFocus(`${gx}:${gz}`, uuid)
  return true
}

/** Puts a plot on the stage, facing as it stood and cut at nothing. */
function takeFocus(key: string, uuid: string): void {
  const column = columns.get(uuid)
  if (!column) return

  focusKey = key
  pins.set(key, uuid)
  focusTarget = 1
  focusSpin = 0
  renderer?.setFocusSpin(0)

  sliceDrawn = column.occupiedHeight
  sliceWanted = sliceDrawn
  // The leaderboard name wins over the one captured at publish time, the same
  // way the hover card picks one: a payload's name can be stale, or a bare uuid.
  const entry = props.rows.find((row) => row.playerUuid === uuid)
  focus.value = {
    uuid,
    name: entry?.playerName ?? column.playerName,
    score: entry ? entry.score.toLocaleString() : null,
    rank: entry?.rank ?? null,
    medal: entry ? getMedalEmoji(entry.rank) : null,
    ...neighbours(uuid),
    cut: sliceDrawn,
    layers: column.occupiedHeight,
    surface: column.surfaceLevel,
    worldY: column.minY + sliceDrawn - 1
  }

  needsRender = true
  emit('focused', { uuid, name: focus.value.name })
}

/** The plots either side of a player's in board order. */
function neighbours(uuid: string): { prev: PlayerRef | null; next: PlayerRef | null } {
  const at = order.indexOf(uuid)
  // A plot the board has since dropped has no place in the order to step from.
  if (at === -1) return { prev: null, next: null }
  return { prev: playerRef(order[at - 1]), next: playerRef(order[at + 1]) }
}

/** A player on the board, by the name and rank the leaderboard gives them. */
function playerRef(uuid: string | undefined): PlayerRef | null {
  if (uuid === undefined) return null
  const entry = props.rows.find((row) => row.playerUuid === uuid)
  return {
    uuid,
    name: entry?.playerName ?? columns.get(uuid)?.playerName ?? uuid,
    rank: entry?.rank ?? null
  }
}

/**
 * Tells the renderer how much room the card takes along the bottom, which the
 * plot keeps clear of - and the same again at the top, since it stays in the
 * middle of the window. The card's height only changes with the screen.
 */
function measureControls(): void {
  const card = cardBox.value
  if (!card) return
  renderer?.setFocusReserve({ x: 0, y: Math.max(card.offsetHeight, BAR_CLEARANCE) })
  needsRender = true
  // The owner's head stands up past the card's top edge, by however far the bust
  // reaches above the dock. Offsets rather than boxes: they ignore the arrival's
  // transform, so the reach is the card's at rest even mid-transition.
  const bust = card.querySelector<HTMLElement>('.bust')
  emit('dock', card.offsetHeight - Math.min(0, bust?.offsetTop ?? 0))
}

useResizeObserver(cardBox, measureControls)
watch(landscape, measureControls, { flush: 'post' })

/**
 * The drawn copy under the pointer, picked on the spot if hovering has not
 * already
 * answered that.
 *
 * A tap has no hover before it: the press is the first the board hears of where
 * the finger is, and waiting for the next frame to find out would lose taps
 * shorter than one.
 */
function slotUnderPointer(): HoverSlot | null {
  if (hoverKey !== null) return lastSlots.find((slot) => slot.key === hoverKey) ?? null
  if (!renderer || !pointer) return null
  const index = renderer.pickSlot(pointer.x, pointer.y)
  return index === null ? null : (lastSlots[index] ?? null)
}

/**
 * Escape lets the plot go, and the zoom keys work the board, for anyone not
 * reaching for the pointer.
 */
function onKeyDown(event: KeyboardEvent): void {
  onModifiers(event)
  if (event.key === 'Escape') {
    // A plot on the stage has first claim on it; with none up, Escape belongs
    // to whatever is covering the board.
    if (focusKey !== null) releaseFocus()
    else emit('escape')
    return
  }

  if (props.covered) return
  if (event.key === '+' || event.key === '=') zoomBy(1 + ZOOM_PER_PIXEL * 60)
  if (event.key === '-' || event.key === '_') zoomBy(1 - ZOOM_PER_PIXEL * 60)
}
function onPointerLeave(event?: PointerEvent): void {
  if (event) contacts.delete(event.pointerId)
  else contacts.clear()
  pinchSpan = 0
  dragging = false
  pointer = null
  clearHover()
  needsRender = true
}

/** An all-day display should not render while nobody is looking at it. */
function onVisibilityChange(): void {
  if (document.hidden) {
    if (frameHandle !== null) cancelAnimationFrame(frameHandle)
    frameHandle = null
  } else if (frameHandle === null) {
    lastFrameAt = 0
    needsRender = true
    quality.skip()
    frameHandle = requestAnimationFrame(frame)
  }
}

/**
 * Something covering the board puts back whatever was on the stage.
 *
 * Opening the leaderboard over a focused plot would otherwise leave the plot
 * standing on its backdrop behind the panel, with the board it came from
 * nowhere to be seen.
 */
watch(
  () => props.covered,
  (covered) => {
    if (covered) releaseFocus()
    // The board has to keep drawing while it stands back or comes forward.
    needsRender = true
  }
)

watch(
  () => props.rows,
  () => {
    needsRender = true
    // Ranks are what the order is built from, so before the board has settled
    // their arrival is a reason to check whether it can, not to lay it out.
    if (settled) recomputeOrder()
    else settle()
  },
  { deep: false }
)

onMounted(() => {
  if (!canvas.value) return

  renderer = new PlotRenderer(canvas.value, opening.tier)
  renderer.setGrid(spacing, plotWidth)
  renderer.frame(tallest)

  resizeObserver = new ResizeObserver(() => {
    needsRender = true
    renderer?.resize()
  })
  resizeObserver.observe(canvas.value)

  if (!plotsConfigured()) {
    message.value = 'VITE_PLOTS_API_URL is not set'
    return
  }

  // A handle for checking GPU bookkeeping from the console during development;
  // the board runs for hours at a time and a geometry leak is invisible until
  // the tab dies.
  if (import.meta.env.DEV) {
    ;(window as unknown as Record<string, unknown>).__plotRenderer = renderer
  }

  board = new PlotBoard({ onMesh, onRemoved, onStatus })
  board.start()

  document.addEventListener('visibilitychange', onVisibilityChange)
  document.addEventListener('keydown', onKeyDown)
  document.addEventListener('keyup', onModifiers)
  window.addEventListener('blur', onBlur)
  frameHandle = requestAnimationFrame(frame)
})

onBeforeUnmount(() => {
  clearSettleGrace()
  document.removeEventListener('visibilitychange', onVisibilityChange)
  document.removeEventListener('keydown', onKeyDown)
  document.removeEventListener('keyup', onModifiers)
  window.removeEventListener('blur', onBlur)
  if (frameHandle !== null) cancelAnimationFrame(frameHandle)
  frameHandle = null
  resizeObserver?.disconnect()
  resizeObserver = null
  // Both own resources the garbage collector will not reclaim on its own.
  board?.stop()
  board = null
  renderer?.dispose()
  renderer = null
})
</script>

<template>
  <div
    class="absolute inset-0 touch-none"
    @wheel="onWheel"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerLeave"
    @pointerleave="onPointerLeave"
  >
    <canvas
      ref="canvas"
      class="board-canvas block h-full w-full"
      :class="{ 'board-canvas--in': revealed }"
    />

    <!-- The hovered plot's card, at that plot's top projected into screen space -->
    <div class="pointer-events-none absolute inset-0 overflow-hidden">
      <Transition name="plot-card">
        <div
          v-if="hovered"
          data-plot-label
          class="absolute -translate-x-1/2 -translate-y-full whitespace-nowrap text-center"
          :style="{ left: hovered.x + 'px', top: hovered.y + 'px' }"
        >
          <div
            class="rounded-md bg-white/75 px-2 py-1 text-xs shadow-sm ring-1 ring-black/5 backdrop-blur-sm"
          >
            <span v-if="hovered.medal" class="mr-0.5">{{ hovered.medal }}</span>
            <span v-else-if="hovered.rank" class="mr-1 text-slate-400">#{{ hovered.rank }}</span>
            <span class="font-semibold text-slate-700">{{ hovered.name }}</span>
            <span v-if="hovered.score" class="ml-1.5 text-slate-500">{{ hovered.score }}</span>
            <span v-else class="ml-1.5 italic text-slate-400">unranked</span>
          </div>
        </div>
      </Transition>
    </div>

    <!--
      The focused plot's card, pinned along the bottom in the same glass as the
      leaderboard. The board behind has washed out to sky by the time it is up.
      It comes down out of the plot as it arrives and goes back up into it as
      it leaves.

      Nothing done on it reaches the board: a click there is not a click to go
      back, and turning the skin is not spinning the plot. The wheel still
      zooms, and slices with Ctrl held, as it does anywhere over a focused plot.
    -->
    <Transition name="focus-ui" :duration="{ enter: 220, leave: 160 }">
      <div
        v-if="focus && !covered"
        ref="cardBox"
        class="dock pointer-events-none absolute inset-x-0 bottom-0 flex justify-center px-4 pb-6"
        @pointerdown.stop
        @pointerup.stop
        @pointermove.stop
      >
        <PlayerPanel
          class="pointer-events-auto"
          :uuid="focus.uuid"
          :name="focus.name"
          :score="focus.score"
          :rank="focus.rank"
          :medal="focus.medal"
          :prev="focus.prev"
          :next="focus.next"
          :slice="focus"
          :landscape="landscape"
          @step="focusPlayer"
          @slice="setSlice"
          @back="releaseFocus"
          @log="emit('log', { uuid: focus.uuid, name: focus.name })"
        />
      </div>
    </Transition>

    <p
      v-if="message"
      class="pointer-events-none absolute inset-x-0 bottom-16 text-center text-sm font-semibold text-slate-400"
    >
      {{ message }}
    </p>

    <!--
      The block textures are someone else's work and are used on their terms.
      Kept quiet, but on the board rather than buried in a credits page.
    -->
    <p class="pointer-events-none absolute bottom-1 right-2 text-[10px] text-slate-400/70">
      Textures: Pixel Perfection by XSSheep &amp; Nova_Wostra
    </p>
  </div>
</template>

<style scoped>
/*
 * The board comes in as one piece.
 *
 * It is drawn only once it has laid itself out, so the first frame is the whole
 * board at once - floor, the shaft walls cut through it and every plot standing
 * in them. Arriving on a flat page that reads as a snap, with the floor and the
 * empty plot outlines registering before the plots in them do. Fading the
 * canvas up instead means the board is read as one thing coming into view.
 *
 * Slower than the plot card's fade, because this is the page arriving rather
 * than a label on one plot, and eased out so it is most of the way in early and
 * settles the rest.
 */
.board-canvas {
  opacity: 0;
  transition: opacity 420ms ease-out;
}

.board-canvas--in {
  opacity: 1;
}

/*
 * The card is already held back for a moment, so it should arrive softly
 * rather than snap into place. It leaves faster than it arrives: a card that
 * lingers is labelling a plot the pointer has already left, and the one for the
 * new plot is waiting behind it.
 */
.plot-card-enter-active {
  transition: opacity 110ms ease-out;
}

.plot-card-leave-active {
  transition: opacity 90ms ease-in;
}

.plot-card-enter-from,
.plot-card-leave-to {
  opacity: 0;
}

/*
 * Out of the plot on the way in, back into it on the way out: the card starts
 * a little way up towards the plot, slightly small, and settles down into
 * place. Leaving is quicker - the plot is already going back.
 */
.dock {
  transition:
    opacity 220ms cubic-bezier(0.23, 1, 0.32, 1),
    transform 220ms cubic-bezier(0.23, 1, 0.32, 1);
}

.focus-ui-leave-active.dock {
  transition-duration: 160ms;
}

/* Closer to the edge on a phone on its side, where every pixel of height counts. */
@media (orientation: landscape) and (max-height: 480px) {
  .dock {
    padding-bottom: 1.125rem;
  }
}

.focus-ui-enter-from.dock,
.focus-ui-leave-to.dock {
  opacity: 0;
  transform: translateY(-0.75rem) scale(0.97);
}

/* Fewer and gentler, not none: the card still fades, it just doesn't travel. */
@media (prefers-reduced-motion: reduce) {
  .plot-card-enter-active,
  .plot-card-leave-active {
    transition: none;
  }

  .dock {
    transition: opacity 150ms ease;
  }

  .board-canvas {
    transition-duration: 200ms;
  }

  .focus-ui-enter-from.dock,
  .focus-ui-leave-to.dock {
    transform: none;
  }
}
</style>
