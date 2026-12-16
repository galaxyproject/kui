<script setup lang="ts">
import { computed } from 'vue';
import { signedPercent } from '../../lib/format';

export interface BarListRow {
  label: string;
  /** Qualifier under the label, e.g. the activity window it was counted over. */
  note?: string;
  value: number;
  display: string;
  /** Percent change against a comparison period, when there is one. */
  change?: number | null;
}

const props = withDefaults(
  defineProps<{
    label: string;
    rows: BarListRow[];
    caption?: string;
    changeLabel?: string;
    color?: string;
    /** Tighter spacing, for a card sharing a column with others. */
    dense?: boolean;
  }>(),
  { caption: '', changeLabel: '', color: '#5ba85f', dense: false },
);

const largest = computed(() => Math.max(...props.rows.map((row) => row.value), 0));
// Without changes to show, the label takes that column's room.
const hasChanges = computed(() => props.rows.some((row) => row.change != null));
const width = (value: number) => (largest.value > 0 ? `${(value / largest.value) * 100}%` : '0%');
</script>

<template>
  <div :class="['card flex flex-col', dense ? 'gap-2' : 'gap-3']">
    <div class="flex items-baseline justify-between gap-3">
      <div class="text-sm text-galaxy-muted">{{ label }}</div>
      <div v-if="changeLabel" class="text-xs text-galaxy-muted">{{ changeLabel }}</div>
    </div>
    <ul :class="['flex flex-col', dense ? 'gap-1' : 'gap-2']">
      <li
        v-for="row in rows"
        :key="row.label"
        :class="[
          'grid items-center gap-x-2',
          hasChanges ? 'grid-cols-[8.5rem_1fr_auto_3.5rem]' : 'grid-cols-[11.5rem_1fr_auto]',
        ]"
      >
        <div class="truncate" :title="row.note ? `${row.label} ${row.note}` : row.label">
          <span class="text-sm font-semibold">{{ row.label }}</span>
          <span v-if="row.note" class="ml-1 text-xs text-galaxy-muted">{{ row.note }}</span>
        </div>
        <div class="h-2 rounded-full bg-galaxy-bg" aria-hidden="true">
          <div class="h-2 rounded-full" :style="{ width: width(row.value), backgroundColor: color }" />
        </div>
        <div class="text-right text-sm font-bold tabular-nums">{{ row.display }}</div>
        <!-- Direction only, uncoloured, as in ChangeChip. -->
        <div v-if="hasChanges" class="text-right text-xs tabular-nums text-galaxy-muted">
          <template v-if="row.change != null">
            <span v-if="row.change !== 0" aria-hidden="true">{{ row.change > 0 ? '▲' : '▼' }}</span>
            {{ signedPercent(row.change) }}
          </template>
        </div>
      </li>
    </ul>
    <div v-if="caption" class="text-xs text-galaxy-muted">{{ caption }}</div>
  </div>
</template>
