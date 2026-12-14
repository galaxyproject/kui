<script setup lang="ts">
import { computed, ref } from 'vue';
import { Search, X } from '@lucide/vue';
import { compact, integer } from '../../lib/format';
import { rankTools, searchListed, type ToolOrder } from '../../lib/tools';
import type { ToolCounts } from '../../lib/types';

const props = defineProps<{ sources: ToolCounts[]; from: string; to: string }>();

const order = ref<ToolOrder>('jobs');
const ranked = computed(() => rankTools(props.sources, props.from, props.to, order.value));
// Searches only the tools listed, keeping each one's rank in the list.
const query = ref('');
const shown = computed(() => searchListed(ranked.value, query.value));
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
      <div class="flex flex-wrap items-center gap-2">
        <div v-if="ranked.length" class="relative">
          <Search class="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-galaxy-muted" aria-hidden="true" />
          <input
            v-model="query"
            type="search"
            placeholder="Search listed tools"
            aria-label="Search the listed tools"
            class="w-48 rounded-md border border-galaxy-border bg-white py-1 pl-7 pr-7 text-xs [&::-webkit-search-cancel-button]:hidden"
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
          <tr v-for="{ tool, rank } in shown" :key="tool.id" class="border-t border-galaxy-border">
            <td class="py-1 pr-2 text-right tabular-nums text-galaxy-muted">{{ rank }}</td>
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
