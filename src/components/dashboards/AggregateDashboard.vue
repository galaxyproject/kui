<script setup lang="ts">
import { computed } from 'vue';
import { ChevronRight } from '@lucide/vue';
import DateRangePicker from '../controls/DateRangePicker.vue';
import GroupedBarChart from '../charts/GroupedBarChart.vue';
import StackedBarChart from '../charts/StackedBarChart.vue';
import ChartCard from '../cards/ChartCard.vue';
import ServersTable from '../cards/ServersTable.vue';
import StatCard from '../cards/StatCard.vue';
import TopToolsCard from '../cards/TopToolsCard.vue';
import { useMonthRange } from '../../lib/useMonthRange';
import { bytes, compact, dayLabel, monthLabel, shiftMonth } from '../../lib/format';
import { withBase } from '../../lib/paths';
import { GALAXY_DARK } from '../../lib/echarts';
import { storageForRange } from '../../lib/storage';
import {
  failureShareByServer,
  headlineTotal,
  mixedMonths,
  networkPriorSeries,
  networkSeries,
  seriesByServer,
  storageTotal,
  unifiedMonths,
  type AggregateInput,
} from '../../lib/aggregate';
import { hasData, latest, percentChange, recordsAt, sliceRange, trailingAverage, valueAt, type MetricKey } from '../../lib/metrics';

const props = defineProps<{ inputs: AggregateInput[] }>();

const allMonths = unifiedMonths(props.inputs);
const range = useMonthRange(allMonths);

const months = computed(() =>
  allMonths.filter((month) => month >= range.value.from && month <= range.value.to),
);

// Each figure sums every server's newest month in range. Servers report on
// their own schedules, so a mixed set of months is named rather than hidden.
const HEADLINES: { key: MetricKey; label: string; caption: (month: string) => string }[] = [
  { key: 'total_registered', label: 'Registered accounts', caption: (m) => `total as of ${monthLabel(m)}` },
  { key: 'engaged', label: 'Monthly engaged users', caption: (m) => `ran a job in ${monthLabel(m)}` },
  { key: 'month_jobs', label: 'Monthly jobs', caption: (m) => `created in ${monthLabel(m)}` },
  { key: 'allocated_core_hours', label: 'Monthly core-hours', caption: (m) => `allocated in ${monthLabel(m)}` },
];

const headlines = computed(() =>
  HEADLINES.flatMap(({ key, label, caption }) => {
    const total = headlineTotal(props.inputs, range.value.from, range.value.to, key);
    if (!total.contributions.length) return [];
    const change = percentChange(total.total, total.prior);
    const parts = [
      mixedMonths(total) ? 'newest month per server; see Servers' : caption(total.contributions[0].month),
      total.missing.length ? `no data: ${total.missing.join(', ')}` : '',
    ];
    return [{
      key,
      label,
      value: compact(total.total),
      caption: parts.filter(Boolean).join(' · '),
      change: change === null ? null : { percent: change, label: 'vs a year earlier' },
    }];
  }),
);

const storage = computed(() => storageTotal(props.inputs, range.value.to));
const storageCaption = computed(() => {
  const dates = new Set(storage.value.contributions.map((c) => c.observation.observed_at.slice(0, 10)));
  const when = dates.size === 1 ? `as of ${dayLabel(storage.value.contributions[0].observation.observed_at)}` : 'newest per server; see Servers';
  return [when, storage.value.missing.length ? `no data: ${storage.value.missing.join(', ')}` : ''].filter(Boolean).join(' · ');
});
// Same order as the servers table: totals first, then the monthly figures.
const headlineCards = computed(() => {
  const cards: { key: string; label: string; value: string; caption: string; change: { percent: number; label: string } | null }[] = [
    ...headlines.value,
  ];
  if (storage.value.bytes !== null) {
    const position = cards.findIndex((card) => card.key === 'total_registered') + 1;
    cards.splice(position, 0, {
      key: 'data_held',
      label: 'Data held',
      value: bytes(storage.value.bytes),
      caption: storageCaption.value,
      change: null,
    });
  }
  return cards;
});
const headlineColumns = computed(
  () => ['', 'lg:grid-cols-1', 'lg:grid-cols-2', 'lg:grid-cols-3', 'lg:grid-cols-4', 'lg:grid-cols-5'][
    headlines.value.length + (storage.value.bytes !== null ? 1 : 0)
  ],
);

const serverRows = computed(() =>
  props.inputs.map(({ server, snapshot }) => {
    const inRange = sliceRange(snapshot.months, range.value.from, range.value.to);
    // One month for all monthly figures, so a lagging table shows as a gap
    // instead of an older figure under a newer month.
    const newestMonth = (['engaged', 'month_jobs', 'allocated_core_hours'] as const)
      .flatMap((key) => latest(inRange, key)?.month ?? [])
      .sort()
      .at(-1) ?? null;
    const record = inRange.find((r) => r.month === newestMonth);
    const inMonth = (key: MetricKey) => (record ? valueAt(record, key) : null);
    return {
      id: server.id,
      name: server.name,
      color: server.color,
      href: withBase(`/${server.id}/`),
      registered: latest(inRange, 'total_registered')?.value ?? null,
      engaged: inMonth('engaged'),
      jobs: inMonth('month_jobs'),
      coreHours: inMonth('allocated_core_hours'),
      dataHeld: storageForRange(snapshot.storage ?? [], range.value.to)?.known_bytes ?? null,
      dataHeldDate: storageForRange(snapshot.storage ?? [], range.value.to)?.observed_at ?? null,
      newestMonth,
    };
  }),
);

// Only sites that contribute gxrdb data have these; the rest are named rather
// than counted as zero.
function reporting(key: MetricKey) {
  return props.inputs.filter(({ snapshot }) => hasData(recordsAt(snapshot.months, months.value), key));
}
function reportingNote(reported: AggregateInput[]) {
  const missing = props.inputs.filter((input) => !reported.includes(input)).map(({ server }) => server.shortName);
  return `Reporting: ${reported.map(({ server }) => server.shortName).join(', ')}` +
    (missing.length ? `; no data yet: ${missing.join(', ')}` : '');
}
const computeReporting = computed(() => reporting('allocated_core_hours'));
const engagementReporting = computed(() => reporting('engaged_new'));
const toolReporting = computed(() =>
  props.inputs.filter(({ snapshot }) =>
    snapshot.tools?.months.some((m) => m >= range.value.from && m <= range.value.to),
  ),
);

// Matches the engaged users colour on the server pages.
const ENGAGED_GREEN = '#5ba85f';
const usersBars = computed(() => [
  { name: 'New registrations', values: networkSeries(props.inputs, months.value, 'new_registrations'), color: GALAXY_DARK },
  { name: 'Engaged users', values: networkSeries(props.inputs, months.value, 'engaged'), color: ENGAGED_GREEN },
]);
// Averaged over the whole history first, then clipped, so the line covers the
// whole visible range.
function networkTrend(key: MetricKey) {
  const averages = trailingAverage(networkSeries(props.inputs, allMonths, key));
  return months.value.map((month) => averages[allMonths.indexOf(month)] ?? null);
}
const usersTrends = computed(() => [
  { name: 'New registrations, 12-month trend', values: networkTrend('new_registrations'), color: GALAXY_DARK },
  { name: 'Engaged users, 12-month trend', values: networkTrend('engaged'), color: ENGAGED_GREEN },
]);
const usersComparison = computed(() => {
  return {
    offsetMonths: YEAR,
    bySeries: {
      'New registrations': networkPriorSeries(props.inputs, months.value, 'new_registrations'),
      'Engaged users': networkPriorSeries(props.inputs, months.value, 'engaged'),
    },
  };
});

const failureShare = computed(() => failureShareByServer(props.inputs, months.value));

function bars(seriesList: ReturnType<typeof seriesByServer>) {
  return seriesList.map((s) => ({ name: s.shortName, values: s.values, color: s.color }));
}

function byServer(key: MetricKey, inputs = props.inputs) {
  return bars(seriesByServer(inputs, months.value, key));
}

// Only the monthly-flow charts get a year-over-year line in the tooltip; on a
// cumulative counter it would report growth every month and say nothing.
const YEAR = -12;

function yearOverYear(key: MetricKey, inputs = props.inputs) {
  const priorMonths = months.value.map((month) => shiftMonth(month, YEAR));
  return {
    offsetMonths: YEAR,
    bySeries: Object.fromEntries(
      seriesByServer(inputs, priorMonths, key).map((s) => [s.shortName, s.values]),
    ),
  };
}

const contentTotals = computed(() =>
  (['total_datasets', 'total_workflows'] as const).map((key) => {
    const total = headlineTotal(props.inputs, range.value.from, range.value.to, key);
    return {
      key,
      label: key === 'total_datasets' ? 'Datasets' : 'Workflows',
      value: compact(total.total),
      caption: [
        mixedMonths(total)
          ? 'total, newest month per server'
          : total.contributions.length
            ? `total as of ${monthLabel(total.contributions[0].month)}`
            : 'no data in range',
        total.missing.length && total.contributions.length ? `no data: ${total.missing.join(', ')}` : '',
      ].filter(Boolean).join(' · '),
    };
  }),
);
</script>

<template>
  <div class="space-y-12">
    <div class="card flex flex-wrap items-center justify-between gap-4">
      <DateRangePicker v-model="range" :months="allMonths" />
      <p class="text-xs text-galaxy-muted">
        {{ months.length }} month{{ months.length === 1 ? '' : 's' }} shown
      </p>
    </div>

    <!-- Headline figures -->
    <section aria-label="Headline figures across all usegalaxy.* servers">
      <div :class="['grid gap-6 sm:grid-cols-2 sm:max-lg:[&>*:last-child:nth-child(odd)]:col-span-2', headlineColumns]">
        <StatCard
          v-for="card in headlineCards"
          :key="card.key"
          :label="card.label"
          :value="card.value"
          :caption="card.caption"
          :change="card.change"
          size="md"
        />
      </div>
    </section>

    <!-- Servers: collapsed by default; the headline strip leads -->
    <details class="group">
      <summary class="section-heading flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight class="h-5 w-5 transition-transform group-open:rotate-90" aria-hidden="true" />
        <h2 class="inline">
          Servers
          <span class="text-sm font-normal text-galaxy-muted">({{ serverRows.length }}, newest figures each)</span>
        </h2>
      </summary>
      <ServersTable :rows="serverRows" />
    </details>

    <!-- Users -->
    <section>
      <h2 class="section-heading">
        Users
        <span class="text-sm font-normal text-galaxy-muted">(engaged = ran a job)</span>
      </h2>
      <div class="grid gap-6 xl:grid-cols-2">
        <ChartCard
          class="xl:col-span-2"
          title="New registrations and engaged users per month"
          subtitle="all servers combined; per-server figures under Servers above"
        >
          <GroupedBarChart :months="months" :bars="usersBars" :trends="usersTrends" :comparison="usersComparison" />
        </ChartCard>
        <ChartCard
          v-if="engagementReporting.length"
          title="New engaged users"
          :subtitle="`registered that month; ${reportingNote(engagementReporting)}`"
        >
          <StackedBarChart
            :months="months"
            :bars="byServer('engaged_new', engagementReporting)"
            :comparison="yearOverYear('engaged_new', engagementReporting)"
          />
        </ChartCard>
      </div>
    </section>

    <!-- Jobs and compute -->
    <section>
      <h2 class="section-heading">Jobs and compute</h2>
      <div class="grid gap-6 xl:grid-cols-2">
        <ChartCard title="Jobs per month">
          <StackedBarChart :months="months" :bars="byServer('month_jobs')" :comparison="yearOverYear('month_jobs')" />
        </ChartCard>
        <ChartCard
          v-if="computeReporting.length"
          title="Allocated core-hours"
          :subtitle="`runtime × allocated cores, by job creation month; ${reportingNote(computeReporting)}`"
        >
          <StackedBarChart
            :months="months"
            :bars="byServer('allocated_core_hours', computeReporting)"
            :comparison="yearOverYear('allocated_core_hours', computeReporting)"
          />
        </ChartCard>
      </div>
    </section>

    <!-- Job outcomes -->
    <section>
      <h2 class="section-heading">Job outcomes</h2>
      <ChartCard
        title="Failed jobs per month"
        subtitle="share of finished jobs where a server reports the breakdown (user-deleted jobs left out, so it reads higher), otherwise of all jobs; dashed lines: each server's range average"
      >
        <GroupedBarChart
          :months="months"
          :bars="bars(failureShare)"
          :bar-averages="failureShare.map((s) => s.average)"
          percent-axis
          height="h-96"
        />
      </ChartCard>
    </section>

    <!-- Tools -->
    <section v-if="toolReporting.length">
      <h2 class="section-heading">Tools</h2>
      <p class="mb-4 text-sm text-galaxy-muted">{{ reportingNote(toolReporting) }}.</p>
      <TopToolsCard
        :sources="toolReporting.map(({ snapshot }) => snapshot.tools!)"
        :from="range.from"
        :to="range.to"
      />
    </section>

    <!-- Content -->
    <section>
      <h2 class="section-heading">Content</h2>
      <div class="grid gap-6 sm:grid-cols-2">
        <StatCard
          v-for="card in contentTotals"
          :key="card.key"
          :label="card.label"
          :value="card.value"
          :caption="card.caption"
          size="md"
        />
      </div>
    </section>
  </div>
</template>
