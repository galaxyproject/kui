<script setup lang="ts">
import { computed } from 'vue';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from '@lucide/vue';
import MonthPicker from './MonthPicker.vue';
import { monthLabel, shiftMonth } from '../../lib/format';
import { rangeLength, shiftRange, type MonthRange } from '../../lib/useMonthRange';

const props = defineProps<{
  months: string[];
  modelValue: MonthRange;
}>();

const emit = defineEmits<{ 'update:modelValue': [MonthRange] }>();

// Spans, not counts: "1 yr" reads naturally as May 2025 – May 2026, which is
// the 13 points a same-month year-over-year comparison needs.
const PRESETS = [
  { label: '1 yr', monthsBack: 13 },
  { label: '2 yr', monthsBack: 25 },
  { label: 'All', monthsBack: Number.POSITIVE_INFINITY },
];

const last = computed(() => props.months[props.months.length - 1] ?? '');

// The From list may not exceed To (and vice versa) — an inverted range would
// silently render an empty dashboard.
const fromOptions = computed(() => props.months.filter((m) => m <= props.modelValue.to));
const toOptions = computed(() => props.months.filter((m) => m >= props.modelValue.from));

function applyPreset(monthsBack: number) {
  const start = Number.isFinite(monthsBack)
    ? props.months[Math.max(0, props.months.length - monthsBack)]
    : props.months[0];
  emit('update:modelValue', { from: start ?? last.value, to: last.value });
}

function activePreset(monthsBack: number): boolean {
  const start = Number.isFinite(monthsBack)
    ? props.months[Math.max(0, props.months.length - monthsBack)]
    : props.months[0];
  return props.modelValue.from === start && props.modelValue.to === last.value;
}

// Moves the whole range, keeping its length: by a month, so the headline
// month can step back, or by the range itself, to the previous year or
// quarter. Either stops at the ends of the data.
const length = computed(() => rangeLength(props.months, props.modelValue));
const periodLabel = computed(() => `${length.value} month${length.value === 1 ? '' : 's'}`);
const canShift = (step: number) => shiftRange(props.months, props.modelValue, step) !== null;
function shift(step: number) {
  const shifted = shiftRange(props.months, props.modelValue, step);
  if (shifted) emit('update:modelValue', shifted);
}

// Common spans ending at the To month, offered in both month pickers. Year
// spans count both ends, as the presets do: three years are 37 months.
const PERIODS = [
  { label: '3M', months: 3, name: 'Last 3 months' },
  { label: 'YTD', months: null, name: 'Year to date' },
  { label: '3Y', months: 37, name: 'Three years' },
  { label: '5Y', months: 61, name: 'Five years' },
];
const periods = computed(() => {
  const to = props.modelValue.to;
  const first = props.months[0] ?? to;
  return PERIODS.map(({ label, months, name }) => {
    const start = months === null ? `${to.slice(0, 4)}-01` : shiftMonth(to, -(months - 1));
    const from = start < first ? first : start;
    return {
      label,
      title: `${name}: ${monthLabel(from)} to ${monthLabel(to)}`,
      range: { from, to },
      active: props.modelValue.from === from,
    };
  });
});
const periodsHeading = computed(() => `Ending ${monthLabel(props.modelValue.to)}`);

const STEP_CLASS =
  'rounded-md border border-galaxy-border bg-white p-1 text-galaxy-primary hover:bg-galaxy-bg disabled:cursor-not-allowed disabled:opacity-40';
const backSteps = computed(() => [
  { months: -length.value, icon: ChevronsLeft, label: `Shift range back ${periodLabel.value}` },
  { months: -1, icon: ChevronLeft, label: 'Shift range back a month' },
]);
const forwardSteps = computed(() => [
  { months: 1, icon: ChevronRight, label: 'Shift range forward a month' },
  { months: length.value, icon: ChevronsRight, label: `Shift range forward ${periodLabel.value}` },
]);

function update(key: keyof MonthRange, value: string) {
  emit('update:modelValue', { ...props.modelValue, [key]: value });
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-3">
    <div class="flex gap-1">
      <button
        v-for="step in backSteps"
        :key="step.label"
        type="button"
        :class="STEP_CLASS"
        :disabled="!canShift(step.months)"
        :aria-label="step.label"
        :title="step.label"
        @click="shift(step.months)"
      >
        <component :is="step.icon" class="size-4" aria-hidden="true" />
      </button>
    </div>

    <div class="flex items-center gap-2">
      <span id="range-from" class="text-sm text-galaxy-muted">From</span>
      <MonthPicker
        :model-value="modelValue.from"
        :months="fromOptions"
        labelledby="range-from"
        :periods="periods"
        :periods-heading="periodsHeading"
        @update:model-value="update('from', $event)"
        @period="emit('update:modelValue', $event)"
      />
    </div>

    <div class="flex items-center gap-2">
      <span id="range-to" class="text-sm text-galaxy-muted">To</span>
      <MonthPicker
        :model-value="modelValue.to"
        :months="toOptions"
        labelledby="range-to"
        :periods="periods"
        :periods-heading="periodsHeading"
        @update:model-value="update('to', $event)"
        @period="emit('update:modelValue', $event)"
      />
    </div>

    <div class="flex gap-1">
      <button
        v-for="step in forwardSteps"
        :key="step.label"
        type="button"
        :class="STEP_CLASS"
        :disabled="!canShift(step.months)"
        :aria-label="step.label"
        :title="step.label"
        @click="shift(step.months)"
      >
        <component :is="step.icon" class="size-4" aria-hidden="true" />
      </button>
    </div>

    <div class="flex gap-1">
      <button
        v-for="preset in PRESETS"
        :key="preset.label"
        type="button"
        class="rounded-md px-3 py-1 text-sm font-bold transition-colors"
        :class="
          activePreset(preset.monthsBack)
            ? 'bg-galaxy-primary text-white'
            : 'bg-white text-galaxy-primary border border-galaxy-border hover:bg-galaxy-bg'
        "
        @click="applyPreset(preset.monthsBack)"
      >
        {{ preset.label }}
      </button>
    </div>
  </div>
</template>
