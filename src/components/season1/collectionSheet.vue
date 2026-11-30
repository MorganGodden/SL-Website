<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  fetchCollection,
  type CollectionDocument,
  type CollectionItem
} from '@/plots/collectionClient'
import { iconStyle, itemIcon } from '@/plots/itemIcons'
import { getHeadUrl } from '@/helpers/playerHelper'
import { getMedalEmoji } from '@/common/utilities'

/**
 * One player's Collection Log: a sheet of glass over the board, opened from
 * their card. Everything there is to collect, by name, with what they have
 * logged in colour and the rest faded, and the top tier edged in its colour.
 *
 * It takes the keyboard while it is up. Escape closes it, and nothing typed
 * into its search reaches the board behind, whose own keys would zoom it.
 */
const props = defineProps<{
  uuid: string
  name: string
  /** How far up from the bottom of the window the player's card reaches, which the sheet keeps clear of. */
  below: number
}>()
const emit = defineEmits<{ close: [] }>()

/** Icons are drawn at this size, in CSS pixels: one and a half texels each. */
const ICON = 24
const LATEST = 8
/** Placeholder tiles while the log is on its way: about two rows of a wide sheet. */
const SKELETON_TILES = 36
/**
 * How often the log is fetched again while it is open, in milliseconds. The
 * same half-minute the leaderboard behind it uses, so the two agree about how
 * stale what is on screen can be.
 */
const REFRESH_MS = 30_000
/** How long a pointer rests on an item before it says what it is, and the fade either way. */
const HINT_DELAY_MS = 140
/** The gap between an item and the card describing it, in pixels. */
const HINT_OFFSET = 8

const log = ref<CollectionDocument | null>(null)
const state = ref<'loading' | 'ready' | 'failed' | 'unknown'>('loading')
/** The only tier shown, or null for all. */
const tierShown = ref<string | null>(null)
const missingOnly = ref(false)
const search = ref('')
const closeButton = ref<HTMLButtonElement | null>(null)

/** When the server last answered, and when it will be asked again. */
const checkedAt = ref<number | null>(null)
const nextAt = ref(Date.now() + REFRESH_MS)
/** A check that is not the first: what is on screen stays up while it runs. */
const rechecking = ref(false)
/** The last check failed, with a log already on screen to keep showing. */
const stale = ref(false)
/** Ticks once a second so the two times below count on their own. */
const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null
let timer: ReturnType<typeof setTimeout> | null = null

async function load(again = false): Promise<void> {
  if (timer !== null) clearTimeout(timer)
  if (again) rechecking.value = true
  else state.value = 'loading'
  try {
    log.value = await fetchCollection(props.uuid)
    state.value = log.value ? 'ready' : 'unknown'
    checkedAt.value = Date.now()
    stale.value = false
  } catch (error) {
    console.warn('[collection] could not load:', error)
    stale.value = true
    // A later check that fails keeps the log that is already up: a blip in the
    // connection should not empty the sheet. Only a first one has nothing to keep.
    if (!log.value) state.value = 'failed'
  } finally {
    rechecking.value = false
    nextAt.value = Date.now() + REFRESH_MS
    timer = setTimeout(() => void load(true), REFRESH_MS)
  }
}
void load()

/** Whole seconds between two times, never negative. */
function secondsBetween(from: number, to: number): number {
  return Math.max(0, Math.round((to - from) / 1000))
}

function spell(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m`
}

/** How long ago the server last answered. */
const since = computed(() => {
  if (checkedAt.value === null) return null
  return secondsBetween(checkedAt.value, now.value)
})

/** How long until it is asked again. */
const until = computed(() => secondsBetween(now.value, nextAt.value))

const checkedLabel = computed(() => {
  if (rechecking.value) return 'Checking now'
  const ago = since.value
  const ahead = `next in ${spell(until.value)}`
  if (ago === null) return stale.value ? `Could not check · ${ahead}` : 'Checking now'
  const last = ago < 5 ? 'Checked just now' : `Checked ${spell(ago)} ago`
  return stale.value ? `${last} · could not reach · ${ahead}` : `${last} · ${ahead}`
})

/** `diamond_sword` -> `Diamond Sword`. */
function itemName(id: string): string {
  return id
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

function titled(tier: string): string {
  return tier.charAt(0).toUpperCase() + tier.slice(1)
}

function points(value: number): string {
  return `${value} pt${value === 1 ? '' : 's'}`
}

const pointsOf = computed(() => new Map(log.value?.tiers.map((tier) => [tier.name, tier.points])))
/** The tier worth the most, which gets an edge. */
const topTier = computed(() => {
  const tiers = log.value?.tiers ?? []
  return tiers.length > 0 ? tiers[tiers.length - 1].name : null
})

/**
 * Minecraft's rarity colours, lowest first - common, uncommon, rare, epic -
 * with common in slate, since the game's white would vanish on the glass.
 */
const RARITY_BARS = ['bg-slate-400', 'bg-yellow-500', 'bg-cyan-500', 'bg-fuchsia-500']

/** A tier's colour by where it stands among however many there are. */
function tierColour(name: string): string {
  const tiers = log.value?.tiers ?? []
  const last = tiers.length - 1
  const index = tiers.findIndex((tier) => tier.name === name)
  return RARITY_BARS[last <= 0 ? 0 : Math.round((index * (RARITY_BARS.length - 1)) / last)]
}

const WHEN = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit'
})
const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })

interface Tile {
  item: CollectionItem
  name: string
  tier: string
  worth: string
  when: string
  /** The same thing in one line, for anything reading the page aloud. */
  label: string
  icon: Record<string, string> | null
  initials: string
}

function tile(item: CollectionItem): Tile {
  const spot = itemIcon(item.id)
  const name = itemName(item.id)
  const tier = titled(item.tier)
  const worth = points(pointsOf.value.get(item.tier) ?? 0)
  const when = item.at === null ? 'Not logged yet' : `Logged ${WHEN.format(item.at)}`
  return {
    item,
    name,
    tier,
    worth,
    when,
    label: `${name} · ${tier} · ${worth} · ${when}`,
    icon: spot ? iconStyle(spot, ICON) : null,
    initials: item.id
      .split('_')
      .slice(0, 2)
      .map((word) => word.charAt(0).toUpperCase())
      .join('')
  }
}

const shown = computed(() => {
  const term = search.value.trim().toLowerCase()
  return (log.value?.items ?? [])
    .filter(
      (item) =>
        (tierShown.value === null || item.tier === tierShown.value) &&
        !(missingOnly.value && item.at !== null) &&
        (!term || itemName(item.id).toLowerCase().includes(term))
    )
    .map(tile)
})

/** What is shown, a section to a tier, easiest first: the order the tiers come in. */
const sections = computed(() =>
  (log.value?.tiers ?? [])
    .map((tier) => ({ tier, tiles: shown.value.filter((entry) => entry.item.tier === tier.name) }))
    .filter((section) => section.tiles.length > 0)
)

const latest = computed(() =>
  (log.value?.items ?? [])
    .filter((item) => item.at !== null)
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    .slice(0, LATEST)
    .map(tile)
)

function percent(part: number, whole: number): string {
  return `${whole > 0 ? (part / whole) * 100 : 0}%`
}

/**
 * The card that says what an item is: one of them, moved to whichever item the
 * pointer is on. It waits out a short rest before appearing, and fades for the
 * same short time on the way out, so running a pointer across the grid does not
 * set it flashing.
 */
const hint = ref<Tile | null>(null)
/** Where the card sits, in client pixels, with the arrow's offset along its edge. */
const hintAt = ref({ x: 0, y: 0, above: true, arrow: 0 })
const hintBox = ref<HTMLElement | null>(null)
let hintFor: HTMLElement | null = null
let hintTimer: ReturnType<typeof setTimeout> | null = null

/** Measured once it is up, so it points at the item and stays on screen. */
function placeHint(): void {
  const card = hintBox.value
  const anchor = hintFor
  if (!card || !anchor) return
  const item = anchor.getBoundingClientRect()
  const width = card.offsetWidth
  const height = card.offsetHeight
  const above = item.top - height - HINT_OFFSET >= HINT_OFFSET
  const middle = item.left + item.width / 2
  const x = Math.min(
    Math.max(middle - width / 2, HINT_OFFSET),
    Math.max(window.innerWidth - width - HINT_OFFSET, HINT_OFFSET)
  )
  hintAt.value = {
    x,
    y: above ? item.top - height - HINT_OFFSET : item.bottom + HINT_OFFSET,
    above,
    // Clamped against the edge, the arrow still points at the item it came from.
    arrow: Math.min(Math.max(middle - x, 10), Math.max(width - 10, 10))
  }
}

function showHint(entry: Tile, event: Event): void {
  const anchor = event.currentTarget
  if (!(anchor instanceof HTMLElement)) return
  // A touch that is really a tap on the sheet should not leave a card behind.
  if (event.type === 'pointerenter' && (event as PointerEvent).pointerType === 'touch') return
  const open = () => {
    hintFor = anchor
    const item = anchor.getBoundingClientRect()
    hintAt.value = { x: item.left, y: item.top, above: true, arrow: item.width / 2 }
    hint.value = entry
    void nextTick(placeHint)
  }
  if (hintTimer !== null) clearTimeout(hintTimer)
  // Already up: it moves to the next item rather than waiting again.
  if (hint.value) open()
  else hintTimer = setTimeout(open, HINT_DELAY_MS)
}

function hideHint(): void {
  if (hintTimer !== null) clearTimeout(hintTimer)
  hintTimer = null
  hintFor = null
  hint.value = null
}

let returnFocus: HTMLElement | null = null

function onKeyDown(event: KeyboardEvent): void {
  // Caught on the way down, before the board's own listener can see it.
  event.stopPropagation()
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
}

onMounted(() => {
  returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  window.addEventListener('keydown', onKeyDown, true)
  // The card is placed from where the item is now, so it goes when that moves.
  window.addEventListener('resize', hideHint)
  ticker = setInterval(() => (now.value = Date.now()), 1000)
  closeButton.value?.focus()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown, true)
  window.removeEventListener('resize', hideHint)
  if (ticker !== null) clearInterval(ticker)
  if (timer !== null) clearTimeout(timer)
  if (hintTimer !== null) clearTimeout(hintTimer)
  // Back to the button that opened it, if it is still there.
  returnFocus?.focus()
})
</script>

<template>
  <!--
    The backdrop is clear: the board behind is softened by the page, not by
    this. It sits between the leaderboard's island at the top and the player's
    card at the bottom, with the same clear gap to each.
  -->
  <div
    class="fixed inset-0 z-30 flex items-center justify-center px-4 pt-[6.5rem] sm:pt-[7rem]"
    :style="{ paddingBottom: `calc(${below}px + 2rem)` }"
    @pointerdown.self="emit('close')"
  >
    <section
      role="dialog"
      aria-modal="true"
      aria-labelledby="collection-title"
      class="sheet glass flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-2xl"
    >
      <header class="flex items-center gap-3 px-4 pb-3 pt-3.5">
        <img :src="getHeadUrl(uuid)" alt="" class="size-8 shrink-0 rounded-md" />
        <div class="min-w-0 flex-1">
          <h2
            id="collection-title"
            class="truncate text-[15px] font-semibold tracking-tight text-slate-900"
          >
            {{ name }}'s collection log
          </h2>
          <p class="min-h-4 truncate text-xs leading-4 tabular-nums text-slate-600">
            <template v-if="log">
              <template v-if="log.rank">
                {{ getMedalEmoji(log.rank) ?? `#${log.rank}` }} ·
              </template>
              {{ log.score.toLocaleString() }} pts · {{ log.collected.toLocaleString() }} of
              {{ log.total.toLocaleString() }} logged
            </template>
          </p>
          <!--
            How old what is on screen is, and how long until the server is asked
            again. Pressing it asks now and starts the half minute over.
          -->
          <button
            type="button"
            class="checked"
            :disabled="rechecking"
            :aria-label="`${checkedLabel}. Check now`"
            @click="load(true)"
          >
            <i
              class="pi pi-sync text-[9px]"
              :class="{ 'checked--turning': rechecking }"
              aria-hidden="true"
            />
            <span class="truncate tabular-nums">{{ checkedLabel }}</span>
          </button>
        </div>
        <button
          ref="closeButton"
          type="button"
          class="round"
          aria-label="Close the collection log"
          title="Close"
          @click="emit('close')"
        >
          <i class="pi pi-times text-[11px]" aria-hidden="true" />
        </button>
      </header>

      <div
        v-if="state === 'loading'"
        class="grid grid-cols-[repeat(auto-fill,2.125rem)] gap-1.5 px-4 pb-4 pt-1"
        role="status"
        aria-label="Fetching the collection log"
      >
        <span v-for="i in SKELETON_TILES" :key="i" class="skeleton size-[2.125rem] rounded-lg" />
      </div>

      <p v-else-if="state === 'failed'" class="px-4 pb-6 pt-2 text-center text-sm text-slate-600">
        The collection log could not be reached.
        <button
          type="button"
          class="font-semibold text-primary-700 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600"
          @click="load()"
        >
          Try again
        </button>
      </p>

      <p v-else-if="state === 'unknown'" class="px-4 pb-6 pt-2 text-center text-sm text-slate-600">
        {{ name }} has not been on the server yet.
      </p>

      <template v-else-if="log">
        <!-- Two to a row, however many tiers the server has: four do not fit on one. -->
        <div class="grid grid-cols-2 gap-x-4 gap-y-2 px-4">
          <div v-for="tier in log.tiers" :key="tier.name" class="grid min-w-0 gap-1 text-xs">
            <div class="flex justify-between gap-2 whitespace-nowrap tabular-nums text-slate-600">
              <span class="min-w-0 truncate">
                <span class="font-semibold text-slate-900">{{ titled(tier.name) }}</span>
                · {{ points(tier.points) }}
              </span>
              <span>{{ tier.collected.toLocaleString() }} / {{ tier.total.toLocaleString() }}</span>
            </div>
            <div class="h-1.5 overflow-hidden rounded-full bg-slate-900/10">
              <span
                class="block h-full rounded-full"
                :class="tierColour(tier.name)"
                :style="{ width: percent(tier.collected, tier.total) }"
              />
            </div>
          </div>
        </div>

        <div v-if="latest.length > 0" class="px-4 pt-3">
          <h3 class="label">Latest</h3>
          <ul
            class="mt-1.5 flex gap-2 overflow-x-auto pb-1"
            aria-label="Latest logged"
            @scroll="hideHint"
          >
            <li
              v-for="entry in latest"
              :key="entry.item.id"
              class="grid w-12 shrink-0 justify-items-center gap-1"
            >
              <span
                class="tile"
                :class="{ 'tile--top': entry.item.tier === topTier }"
                role="img"
                :aria-label="entry.label"
                @pointerenter="showHint(entry, $event)"
                @pointerleave="hideHint"
              >
                <span v-if="entry.icon" class="icon" :style="entry.icon" />
                <span v-else class="initials">{{ entry.initials }}</span>
              </span>
              <span class="text-[10.5px] leading-3 tabular-nums text-slate-500" aria-hidden="true">
                {{ DAY.format(entry.item.at ?? 0) }}
              </span>
            </li>
          </ul>
        </div>
        <p v-else class="px-4 pt-3 text-xs text-slate-600">Nothing logged yet.</p>

        <div class="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pb-2 pt-3">
          <div class="seg" role="group" aria-label="Tier">
            <button type="button" :aria-pressed="tierShown === null" @click="tierShown = null">
              All
            </button>
            <button
              v-for="tier in log.tiers"
              :key="tier.name"
              type="button"
              :aria-pressed="tierShown === tier.name"
              @click="tierShown = tier.name"
            >
              {{ titled(tier.name) }}
            </button>
          </div>
          <label class="flex cursor-pointer items-center gap-1.5 text-xs text-slate-700">
            <input v-model="missingOnly" type="checkbox" class="accent-primary-600" />
            Missing only
          </label>
          <label class="sr-only" for="collection-search">Search items</label>
          <input
            id="collection-search"
            v-model="search"
            type="search"
            placeholder="Search items"
            class="ml-auto w-full rounded-lg border border-white/60 bg-white/50 px-3 py-1 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary-600 sm:w-44"
          />
        </div>

        <div class="items min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-1" @scroll="hideHint">
          <div v-if="sections.length > 0" class="grid gap-3">
            <section v-for="{ tier, tiles } in sections" :key="tier.name" class="grid gap-1.5">
              <h3 class="label">{{ titled(tier.name) }}</h3>
              <ul
                class="grid grid-cols-[repeat(auto-fill,2.125rem)] gap-1.5"
                :aria-label="`${titled(tier.name)} items`"
              >
                <li v-for="entry in tiles" :key="entry.item.id">
                  <span
                    class="tile"
                    :class="{
                      'tile--missing': entry.item.at === null,
                      'tile--top': entry.item.tier === topTier
                    }"
                    role="img"
                    :aria-label="entry.label"
                    @pointerenter="showHint(entry, $event)"
                    @pointerleave="hideHint"
                  >
                    <span v-if="entry.icon" class="icon" :style="entry.icon" />
                    <span v-else class="initials">{{ entry.initials }}</span>
                  </span>
                </li>
              </ul>
            </section>
          </div>
          <p v-else class="py-6 text-center text-sm text-slate-600">
            {{ search ? `No item matching “${search}”` : 'Every one of these is logged.' }}
          </p>
        </div>
      </template>
    </section>

    <!--
      What the item under the pointer is. One card, moved to whichever item that
      is; the page already says all of this to a screen reader through each
      item's own label, so this is for the eye only.
    -->
    <Transition name="tip">
      <div
        v-if="hint"
        ref="hintBox"
        class="tip"
        :class="hintAt.above ? 'tip--above' : 'tip--below'"
        :style="{
          left: `${hintAt.x}px`,
          top: `${hintAt.y}px`,
          '--arrow': `${hintAt.arrow}px`
        }"
        aria-hidden="true"
      >
        <p class="text-[13px] font-semibold leading-4 text-slate-900">{{ hint.name }}</p>
        <p class="mt-0.5 flex items-center gap-1.5 text-[11px] leading-4 text-slate-600">
          <span class="size-1.5 shrink-0 rounded-full" :class="tierColour(hint.item.tier)" />
          {{ hint.tier }} · {{ hint.worth }}
        </p>
        <p
          class="text-[11px] leading-4 tabular-nums"
          :class="hint.item.at === null ? 'text-slate-400' : 'text-slate-600'"
        >
          {{ hint.when }}
        </p>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.round {
  @apply flex size-9 shrink-0 items-center justify-center rounded-full bg-white/50 text-slate-700 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary-600;
}

@media (hover: hover) and (pointer: fine) {
  .round:hover {
    @apply bg-white/75 text-slate-900;
  }
}

.label {
  @apply text-[11px] font-semibold uppercase tracking-wider text-slate-500;
}

.seg {
  @apply inline-flex rounded-lg bg-slate-900/[0.06] p-0.5;
}

.seg button {
  @apply rounded-md px-2.5 py-1 text-xs font-semibold text-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary-600;
}

.seg button[aria-pressed='true'] {
  @apply bg-white text-slate-900 shadow-sm;
}

/*
 * Nothing under an item at rest: the icons are the sheet, and the glass behind
 * them is left alone. What the pointer is on takes the old tile's white and its
 * lip, in and out over the same moment, so the grid is still until a hand is on
 * it and only ever one cell answers.
 */
.tile {
  position: relative;
  display: grid;
  place-items: center;
  width: 2.125rem;
  height: 2.125rem;
  border-radius: 0.5rem;
  transition:
    background-color 120ms ease,
    box-shadow 120ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .tile:hover {
    background: rgba(255, 255, 255, 0.75);
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.85);
  }
}

/*
 * The top tier: a soft wash of its colour behind the item, logged or not, so
 * the rarest still stand out now that nothing else is drawn. Before the icon in
 * the box tree, so it washes the glass under it rather than the item itself.
 */
.tile--top::before {
  content: '';
  position: absolute;
  inset: 1px;
  border-radius: 0.4375rem;
  background: radial-gradient(
    circle at 50% 50%,
    rgba(192, 38, 211, 0.26),
    rgba(192, 38, 211, 0) 70%
  );
  pointer-events: none;
}

.icon {
  position: relative;
  width: 24px;
  height: 24px;
  background-repeat: no-repeat;
  image-rendering: pixelated;
}

.initials {
  position: relative;
  font-size: 10px;
  font-weight: 600;
  color: rgb(100 116 139);
}

/* Not yet logged: there to be looked for, but faded back. */
.tile--missing .icon,
.tile--missing .initials {
  filter: grayscale(1);
  opacity: 0.3;
}

/* And the wash with it, so a missing one stays quiet. */
.tile--missing.tile--top::before {
  opacity: 0.35;
}

/*
 * A phone on its side has no height to spare for a fixed head over the items:
 * the whole sheet scrolls instead, so the items still get the full height.
 */
@media (orientation: landscape) and (max-height: 480px) {
  .sheet {
    overflow-y: auto;
  }

  .items {
    flex: none;
    overflow: visible;
  }
}

/* How old the log is, under the score it belongs to. Quiet until pointed at. */
.checked {
  @apply -ml-1 flex max-w-full items-center gap-1 rounded-md px-1 py-px text-[11px] leading-4 text-slate-500 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary-600 disabled:cursor-default;
}

@media (hover: hover) and (pointer: fine) {
  .checked:enabled:hover {
    @apply bg-white/60 text-slate-700;
  }
}

.checked--turning {
  animation: checked-turn 1s linear infinite;
}

@keyframes checked-turn {
  to {
    transform: rotate(360deg);
  }
}

/*
 * What the item under the pointer is. Placed from the item's own box, above it
 * where there is room and below it where there is not, with the arrow kept on
 * the item even when the card has been held back from the edge of the window.
 */
.tip {
  position: fixed;
  z-index: 40;
  max-width: min(15rem, calc(100vw - 1rem));
  padding: 0.375rem 0.5rem 0.4375rem;
  border-radius: 0.625rem;
  background: rgba(255, 255, 255, 0.97);
  box-shadow:
    0 1px 2px rgba(15, 23, 42, 0.14),
    0 10px 28px rgba(15, 23, 42, 0.18);
  pointer-events: none;
}

.tip::after {
  content: '';
  position: absolute;
  left: var(--arrow);
  width: 8px;
  height: 8px;
  margin-left: -4px;
  background: rgba(255, 255, 255, 0.97);
  transform: rotate(45deg);
}

.tip--above::after {
  bottom: -3px;
}

.tip--below::after {
  top: -3px;
}

/* In after a rest on the item, out over the same short moment. */
.tip-enter-active,
.tip-leave-active {
  transition:
    opacity 120ms ease,
    transform 120ms cubic-bezier(0.23, 1, 0.32, 1);
}

.tip-enter-from,
.tip-leave-to {
  opacity: 0;
  transform: translateY(2px);
}

.tip--below.tip-enter-from,
.tip--below.tip-leave-to {
  transform: translateY(-2px);
}

@media (prefers-reduced-motion: reduce) {
  .checked--turning {
    animation: none;
  }

  .tile {
    transition: none;
  }

  .tip-enter-from,
  .tip-leave-to,
  .tip--below.tip-enter-from,
  .tip--below.tip-leave-to {
    transform: none;
  }
}

.skeleton {
  background-color: rgba(15, 23, 42, 0.1);
  animation: skeleton-pulse 1.6s ease-in-out infinite;
}

@keyframes skeleton-pulse {
  50% {
    opacity: 0.45;
  }
}

@media (prefers-reduced-motion: reduce) {
  .skeleton {
    animation: none;
  }
}
</style>
