<script setup lang="ts">
import { computed } from 'vue';
import Sparkline from '../charts/Sparkline.vue';
import ChangeChip from './ChangeChip.vue';
import type { Series } from '../../lib/metrics';

const VALUE_SIZE = { sm: 'text-xl', md: 'text-2xl', lg: 'text-3xl' } as const;

const props = withDefaults(
  defineProps<{
    label: string;
    /** Headline value; ignored when `insets` are given. */
    value?: string;
    /** Several related figures side by side in place of the single value. */
    insets?: { label: string; value: string; note?: string }[] | null;
    months: string[];
    values: Series;
    caption?: string;
    color?: string;
    size?: keyof typeof VALUE_SIZE;
    change?: { percent: number | null; label: string } | null;
    /** Sparkline tooltip value format; plain integers by default. */
    format?: (value: number) => string;
  }>(),
  { value: '', insets: null, caption: '', size: 'lg', change: null },
);

const valueClass = computed(() => VALUE_SIZE[props.size]);
</script>

<template>
  <div class="card flex flex-col gap-1">
    <div class="flex items-center gap-2 text-sm text-galaxy-muted">
      <slot name="icon" />
      <span>{{ label }}</span>
    </div>
    <div v-if="insets" class="mt-1 grid grid-cols-2 gap-2">
      <div v-for="inset in insets" :key="inset.label" class="rounded-md bg-galaxy-bg px-3 py-2">
        <div class="text-xs text-galaxy-muted">{{ inset.label }}</div>
        <div class="text-xl font-bold tabular-nums">
          {{ inset.value
          }}<span v-if="inset.note" class="ml-1 text-sm font-normal text-galaxy-muted">({{ inset.note }})</span>
        </div>
      </div>
    </div>
    <div v-else :class="['font-bold tabular-nums', valueClass]">{{ value }}</div>
    <div v-if="caption" class="text-xs text-galaxy-muted">{{ caption }}</div>
    <ChangeChip v-if="change" :percent="change.percent" :label="change.label" />
    <Sparkline :months="months" :values="values" :color="color" v-bind="format ? { format } : {}" />
  </div>
</template>
