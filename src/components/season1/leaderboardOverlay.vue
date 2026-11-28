<script lang="ts" setup>
import { computed, ref } from 'vue'
import { SEASONS } from '@/seasons/registry'
import { getHeadUrl } from '@/helpers/playerHelper'
import type { LeaderboardEntry } from '@/common/interfaces'
import { getMedalEmoji } from '@/common/utilities'

/**
 * The board's own leaderboard: a pane of glass over the plots.
 *
 * It draws its own rows rather than reaching for the shared table component.
 * That component is a data grid with a paginator and a solid background of its
 * own, which is right for a page and wrong for a sheet of glass floating over a
 * scene: everything here has to let the board through behind it.
 *
 * Expanded it is the full list; collapsed it shrinks to a header island that
 * still says who is winning, so the board is never covered but rank is never
 * fully hidden either.
 */
const props = defineProps<{
  rows: LeaderboardEntry[]
  loading?: boolean
  /**
   * Players the board can bring forward. Only their rows are clickable — a row
   * for a player who has published nothing has nothing to point at.
   *
   * Left off, every row is clickable: the panel is not the authority on what
   * the board holds, and a board that has not said yet should not gray out the
   * whole list while it loads.
   */
  plotted?: string[]
  /** The scores could not be fetched: said instead of "No scores yet". */
  failed?: boolean
  /**
   * The panel is the page rather than a pane over a board: it stays open and
   * drops the fold button, because there is nothing behind it to uncover.
   */
  pinned?: boolean
  /** A line under the header saying why, when something is missing from the page. */
  notice?: string
}>()

const emit = defineEmits<{ select: [entry: LeaderboardEntry] }>()

/**
 * Open by default, but the page owns it: scrubbing the board behind this panel
 * folds it away, so the visitor is not dragging the scene around underneath a
 * panel covering the part they are dragging it towards.
 */
const expanded = defineModel<boolean>('expanded', { default: true })

/**
 * Whether the list is showing. Pinned it always is, without writing that back
 * to the model: the page owns `expanded`, and a panel that cannot fold has no
 * business reporting a state the page never asked it to take.
 */
const open = computed(() => props.pinned || expanded.value)

const search = ref('')
const seasons = SEASONS
const leader = computed(() => props.rows[0])

const matches = computed(() => {
  const term = search.value.trim().toLowerCase()
  if (!term) return props.rows
  return props.rows.filter((row) => row.playerName.toLowerCase().includes(term))
})

/**
 * Whether this row points anywhere.
 *
 * A row that does not is still a score and still belongs on the list, so it is
 * not dimmed or marked: it simply stops being a control, losing the hover and
 * the focus ring that offered a click in the first place.
 */
function hasPlot(entry: LeaderboardEntry): boolean {
  return props.plotted?.includes(entry.playerUuid) ?? true
}

/**
 * Name widths for the placeholder rows, so the wait reads as a list of names
 * rather than as a barcode of identical bars. Eight of them: the panel is
 * centred on the screen and grows from wherever it starts, so standing in for
 * roughly the number of rows that will arrive keeps it from lurching when they
 * do.
 */
const SKELETON_WIDTHS = ['42%', '28%', '55%', '35%', '48%', '31%', '44%', '38%']

/** What a screen reader hears for a row, which the eye reads as columns. */
function rowLabel(entry: LeaderboardEntry): string {
  const logged = entry.collection
    ? `, ${entry.collection.collected.toLocaleString()} of ${entry.collection.total.toLocaleString()} items`
    : ''
  return `Rank ${entry.rank}, ${entry.playerName}, ${entry.score.toLocaleString()} points${logged}`
}

/** How far through the log they are, as a width for the bar. */
function progress(entry: LeaderboardEntry): string {
  const { collected, total } = entry.collection ?? { collected: 0, total: 0 }
  return `${total > 0 ? (collected / total) * 100 : 0}%`
}
</script>

<template>
  <div
    class="pointer-events-none fixed inset-0 z-20 flex items-start justify-center px-3 py-[1.125rem] sm:px-4 sm:py-6"
  >
    <section
      aria-labelledby="leaderboard-title"
      class="glass pointer-events-auto w-full max-w-2xl overflow-hidden rounded-2xl"
      :class="{ 'glass--centred': open }"
    >
      <!-- Island: always visible, and the whole of the collapsed state -->
      <div class="flex items-center gap-3 px-3 py-2">
        <div class="flex min-w-0 items-baseline gap-2">
          <h2 id="leaderboard-title" class="whitespace-nowrap text-sm font-bold text-slate-900">
            Snow Leagues 1
          </h2>
          <nav aria-label="Seasons" class="flex items-center gap-1">
            <RouterLink
              v-for="season in seasons"
              :key="season.id"
              :to="season.route"
              :aria-current="season.id === 's1' ? 'page' : undefined"
              class="rounded px-1.5 py-0.5 text-[11px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600"
              :class="
                season.id === 's1'
                  ? 'bg-white/70 text-primary-700 shadow-sm'
                  : 'text-slate-600 hover:bg-white/50 hover:text-slate-900'
              "
            >
              {{ season.shortName }}
            </RouterLink>
          </nav>
        </div>

        <!-- Who is winning, for when the list itself is folded away -->
        <Transition name="fade">
          <p v-if="!open && leader" class="flex min-w-0 items-center gap-1.5 text-sm">
            <span aria-hidden="true">{{ getMedalEmoji(1) }}</span>
            <span class="truncate font-semibold text-slate-900">{{ leader.playerName }}</span>
            <span class="tabular-nums text-slate-600">{{ leader.score.toLocaleString() }}</span>
          </p>
        </Transition>

        <div class="ml-auto flex items-center gap-1">
          <slot name="status" />
          <button
            v-if="!pinned"
            type="button"
            class="rounded-full p-1.5 text-slate-700 transition-colors hover:bg-white/60 hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600"
            :aria-label="open ? 'Hide leaderboard' : 'Show leaderboard'"
            :aria-expanded="open"
            aria-controls="leaderboard-panel"
            @click="expanded = !open"
          >
            <i :class="open ? 'pi pi-chevron-up' : 'pi pi-chevron-down'" aria-hidden="true" />
          </button>
        </div>
      </div>

      <!--
        Why something is missing, when it is. Under the header rather than in
        it: the header is one flex row of title, leader and controls, and a
        sentence does not belong in that row at any width.
      -->
      <p
        v-if="notice"
        class="flex items-start gap-1.5 px-3 pb-2 text-[11px] leading-snug text-slate-600"
      >
        <!--
          The icon is centred in a box the height of one line of the text
          beside it, rather than nudged down by a hand-picked margin: an icon
          font sets its own line-height, so a margin tuned to it is wrong again
          the moment the font or the text size changes.
        -->
        <span class="flex h-[1.375em] shrink-0 items-center" aria-hidden="true">
          <i class="pi pi-exclamation-triangle text-[10px] text-amber-600" />
        </span>
        <span>{{ notice }}</span>
      </p>

      <!-- The list itself -->
      <Transition name="panel">
        <div v-if="open" id="leaderboard-panel" class="overflow-hidden border-t border-white/50">
          <div class="px-3 pb-3 pt-2">
            <label class="sr-only" for="leaderboard-search">Search player</label>
            <div class="relative">
              <i
                class="pi pi-search pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-500"
                aria-hidden="true"
              />
              <input
                id="leaderboard-search"
                v-model="search"
                type="search"
                placeholder="Search player"
                class="w-full rounded-lg border border-white/60 bg-white/50 py-1.5 pl-8 pr-3 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary-600"
              />
            </div>
          </div>

          <div class="max-h-[60vh] overflow-y-auto px-2 pb-2">
            <!--
              Placeholder rows rather than a line of text: the panel is centred
              on the screen, so a one-line wait replaced by a full list jumps
              the whole thing. These stand in the shape the rows will take.
            -->
            <ul
              v-if="loading"
              class="flex flex-col gap-0.5"
              role="status"
              aria-label="Fetching scores"
            >
              <li
                v-for="(width, i) in SKELETON_WIDTHS"
                :key="i"
                class="flex items-center gap-3 px-2 py-1.5"
                aria-hidden="true"
              >
                <span class="skeleton h-3 w-6 shrink-0 rounded" />
                <span class="skeleton size-5 shrink-0 rounded-sm" />
                <span class="flex min-w-0 flex-1 flex-col gap-1.5">
                  <span class="skeleton h-3 rounded" :style="{ width }" />
                  <span class="skeleton h-1.5 w-28 rounded" />
                </span>
                <span class="skeleton ml-auto h-3 w-10 shrink-0 rounded" />
              </li>
            </ul>
            <p v-else-if="matches.length === 0" class="px-2 py-6 text-center text-sm text-slate-600">
              {{
                rows.length > 0
                  ? `No player matching “${search}”`
                  : failed
                    ? 'Scores could not be reached'
                    : 'No scores yet'
              }}
            </p>

            <ul v-else class="flex flex-col gap-0.5">
              <li v-for="entry in matches" :key="entry.playerUuid">
                <component
                  :is="hasPlot(entry) ? 'button' : 'div'"
                  :type="hasPlot(entry) ? 'button' : undefined"
                  :aria-label="hasPlot(entry) ? rowLabel(entry) : undefined"
                  class="group flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors"
                  :class="
                    hasPlot(entry)
                      ? 'hover:bg-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary-600'
                      : undefined
                  "
                  @click="hasPlot(entry) && emit('select', entry)"
                >
                  <!--
                    Hidden from a row that carries its own label, read out as
                    part of one that does not.
                  -->
                  <span
                    :aria-hidden="hasPlot(entry) ? 'true' : undefined"
                    class="w-6 shrink-0 text-center text-sm font-semibold tabular-nums text-slate-500"
                  >
                    {{ getMedalEmoji(entry.rank) ?? entry.rank }}
                  </span>
                  <img
                    :src="getHeadUrl(entry.playerUuid)"
                    alt=""
                    aria-hidden="true"
                    loading="lazy"
                    class="size-5 shrink-0 rounded-sm"
                  />
                  <span class="flex min-w-0 flex-col">
                    <span class="truncate text-sm font-semibold text-slate-900">
                      {{ entry.playerName }}
                    </span>
                    <!-- How much of the Collection Log they have, which is what the score counts. -->
                    <span
                      v-if="entry.collection"
                      aria-hidden="true"
                      class="flex items-center gap-2 text-[11px] leading-4 tabular-nums text-slate-500"
                    >
                      <span class="h-1 w-20 shrink-0 overflow-hidden rounded-full bg-slate-900/10">
                        <span
                          class="block h-full rounded-full bg-primary-500"
                          :style="{ width: progress(entry) }"
                        />
                      </span>
                      {{ entry.collection.collected.toLocaleString() }} /
                      {{ entry.collection.total.toLocaleString() }}
                    </span>
                  </span>
                  <span class="ml-auto shrink-0 text-sm tabular-nums text-slate-700">
                    {{ entry.score.toLocaleString() }}
                  </span>
                </component>
              </li>
            </ul>
          </div>

          <!--
            Under the list, as on the gate's card. Not on the island: at phone
            width it has no room left beside the title, seasons and status.
          -->
          <div class="border-t border-white/50 px-3 py-2">
            <RouterLink
              to="/s1/modpack"
              class="text-xs font-semibold text-primary-700 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600"
            >
              Optional modpack →
            </RouterLink>
          </div>
        </div>
      </Transition>
    </section>
  </div>
</template>

<style scoped>
/* The material itself is shared, in main.css; only its movement is the panel's. */
.glass {
  transition: transform 180ms ease;
}

/*
 * Open, the list is the page and belongs in the middle of it; folded, it is an
 * island at the top, out of the board's way. It travels between the two rather
 * than jumping, and it stays centred while it grows because the half it takes
 * off is half of its own height, whatever that has reached.
 */
.glass--centred {
  transform: translateY(calc(50vh - 50% - 1.125rem));
  transform: translateY(calc(50dvh - 50% - 1.125rem));
}

@media (min-width: 640px) {
  .glass--centred {
    transform: translateY(calc(50vh - 50% - 1.5rem));
    transform: translateY(calc(50dvh - 50% - 1.5rem));
  }
}

/*
 * The panel is held back a moment and should arrive softly rather than snap
 * into place, and it leaves faster than it arrives.
 */
.panel-enter-active,
.panel-leave-active {
  transition:
    max-height 0.18s ease,
    opacity 0.12s ease;
}
.panel-enter-from,
.panel-leave-to {
  max-height: 0;
  opacity: 0;
}
.panel-enter-to,
.panel-leave-from {
  max-height: 65vh;
  opacity: 1;
}

/*
 * The placeholder bars. Slate at low opacity rather than the usual grey, so
 * they sit on the glass as something behind it rather than on top of it, and
 * they breathe slowly - a fast pulse under a centred panel is a strobe.
 */
.skeleton {
  background-color: rgba(15, 23, 42, 0.1);
  animation: skeleton-pulse 1.6s ease-in-out infinite;
}

@keyframes skeleton-pulse {
  50% {
    opacity: 0.45;
  }
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.12s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .glass,
  .panel-enter-active,
  .panel-leave-active,
  .fade-enter-active,
  .fade-leave-active {
    transition: none;
  }

  .skeleton {
    animation: none;
  }
}
</style>
