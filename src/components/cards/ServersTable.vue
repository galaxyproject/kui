<script setup lang="ts">
import { bytes, compact, dayLabel, monthLabel } from '../../lib/format';

export interface ServerRow {
  id: string;
  name: string;
  color: string;
  href: string;
  registered: number | null;
  engaged: number | null;
  jobs: number | null;
  coreHours: number | null;
  dataHeld: number | null;
  /** When the storage level was observed. */
  dataHeldDate: string | null;
  /** Newest month with any figure in the selected range. */
  newestMonth: string | null;
}

defineProps<{ rows: ServerRow[] }>();
</script>

<template>
  <div class="card overflow-x-auto">
    <table class="w-full text-sm tabular-nums">
      <caption class="sr-only">Newest figures per server in the selected range</caption>
      <colgroup>
        <col />
      </colgroup>
      <colgroup span="2" />
      <colgroup span="4" />
      <thead class="text-left text-xs text-galaxy-muted">
        <tr>
          <th scope="col" rowspan="2" class="border-b border-galaxy-border py-2 pr-4 align-bottom font-normal">Server</th>
          <!-- The underline sits on an inner block so each group's line stops short of the next. -->
          <th scope="colgroup" colspan="2" class="pt-1 text-center font-semibold">
            <span class="mr-3 block border-b border-galaxy-border pb-1">Totals</span>
          </th>
          <th scope="colgroup" colspan="4" class="pt-1 text-center font-semibold">
            <span class="ml-3 block border-b border-galaxy-border pb-1">In the newest month</span>
          </th>
        </tr>
        <tr class="border-b border-galaxy-border">
          <th scope="col" class="py-2 pr-4 text-right font-normal">Registered accounts</th>
          <th scope="col" class="py-2 pr-4 text-right font-normal">Data held</th>
          <th scope="col" class="py-2 pr-4 text-right font-normal">Engaged users</th>
          <th scope="col" class="py-2 pr-4 text-right font-normal">Jobs</th>
          <th scope="col" class="py-2 pr-4 text-right font-normal">Core-hours</th>
          <th scope="col" class="py-2 text-right font-normal">Month</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.id" class="border-b border-galaxy-border last:border-0">
          <th scope="row" class="py-2 pr-4 text-left font-semibold">
            <a :href="row.href" class="inline-flex items-center gap-2 hover:underline">
              <span class="h-2.5 w-2.5 rounded-full" :style="{ backgroundColor: row.color }" aria-hidden="true" />
              {{ row.name }}
            </a>
          </th>
          <td class="py-2 pr-4 text-right">{{ compact(row.registered) }}</td>
          <td class="py-2 pr-4 text-right" :title="row.dataHeldDate ? `as of ${dayLabel(row.dataHeldDate)}` : undefined">
            {{ bytes(row.dataHeld) }}
          </td>
          <td class="py-2 pr-4 text-right">{{ compact(row.engaged) }}</td>
          <td class="py-2 pr-4 text-right">{{ compact(row.jobs) }}</td>
          <td class="py-2 pr-4 text-right">{{ compact(row.coreHours) }}</td>
          <td class="py-2 text-right text-galaxy-muted">{{ row.newestMonth ? monthLabel(row.newestMonth) : '—' }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
