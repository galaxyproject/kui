<script setup lang="ts">
import ChangeChip from './ChangeChip.vue';
import Sparkline from '../charts/Sparkline.vue';
import type { Series } from '../../lib/metrics';

withDefaults(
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
      v-if="trend && trend.values.some((value) => value !== null)"
      :months="trend.months"
      :values="trend.values"
      v-bind="{ ...(trend.format ? { format: trend.format } : {}), ...(trend.color ? { color: trend.color } : {}) }"
    />
    <div v-if="caption" class="text-xs text-galaxy-muted">{{ caption }}</div>
    <ChangeChip v-if="change" :percent="change.percent" :label="change.label" />
  </div>
</template>
