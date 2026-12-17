<script setup lang="ts">
import { computed, ref } from 'vue';
import { ChevronRight } from '@lucide/vue';
import DateRangePicker from '../controls/DateRangePicker.vue';
import GroupedBarChart from '../charts/GroupedBarChart.vue';
import StackedBarChart from '../charts/StackedBarChart.vue';
import ChartCard from '../cards/ChartCard.vue';
import BarListCard from '../cards/BarListCard.vue';
import InsetStatCard from '../cards/InsetStatCard.vue';
import ServersTable from '../cards/ServersTable.vue';
import StatCard from '../cards/StatCard.vue';
import TopToolsCard from '../cards/TopToolsCard.vue';
import { GALAXY_PRIMARY, INSET_MAX_MONTHS } from '../../lib/echarts';
import { useMonthRange } from '../../lib/useMonthRange';
import { LOYALTY, loyaltyNote, USERS_COLORS, USERS_SECTIONS } from '../../lib/users';
import { bytes, compact, dayLabel, monthLabel, monthSpanNumeric, percent, shiftMonth } from '../../lib/format';
import { withBase } from '../../lib/paths';
import { storageForRange } from '../../lib/storage';
import {
  headlineTotal,
  mixedMonths,
  networkAverage,
  networkEngagedSplit,
  networkMatchedPriorSeries,
  networkPriorSeries,
  networkRetention,
  networkSeries,
  networkTotal,
  networkValueAt,
  networkYearChange,
  pooledShare,
  seriesByServer,
  storageTotal,
  unifiedMonths,
  type AggregateInput,
} from '../../lib/aggregate';
import {
  average,
  hasData,
  latest,
  percentChange,
  precedingWindow,
  recordsAt,
  sliceRange,
  trailingAverage,
  valueAt,
  type MetricKey,
} from '../../lib/metrics';

const props = defineProps<{ inputs: AggregateInput[] }>();

const allMonths = unifiedMonths(props.inputs);
const range = useMonthRange(allMonths);

const months = computed(() =>
  allMonths.filter((month) => month >= range.value.from && month <= range.value.to),
);

// Each figure sums every server's newest month in range. Servers report on
// their own schedules, so a mixed set of months is named rather than hidden.
// The strip names its month once; a figure from other months names its own.
const HEADLINES: { key: MetricKey; label: string; caption: string; lagging: (month: string) => string }[] = [
  { key: 'total_registered', label: 'Registered accounts', caption: 'in all', lagging: (m) => `in all as of ${monthLabel(m)}` },
  { key: 'engaged', label: 'Monthly engaged users', caption: 'ran a job that month', lagging: (m) => `ran a job in ${monthLabel(m)}` },
  { key: 'month_jobs', label: 'Monthly jobs', caption: 'created that month', lagging: (m) => `created in ${monthLabel(m)}` },
  { key: 'allocated_core_hours', label: 'Monthly core-hours', caption: 'allocated that month', lagging: (m) => `allocated in ${monthLabel(m)}` },
];

const headlineTotals = computed(() =>
  HEADLINES.flatMap((headline) => {
    const total = headlineTotal(props.inputs, range.value.from, range.value.to, headline.key);
    return total.contributions.length ? [{ ...headline, total }] : [];
  }),
);
const headlineMonth = computed(
  () => headlineTotals.value.flatMap(({ total }) => total.contributions.map((c) => c.month)).sort().at(-1) ?? null,
);
const headlinesMixed = computed(() => headlineTotals.value.some(({ total }) => mixedMonths(total)));

const headlines = computed(() =>
  headlineTotals.value.map(({ key, label, caption, lagging, total }) => {
    const change = percentChange(total.total, total.prior);
    const month = total.contributions[0].month;
    const parts = [
      mixedMonths(total) ? 'months differ by server; see Servers' : month === headlineMonth.value ? caption : lagging(month),
      total.missing.length ? `no data: ${total.missing.join(', ')}` : '',
    ];
    return {
      key,
      label,
      value: compact(total.total),
      caption: parts.filter(Boolean).join(' · '),
      change: change === null ? null : { percent: change, label: 'vs a year earlier' },
    };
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
      href: withBase(`/${server.id}/?${new URLSearchParams({ from: range.value.from, to: range.value.to })}`),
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

// The same chart as the server pages: engaged users split into returning and
// new accounts for servers that report the split, unsplit for the rest.
const engagedSplit = computed(() => networkEngagedSplit(props.inputs, months.value));
const usersBars = computed(() =>
  [
    { name: 'New registrations', values: networkSeries(props.inputs, months.value, 'new_registrations'), color: USERS_COLORS.registrations, shape: 'square' as const },
    { name: 'Returning users', values: engagedSplit.value.returning, color: USERS_COLORS.returning, group: 'Engaged users', shape: 'diamond' as const },
    { name: 'New users', values: engagedSplit.value.new, color: USERS_COLORS.new, group: 'Engaged users', shape: 'diamond' as const },
    { name: 'Engaged users (no split)', values: engagedSplit.value.unsplit, color: USERS_COLORS.unsplit, group: 'Engaged users', shape: 'diamond' as const },
  ].filter((bar) => bar.values.some((value) => value !== null)),
);
// Averaged over the whole history first, then clipped, so the line covers the
// whole visible range.
function networkTrend(key: MetricKey) {
  const averages = trailingAverage(networkSeries(props.inputs, allMonths, key));
  return months.value.map((month) => averages[allMonths.indexOf(month)] ?? null);
}
// The engaged trend follows the bars' total, split and unsplit together.
const engagedTotals = (() => {
  const split = networkEngagedSplit(props.inputs, allMonths);
  return allMonths.map((_, i) => {
    const parts = [split.returning[i], split.new[i], split.unsplit[i]];
    return parts.every((part) => part === null) ? null : parts.reduce<number>((total, part) => total + (part ?? 0), 0);
  });
})();
const engagedTrend = trailingAverage(engagedTotals);
const usersTrends = computed(() => [
  { name: 'Registrations, 12-month trend', values: networkTrend('new_registrations'), color: USERS_COLORS.registrationsTrend, shape: 'line' as const },
  {
    name: 'Engaged users, 12-month trend',
    values: months.value.map((month) => engagedTrend[allMonths.indexOf(month)] ?? null),
    color: USERS_COLORS.engagedTrend,
    shape: 'line' as const,
  },
]);
const usersComparison = computed(() => {
  return {
    offsetMonths: YEAR,
    bySeries: {
      'New registrations': networkPriorSeries(props.inputs, months.value, 'new_registrations'),
      'Returning users': networkPriorSeries(props.inputs, months.value, 'engaged_returning'),
      'New users': networkPriorSeries(props.inputs, months.value, 'engaged_new'),
      'All engaged users': networkPriorSeries(props.inputs, months.value, 'engaged'),
    },
  };
});

// The newest month in range that some server reports `key` for.
function newestReported(key: MetricKey) {
  return [...months.value].reverse().find((month) => networkValueAt(props.inputs, month, key) !== null) ?? null;
}
// The same 12-month comparison for every month in range, pooled over the
// servers reporting it, so the card follows the selected range.
const retentionInRange = computed(() => months.value.map((month) => networkRetention(props.inputs, month)?.share ?? null));
const retention = computed(() => {
  const month = [...months.value].reverse().find((m) => networkRetention(props.inputs, m)) ?? null;
  if (!month) return null;
  const now = networkRetention(props.inputs, month)!;
  const covered = months.value.filter((_, i) => retentionInRange.value[i] !== null);
  return {
    month,
    share: now.share,
    average: average(retentionInRange.value),
    averageLabel: `Avg ${monthSpanNumeric(covered[0], covered[covered.length - 1])}`,
    caption: caption(
      `Share of last year's users who came back this year. ${monthLabel(month)}: ${compact(now.retained)} of ${compact(now.base)}`,
      missingNote('retained_12m'),
    ),
  };
});
const loyalty = computed(() => {
  const month = newestReported('loyal_6m');
  if (!month) return null;
  const rows = LOYALTY.flatMap(({ key, age, window }) => {
    const value = networkValueAt(props.inputs, month, key);
    if (value === null) return [];
    return [{ label: age, note: loyaltyNote(window), value, display: compact(value), change: networkYearChange(props.inputs, month, key) }];
  });
  return {
    rows,
    changeLabel: `vs ${monthLabel(shiftMonth(month, YEAR))}`,
    caption: caption(
      `accounts registered at least that long before the end of ${monthLabel(month)} that ran a job in the period shown; site accounts summed across servers`,
      missingNote('loyal_6m'),
    ),
  };
});

// Range figures for the Jobs section. Each compares with the equally long
// stretch before the range, over the servers with data in both, so a server
// that started reporting in between does not read as growth.
const priorMonths = computed(() => {
  const window = precedingWindow(allMonths, range.value.from, range.value.to);
  return window ? allMonths.filter((month) => month >= window.from && month <= window.to) : null;
});
function rangeChange(key: MetricKey, figure: (inputs: AggregateInput[], months: string[]) => number | null) {
  const prior = priorMonths.value;
  if (!prior) return null;
  const both = props.inputs.filter(
    ({ snapshot }) =>
      hasData(recordsAt(snapshot.months, months.value), key) && hasData(recordsAt(snapshot.months, prior), key),
  );
  const change = percentChange(figure(both, months.value), figure(both, prior));
  if (change === null) return null;
  return { percent: change, label: `vs avg. ${monthLabel(prior[0])}–${monthLabel(prior[prior.length - 1])}` };
}
const averageChange = (key: MetricKey) => rangeChange(key, (inputs, m) => networkAverage(inputs, m, key));
const shareChange = (numerator: MetricKey, denominator: MetricKey) =>
  rangeChange(numerator, (inputs, m) => pooledShare(inputs, m, numerator, denominator));
function missingNote(key: MetricKey) {
  const missing = props.inputs.filter((input) => !reporting(key).includes(input)).map(({ server }) => server.shortName);
  return missing.length ? `no data: ${missing.join(', ')}` : '';
}
const caption = (...parts: string[]) => parts.filter(Boolean).join(' · ');

const JOBS_METRICS = [
  { key: 'month_jobs', label: 'Jobs' },
  { key: 'allocated_core_hours', label: 'Core-hours' },
] as const;
const jobsMetric = ref<(typeof JOBS_METRICS)[number]['key']>('month_jobs');
const jobsMetricOptions = computed(() =>
  JOBS_METRICS.filter(({ key }) => key === 'month_jobs' || computeReporting.value.length),
);
const jobsChartInputs = computed(() =>
  jobsMetric.value === 'allocated_core_hours' ? computeReporting.value : props.inputs,
);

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
    <section aria-labelledby="headline-month">
      <p v-if="headlineMonth" id="headline-month" class="mb-3 text-sm text-galaxy-muted">
        <template v-if="headlinesMixed">
          <span class="font-bold text-galaxy-dark">Newest month per server</span>, up to
          {{ monthLabel(headlineMonth) }} · across all usegalaxy.* servers, compared with a year earlier
        </template>
        <template v-else>
          <span class="font-bold text-galaxy-dark">{{ monthLabel(headlineMonth) }}</span>
          · the newest month in the selected range, across all usegalaxy.* servers, compared with
          {{ monthLabel(shiftMonth(headlineMonth, YEAR)) }}
        </template>
      </p>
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
      <div class="grid gap-6 lg:grid-cols-3">
        <ChartCard
          class="lg:col-span-2"
          title="New registrations and engaged users per month"
          :subtitle="
            engagementReporting.length
              ? `all servers combined; new and returning split: ${engagementReporting.map(({ server }) => server.shortName).join(', ')}; imported jobs not counted there`
              : 'all servers combined'
          "
        >
          <GroupedBarChart
            :months="months"
            :bars="usersBars"
            :trends="usersTrends"
            :comparison="usersComparison"
            :sections="USERS_SECTIONS"
            height="h-[38rem]"
          />
        </ChartCard>
        <!-- The list card takes the remaining height, so both columns end together. -->
        <div class="flex flex-col gap-6">
          <InsetStatCard
            label="Engaged >1 day"
            :insets="[
              { label: 'Of engaged users', value: percent(pooledShare(inputs, months, 'engaged_day_plus', 'engaged')) },
              { label: 'Monthly average', value: compact(networkAverage(inputs, months, 'engaged_day_plus')) },
            ]"
            :caption="caption('ran jobs on more than one day in the month', missingNote('engaged_day_plus'))"
            :change="averageChange('engaged_day_plus')"
          />
          <InsetStatCard
            v-if="retention"
            label="User retention"
            :insets="[
              { label: `YoY, ${monthLabel(retention.month)}`, value: percent(retention.share) },
              { label: retention.averageLabel, value: percent(retention.average) },
            ]"
            :trend="{ months, values: retentionInRange, format: percent, color: USERS_COLORS.new }"
            :caption="retention.caption"
          />
          <BarListCard
            v-if="loyalty"
            class="flex-1"
            label="Long-standing active accounts"
            :rows="loyalty.rows"
            :change-label="loyalty.changeLabel"
            :caption="loyalty.caption"
            :color="USERS_COLORS.new"
          />
        </div>
      </div>
    </section>

    <!-- Jobs and compute -->
    <section>
      <h2 class="section-heading">Jobs and compute</h2>
      <div class="grid gap-6 md:grid-cols-3">
        <InsetStatCard
          label="Jobs"
          :insets="[
            { label: 'Monthly average', value: compact(networkAverage(inputs, months, 'month_jobs')) },
            { label: 'Total in range', value: compact(networkTotal(inputs, months, 'month_jobs')) },
          ]"
          :caption="caption('average: sum of each server\'s monthly average', missingNote('month_jobs'))"
          :change="averageChange('month_jobs')"
        />
        <InsetStatCard
          v-if="computeReporting.length"
          label="Allocated core-hours"
          :insets="[
            { label: 'Monthly average', value: compact(networkAverage(inputs, months, 'allocated_core_hours')) },
            { label: 'Total in range', value: compact(networkTotal(inputs, months, 'allocated_core_hours')) },
          ]"
          :caption="caption('runtime × allocated cores', missingNote('allocated_core_hours'))"
          :change="averageChange('allocated_core_hours')"
        />
        <InsetStatCard
          label="GPU jobs"
          :insets="[
            { label: 'Monthly average', value: '—' },
            { label: 'Total in range', value: '—' },
          ]"
          caption="not collected yet: needs GPU job details from Galaxy"
          placeholder
        />
      </div>
      <div class="mt-6 grid gap-6 lg:grid-cols-3">
        <ChartCard
          class="lg:col-span-2"
          :title="jobsMetric === 'month_jobs' ? 'Jobs per month' : 'Allocated core-hours per month'"
          :subtitle="
            [
              jobsMetric === 'month_jobs'
                ? 'by server'
                : `runtime × allocated cores, by job creation month; ${reportingNote(computeReporting)}`,
              months.length <= INSET_MAX_MONTHS ? 'pale inner bar: the same servers a year earlier' : '',
            ]
              .filter(Boolean)
              .join('; ')
          "
        >
          <template v-if="jobsMetricOptions.length > 1" #actions>
            <div class="flex rounded-md border border-galaxy-border text-xs" role="group" aria-label="Show">
              <button
                v-for="option in jobsMetricOptions"
                :key="option.key"
                type="button"
                :aria-pressed="jobsMetric === option.key"
                :class="[
                  'px-3 py-1 first:rounded-l-md last:rounded-r-md',
                  jobsMetric === option.key ? 'bg-galaxy-primary text-white' : 'text-galaxy-dark hover:bg-galaxy-bg',
                ]"
                @click="jobsMetric = option.key"
              >
                {{ option.label }}
              </button>
            </div>
          </template>
          <StackedBarChart
            :months="months"
            :bars="byServer(jobsMetric, jobsChartInputs)"
            :comparison="yearOverYear(jobsMetric, jobsChartInputs)"
            :ghost="networkMatchedPriorSeries(jobsChartInputs, months, jobsMetric)"
            :ghost-color="GALAXY_PRIMARY"
            height="h-[28rem]"
          />
        </ChartCard>
        <!-- Rows stretch with the chart card, so both columns end together. -->
        <div class="grid auto-rows-fr gap-6">
          <InsetStatCard
            label="Jobs by new users"
            :insets="[
              { label: 'Share of monthly jobs', value: percent(pooledShare(inputs, months, 'by_new_users', 'month_jobs')) },
              { label: 'Total in range', value: compact(networkTotal(inputs, months, 'by_new_users', ['month_jobs'])) },
            ]"
            :caption="caption('accounts registered in the month they ran the job', missingNote('by_new_users'))"
            :change="shareChange('by_new_users', 'month_jobs')"
          />
          <InsetStatCard
            label="Jobs by new users engaged >1 day"
            :insets="[
              {
                label: 'Share of monthly jobs',
                value: percent(
                  pooledShare(inputs, months, 'by_new_users_engaged_day_plus', 'month_jobs', ['by_new_users']),
                ),
              },
              {
                label: 'Total in range',
                value: compact(
                  networkTotal(inputs, months, 'by_new_users_engaged_day_plus', ['month_jobs', 'by_new_users']),
                ),
              },
            ]"
            :caption="
              caption('new accounts that ran jobs on more than one day that month', missingNote('by_new_users_engaged_day_plus'))
            "
            :change="shareChange('by_new_users_engaged_day_plus', 'month_jobs')"
          />
          <InsetStatCard
            label="Avg. failed jobs"
            :insets="[
              { label: 'All users', value: percent(pooledShare(inputs, months, 'errored', 'month_jobs')) },
              { label: 'New users', value: percent(pooledShare(inputs, months, 'errored_by_new_users', 'by_new_users')) },
            ]"
            :caption="caption('of all jobs, as each server reports them monthly', missingNote('errored'))"
          />
        </div>
      </div>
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
