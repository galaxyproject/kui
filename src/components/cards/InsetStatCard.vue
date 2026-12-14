<script setup lang="ts">
import { computed } from 'vue';
import ChangeChip from './ChangeChip.vue';
import Sparkline from '../charts/Sparkline.vue';
import type { Series } from '../../lib/metrics';

const props = withDefaults(
  defineProps<{
    label: string;
    /** Related figures side by side, e.g. a monthly average and a total. */
    insets: { label: string; value: string }[];
    caption?: string;
    change?: { percent: number | null; label: string } | null;
    /** A figure not collected yet: muted, with a dashed outline. */
    placeholder?: boolean;
    /** A small line of the figure over the selected months, under the insets. */
    trend?: { months: string[]; values: Series; format?: (value: number) => string; color?: string } | null;
  }>(),
  { caption: '', change: null, placeholder: false, trend: null },
);

// Months before the first value or after the last would only draw blank
// space; gaps between values stay, as they are real gaps.
const trimmed = computed(() => {
  if (!props.trend) return null;
  const present = props.trend.values.flatMap((value, i) => (value === null ? [] : [i]));
  if (!present.length) return null;
  const [first, last] = [present[0], present[present.length - 1] + 1];
  return { ...props.trend, months: props.trend.months.slice(first, last), values: props.trend.values.slice(first, last) };
});
</script>

<template>
  <div
    :class="[
      'card flex flex-col gap-1',
      placeholder ? 'border border-dashed border-galaxy-muted/40 bg-transparent shadow-none' : '',
    ]"
  >
    <div class="text-sm text-galaxy-muted">{{ label }}</div>
    <div class="mt-1 grid grid-cols-2 gap-2">
      <div v-for="inset in insets" :key="inset.label" class="rounded-md bg-galaxy-bg px-3 py-2">
        <div class="text-xs text-galaxy-muted">{{ inset.label }}</div>
        <div class="text-xl font-bold tabular-nums">{{ inset.value }}</div>
      </div>
    </div>
    <Sparkline
      v-if="trimmed"
      :months="trimmed.months"
      :values="trimmed.values"
      v-bind="{ ...(trimmed.format ? { format: trimmed.format } : {}), ...(trimmed.color ? { color: trimmed.color } : {}) }"
    />
    <div v-if="caption" class="text-xs text-galaxy-muted">{{ caption }}</div>
    <ChangeChip v-if="change" :percent="change.percent" :label="change.label" />
  </div>
</template>
