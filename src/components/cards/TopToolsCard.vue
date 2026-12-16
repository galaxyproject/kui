<script setup lang="ts">
import { computed, ref } from 'vue';
import { Search, X } from '@lucide/vue';
import BarListCard from './BarListCard.vue';
import Sparkline from '../charts/Sparkline.vue';
import { compact, integer, monthLabel } from '../../lib/format';
import { average } from '../../lib/metrics';
import {
  climbers,
  computeHeavy,
  distinctToolsSeries,
  previousToolPeriod,
  rankMovement,
  rankTools,
  searchListed,
  type Movement,
  type ToolOrder,
} from '../../lib/tools';
import type { ToolCounts } from '../../lib/types';

const props = defineProps<{ sources: ToolCounts[]; from: string; to: string }>();

const order = ref<ToolOrder>('jobs');
const ranked = computed(() => rankTools(props.sources, props.from, props.to, order.value));
// Searches only the tools listed, keeping each one's rank in the list.
const query = ref('');
const shown = computed(() => searchListed(ranked.value, query.value));
// Rank movement compares with the equally long period before the range, and
// only when tool data covers all of it.
const previous = computed(() => previousToolPeriod(props.sources, props.from, props.to));
const span = (period: { from: string; to: string }) =>
  period.from === period.to ? monthLabel(period.to) : `${monthLabel(period.from)}–${monthLabel(period.to)}`;
const movement = computed(() =>
  previous.value
    ? rankMovement(ranked.value, rankTools(props.sources, previous.value.from, previous.value.to, order.value, Infinity))
    : null,
);
function moved(id: string): { text: string; title: string } | null {
  const move: Movement | undefined = movement.value?.get(id);
  if (!move || !previous.value) return null;
  const when = span(previous.value);
  if (move.kind === 'new') return { text: 'new', title: `No jobs in ${when}` };
  if (move.kind === 'same') return { text: '=', title: `Also #${move.was} in ${when}` };
  return { text: `${move.kind === 'up' ? '▲' : '▼'}${move.places}`, title: `#${move.was} in ${when}` };
}

const firstToolMonth = computed(() => props.sources.flatMap((source) => source.months).sort()[0] ?? null);
const climberRows = computed(() =>
  movement.value
    ? climbers(ranked.value, movement.value).map(({ tool, rank, places }) => ({
        label: tool.name,
        note: `#${rank}`,
        value: places,
        display: `▲${places}`,
      }))
    : [],
);
const climbersCaption = computed(() => {
  if (!previous.value) {
    const start = firstToolMonth.value ? `; tool data starts in ${monthLabel(firstToolMonth.value)}` : '';
    return `Needs tool data for the same length of time before ${monthLabel(props.from)}${start}. Try a shorter range.`;
  }
  return climberRows.value.length
    ? `places gained since ${span(previous.value)}, among tools in its top 100 then`
    : `No tool from the top 100 of ${span(previous.value)} moved up.`;
});
const perJob = (hours: number) => (hours < 10 ? hours.toFixed(1) : compact(hours));
const heavyRows = computed(() =>
  computeHeavy(ranked.value).map(({ tool, perJob: hours }) => ({
    label: tool.name,
    note: `${compact(tool.jobs)} jobs`,
    value: hours,
    display: `${perJob(hours)} h`,
  })),
);

// Months before the first count would only draw blank space.
const toolsRun = computed(() => {
  const series = distinctToolsSeries(props.sources, props.from, props.to);
  const first = series.values.findIndex((value) => value !== null);
  if (first === -1) return null;
  const values = series.values.slice(first);
  return { months: series.months.slice(first), values, average: average(values) };
});

const ORDERS: { key: ToolOrder; label: string }[] = [
  { key: 'jobs', label: 'Jobs' },
  { key: 'coreHours', label: 'Core-hours' },
];
</script>

<template>
  <div class="grid gap-6 lg:grid-cols-3">
  <div class="card flex flex-col lg:col-span-2">
    <!-- The controls stay at the top right; the title side wraps instead. -->
    <div class="mb-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div class="min-w-0">
        <h3 class="text-base font-bold">Top {{ ranked.length }} tools</h3>
        <p class="text-xs text-galaxy-muted">
          versions combined; uploads, conversions and collection operations excluded<template v-if="previous"
            >; rank change vs {{ span(previous) }}</template
          >
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <div class="relative">
          <Search class="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-galaxy-muted" aria-hidden="true" />
          <input
            v-model="query"
            type="search"
            placeholder="Search listed tools"
            aria-label="Search the listed tools"
            :disabled="!ranked.length"
            class="w-48 rounded-md border border-galaxy-border bg-white py-1 pl-7 pr-7 text-xs disabled:opacity-50 [&::-webkit-search-cancel-button]:hidden"
            @keydown.esc="query = ''"
          />
          <button
            v-if="query"
            type="button"
            class="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-galaxy-muted hover:text-galaxy-dark"
            aria-label="Clear search"
            @click="query = ''"
          >
            <X class="size-3.5" aria-hidden="true" />
          </button>
        </div>
        <div class="flex rounded-md border border-galaxy-border text-xs" role="group" aria-label="Rank by">
          <button
            v-for="option in ORDERS"
            :key="option.key"
            type="button"
            :aria-pressed="order === option.key"
            :class="[
              'px-3 py-1 first:rounded-l-md last:rounded-r-md',
              order === option.key ? 'bg-galaxy-primary text-white' : 'text-galaxy-dark hover:bg-galaxy-bg',
            ]"
            @click="order = option.key"
          >
            {{ option.label }}
          </button>
        </div>
      </div>
    </div>
    <p v-if="ranked.length === 0" class="text-sm text-galaxy-muted">No tool data in the selected range.</p>
    <p v-else-if="shown.length === 0" class="text-sm text-galaxy-muted" role="status">
      None of the {{ ranked.length }} listed tools match “{{ query.trim() }}”.
    </p>
    <!-- pr-3: room between the scrollbar and the last column's figures. -->
    <!-- Positioned absolutely on wide screens, the list adds nothing to the
         row's height, so it fills the side column's height and scrolls. -->
    <div v-else class="lg:relative lg:min-h-[24rem] lg:flex-1">
    <div class="max-h-[30rem] overflow-y-auto pr-3 lg:absolute lg:inset-0 lg:max-h-none">
      <table class="w-full text-sm">
        <thead class="sticky top-0 bg-white text-xs text-galaxy-muted">
          <tr>
            <th class="py-1 pr-2 text-right font-normal">#</th>
            <th class="py-1 text-left font-normal">Tool</th>
            <th class="py-1 pl-2 text-right font-normal">Jobs</th>
            <th class="py-1 pl-2 text-right font-normal">Core-hours</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ tool, rank } in shown" :key="tool.id" class="border-t border-galaxy-border">
            <td class="py-1 pr-2 text-right tabular-nums text-galaxy-muted">{{ rank }}</td>
            <td class="py-1" :title="tool.id">
              <span class="font-bold">{{ tool.name }}</span>
              <span v-if="tool.repository" class="ml-1 text-xs text-galaxy-muted">{{ tool.repository }}</span>
              <span v-if="moved(tool.id)" class="ml-2 text-xs tabular-nums text-galaxy-muted" :title="moved(tool.id)!.title">
                {{ moved(tool.id)!.text }}
              </span>
            </td>
            <td class="py-1 pl-2 text-right tabular-nums">{{ integer(tool.jobs) }}</td>
            <td class="py-1 pl-2 text-right tabular-nums">{{ compact(tool.coreHours) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    </div>
  </div>
  <div class="flex flex-col gap-6">
    <div v-if="toolsRun" class="card flex items-center gap-4">
      <div class="shrink-0">
        <div class="text-sm text-galaxy-muted">Tools run</div>
        <div class="text-2xl font-bold tabular-nums">{{ integer(toolsRun.average) }}</div>
        <div class="text-xs text-galaxy-muted" title="Toolshed tools, versions combined; user-defined and other local tools are not counted">
          Toolshed tools per month, avg
        </div>
      </div>
      <Sparkline :months="toolsRun.months" :values="toolsRun.values" color="#20b2c8" class="min-w-0 flex-1" />
    </div>
    <BarListCard label="Climbers" :rows="climberRows" :caption="climbersCaption" color="#20b2c8" dense />
    <BarListCard
      label="Most core-hours per job"
      :rows="heavyRows"
      :caption="`allocated core-hours per job, among the tools listed by ${order === 'jobs' ? 'jobs' : 'core-hours'}`"
      color="#f4761f"
      dense
      class="flex-1"
    />
  </div>
  </div>
</template>
