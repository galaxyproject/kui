<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { CalendarDays, ChevronLeft, ChevronRight } from '@lucide/vue';
import { monthLabel } from '../../lib/format';
import type { MonthRange } from '../../lib/useMonthRange';

const props = defineProps<{
  /** Selected month, YYYY-MM. */
  modelValue: string;
  /** The months that may be chosen, ascending. */
  months: string[];
  /** Id of the element naming this picker, e.g. its "From" label. */
  labelledby: string;
  /** Whole ranges offered under the months, e.g. the last three months. */
  periods?: { label: string; title: string; range: MonthRange; active: boolean }[];
  /** Names what the periods are anchored to, e.g. "Ending Nov 2026". */
  periodsHeading?: string;
}>();

const emit = defineEmits<{ 'update:modelValue': [string]; period: [MonthRange] }>();

const open = ref(false);
const root = ref<HTMLElement | null>(null);
const year = ref(Number(props.modelValue.slice(0, 4)));

const MONTH_NUMBERS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
const choosable = computed(() => new Set(props.months));
const years = computed(() => [...new Set(props.months.map((month) => Number(month.slice(0, 4))))]);
const firstYear = computed(() => years.value[0] ?? year.value);
const lastYear = computed(() => years.value[years.value.length - 1] ?? year.value);
const grid = computed(() =>
  MONTH_NUMBERS.map((number) => {
    const month = `${year.value}-${number}`;
    return { month, name: monthLabel(month).split(' ')[0], enabled: choosable.value.has(month) };
  }),
);

async function toggle() {
  open.value = !open.value;
  if (!open.value) return;
  year.value = Number(props.modelValue.slice(0, 4));
  await nextTick();
  root.value?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus();
}
function close(refocus = false) {
  open.value = false;
  if (refocus) root.value?.querySelector<HTMLButtonElement>('button')?.focus();
}
function choose(month: string) {
  emit('update:modelValue', month);
  close(true);
}
function choosePeriod(range: MonthRange) {
  emit('period', range);
  close(true);
}

// A click anywhere else closes the panel, as a native select would.
function onPointerDown(event: PointerEvent) {
  if (open.value && root.value && !root.value.contains(event.target as Node)) close();
}
onMounted(() => document.addEventListener('pointerdown', onPointerDown));
onBeforeUnmount(() => document.removeEventListener('pointerdown', onPointerDown));
</script>

<template>
  <div ref="root" class="relative" @keydown.esc="close(true)">
    <button
      type="button"
      class="flex items-center gap-2 rounded-md border border-galaxy-border bg-white px-2 py-1 text-sm hover:bg-galaxy-bg"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :aria-labelledby="`${labelledby} ${labelledby}-value`"
      @click="toggle"
    >
      <span :id="`${labelledby}-value`" class="tabular-nums">{{ monthLabel(modelValue) }}</span>
      <CalendarDays class="size-4 text-galaxy-muted" aria-hidden="true" />
    </button>
    <div
      v-if="open"
      role="dialog"
      :aria-labelledby="labelledby"
      class="absolute left-0 top-full z-30 mt-1 w-60 rounded-lg border border-galaxy-border bg-white p-3 shadow-lg"
    >
      <div class="mb-2 flex items-center justify-between">
        <button
          type="button"
          class="rounded p-1 text-galaxy-primary hover:bg-galaxy-bg disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="year <= firstYear"
          aria-label="Previous year"
          @click="year--"
        >
          <ChevronLeft class="size-4" aria-hidden="true" />
        </button>
        <span class="text-sm font-bold tabular-nums" aria-live="polite">{{ year }}</span>
        <button
          type="button"
          class="rounded p-1 text-galaxy-primary hover:bg-galaxy-bg disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="year >= lastYear"
          aria-label="Next year"
          @click="year++"
        >
          <ChevronRight class="size-4" aria-hidden="true" />
        </button>
      </div>
      <div class="grid grid-cols-3 gap-1">
        <button
          v-for="cell in grid"
          :key="cell.month"
          type="button"
          :disabled="!cell.enabled"
          :aria-current="cell.month === modelValue ? 'true' : undefined"
          :aria-label="monthLabel(cell.month)"
          :class="[
            'rounded-md px-2 py-1.5 text-sm',
            cell.month === modelValue
              ? 'bg-galaxy-primary font-bold text-white'
              : 'text-galaxy-dark hover:bg-galaxy-bg disabled:cursor-not-allowed disabled:text-galaxy-muted/50 disabled:hover:bg-transparent',
          ]"
          @click="choose(cell.month)"
        >
          {{ cell.name }}
        </button>
      </div>
      <div v-if="periods?.length" class="mt-3 border-t border-galaxy-border pt-3">
        <div v-if="periodsHeading" class="mb-2 text-xs text-galaxy-muted">{{ periodsHeading }}</div>
        <div class="grid grid-cols-4 gap-1">
          <button
            v-for="period in periods"
            :key="period.label"
            type="button"
            :title="period.title"
            :aria-label="period.title"
            :aria-pressed="period.active"
            :class="[
              'rounded-md px-1 py-1 text-xs font-bold',
              period.active
                ? 'bg-galaxy-primary text-white'
                : 'border border-galaxy-border text-galaxy-primary hover:bg-galaxy-bg',
            ]"
            @click="choosePeriod(period.range)"
          >
            {{ period.label }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
