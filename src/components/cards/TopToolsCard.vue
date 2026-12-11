<script setup lang="ts">
import { computed, ref } from 'vue';
import { compact, integer } from '../../lib/format';
import { rankTools, type ToolOrder } from '../../lib/tools';
import type { ToolCounts } from '../../lib/types';

const props = defineProps<{ sources: ToolCounts[]; from: string; to: string }>();

const order = ref<ToolOrder>('jobs');
const ranked = computed(() => rankTools(props.sources, props.from, props.to, order.value));
const ORDERS: { key: ToolOrder; label: string }[] = [
  { key: 'jobs', label: 'Jobs' },
  { key: 'coreHours', label: 'Core-hours' },
];
</script>

<template>
  <div class="card">
    <div class="mb-3 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 class="text-base font-bold">Top {{ ranked.length }} tools</h3>
        <p class="text-xs text-galaxy-muted">
          versions combined; uploads, conversions and collection operations excluded
        </p>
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
    <p v-if="ranked.length === 0" class="text-sm text-galaxy-muted">No tool data in the selected range.</p>
    <div v-else class="max-h-96 overflow-y-auto">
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
          <tr v-for="(tool, index) in ranked" :key="tool.id" class="border-t border-galaxy-border">
            <td class="py-1 pr-2 text-right tabular-nums text-galaxy-muted">{{ index + 1 }}</td>
            <td class="py-1" :title="tool.id">
              <span class="font-bold">{{ tool.name }}</span>
              <span v-if="tool.repository" class="ml-1 text-xs text-galaxy-muted">{{ tool.repository }}</span>
            </td>
            <td class="py-1 pl-2 text-right tabular-nums">{{ integer(tool.jobs) }}</td>
            <td class="py-1 pl-2 text-right tabular-nums">{{ compact(tool.coreHours) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
