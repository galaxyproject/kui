<script setup lang="ts">
import { computed } from 'vue';
import {
  Database,
  FolderClock,
  PlayCircle,
  Workflow as WorkflowIcon,
  Wrench,
} from '@lucide/vue';
import DateRangePicker from '../controls/DateRangePicker.vue';
import GroupedBarChart from '../charts/GroupedBarChart.vue';
import LineChart from '../charts/LineChart.vue';
import StackedBarChart from '../charts/StackedBarChart.vue';
import ChartCard from '../cards/ChartCard.vue';
import GaugeCard from '../cards/GaugeCard.vue';
import InsetStatCard from '../cards/InsetStatCard.vue';
import SparkStatCard from '../cards/SparkStatCard.vue';
import StatCard from '../cards/StatCard.vue';
import TopToolsCard from '../cards/TopToolsCard.vue';
import { useMonthRange } from '../../lib/useMonthRange';
import { bytes, compact, dayLabel, integer, monthLabel, percent, shiftMonth } from '../../lib/format';
import { storageForRange } from '../../lib/storage';
import { GALAXY_ACCENT, GALAXY_DARK, GALAXY_PRIMARY, INSET_MAX_MONTHS } from '../../lib/echarts';
import {
  average,
  deltaByMonth,
  hasData,
  latest,
  latestInSeries,
  monthKeys,
  movingAverageByMonth,
  newestWithYearChange,
  outcomeShares,
  failureAverage,
  percentChange,
  precedingWindow,
  recordsAt,
  retentionSeries,
  series,
  sliceRange,
  sum,
  ratioSeries,
  valueAt,
  type MetricKey,
} from '../../lib/metrics';
import type { Snapshot } from '../../lib/types';

const props = defineProps<{ snapshot: Snapshot }>();

const allMonths = props.snapshot.months.map((record) => record.month);
const range = useMonthRange(allMonths);

const rows = computed(() => sliceRange(props.snapshot.months, range.value.from, range.value.to));
const months = computed(() => monthKeys(rows.value));

const has = (key: MetricKey) => computed(() => hasData(rows.value, key));
const hasUsers = has('new_registrations');
const hasJobs = has('month_jobs');
const hasUsage = has('total_datasets');

const hasCompute = has('allocated_core_hours');
const toolSources = props.snapshot.tools ? [props.snapshot.tools] : [];
const hasTools = computed(() =>
  toolSources.some((tools) => tools.months.some((m) => m >= range.value.from && m <= range.value.to)),
);

const storageObservations = props.snapshot.storage ?? [];
const storage = computed(() => storageForRange(storageObservations, range.value.to));
const storageCaption = computed(() => {
  if (!storage.value) return '';
  return `as of ${dayLabel(storage.value.observed_at)}`;
});

const totalRegistered = computed(() => latest(rows.value, 'total_registered'));
const avgNewRegistrations = computed(() => average(series(rows.value, 'new_registrations')));

const engagedAverage = computed(() => average(series(rows.value, 'engaged')));
const engagedDayPlusAverage = computed(() => average(series(rows.value, 'engaged_day_plus')));

const totalJobs = computed(() => latest(rows.value, 'total_jobs'));
const monthJobsAverage = computed(() => average(series(rows.value, 'month_jobs')));
const monthJobsTotal = computed(() => sum(series(rows.value, 'month_jobs')));
const newUserJobsShare = computed(() => average(ratioSeries(rows.value, 'by_new_users', 'month_jobs')));
const newUserJobsTotal = computed(() => sum(series(rows.value, 'by_new_users')));
const newUserDayPlusJobsShare = computed(() =>
  average(ratioSeries(rows.value, 'by_new_users_engaged_day_plus', 'month_jobs')),
);
const newUserDayPlusJobsTotal = computed(() => sum(series(rows.value, 'by_new_users_engaged_day_plus')));

const YEAR = -12;

const coreHoursAverage = computed(() => average(series(rows.value, 'allocated_core_hours')));
const coreHoursTotal = computed(() => sum(series(rows.value, 'allocated_core_hours')));

// Cumulative counters are reported as what was created that month; the running
// total moves to the caption, where it stays available without dominating.
const GROWTH_METRICS: { label: string; key: MetricKey; icon: unknown }[] = [
  { label: 'Datasets', key: 'total_datasets', icon: Database },
  { label: 'Histories', key: 'total_histories', icon: FolderClock },
  { label: 'Workflows', key: 'total_workflows', icon: WorkflowIcon },
  { label: 'Workflow invocations', key: 'total_workflow_invocations', icon: PlayCircle },
];

const growthCards = computed(() =>
  GROWTH_METRICS.map(({ label, key, icon }) => {
    const byMonth = deltaByMonth(props.snapshot.months, key);
    const deltas = months.value.map((month) => byMonth.get(month) ?? null);
    const newest = latestInSeries(months.value, deltas);
    const runningTotal = latest(rows.value, key);

    // The month a year before the newest one usually sits outside the range,
    // which is why this reads from the whole-snapshot map.
    const priorMonth = newest ? shiftMonth(newest.month, YEAR) : null;
    const change = newest
      ? percentChange(newest.value, priorMonth ? (byMonth.get(priorMonth) ?? null) : null)
      : null;

    return {
      key,
      label,
      icon,
      values: deltas,
      value: newest ? `${newest.value >= 0 ? '+' : ''}${compact(newest.value)}` : '—',
      caption: newest
        ? `in ${monthLabel(newest.month)} · ${compact(runningTotal?.value ?? null)} total`
        : 'no change data in range',
      change:
        change === null || !priorMonth
          ? null
          : { percent: change, label: `vs ${monthLabel(priorMonth)}` },
    };
  }),
);

// Averages are compared against the equally long stretch before the selected
// range, so the figure moves when the reader changes the range — the chip
// names the window to keep that honest.
const priorWindow = computed(() => precedingWindow(allMonths, range.value.from, range.value.to));

function averageChange(key: MetricKey) {
  const window = priorWindow.value;
  if (!window) return null;
  const current = average(series(rows.value, key));
  const prior = average(series(sliceRange(props.snapshot.months, window.from, window.to), key));
  const change = percentChange(current, prior);
  if (change === null) return null;
  return { percent: change, label: `vs avg. ${monthLabel(window.from)}–${monthLabel(window.to)}` };
}

/** Like averageChange, for the mean monthly share `numerator / denominator`. */
function shareChange(numerator: MetricKey, denominator: MetricKey) {
  const window = priorWindow.value;
  if (!window) return null;
  const current = average(ratioSeries(rows.value, numerator, denominator));
  const prior = average(ratioSeries(sliceRange(props.snapshot.months, window.from, window.to), numerator, denominator));
  const change = percentChange(current, prior);
  if (change === null) return null;
  return { percent: change, label: `vs avg. ${monthLabel(window.from)}–${monthLabel(window.to)}` };
}

// Not a cumulative counter but a point-in-time inventory, so it keeps its
// absolute value rather than becoming a delta.
const toolsInstalled = computed(() => latest(rows.value, 'tool_installs'));

// Green keeps engagement apart from the dark registrations bars beside it.
const ENGAGED_GREEN = '#5ba85f';

// Months with the gxrdb split show new and returning accounts; other months
// keep the legacy engaged count as one unsplit bar.
const hasEngagement = has('engaged_new');
// The gauge compares like with like: only months that have the split, and
// engaged accounts counted the same way (imported jobs aside).
const splitRows = computed(() => rows.value.filter((record) => record.engagement?.engaged_new != null));
const engagedNewAverage = computed(() => average(series(splitRows.value, 'engaged_new')));
const engagedSplitAverage = computed(() =>
  average(splitRows.value.map((r) => r.engagement!.engaged_new! + (r.engagement!.engaged_returning ?? 0))),
);
const registrationsSplitAverage = computed(() => average(series(splitRows.value, 'new_registrations')));
const engagedBars = computed(() => {
  if (!hasEngagement.value) {
    return [{ name: 'Engaged users', values: series(rows.value, 'engaged'), color: ENGAGED_GREEN }];
  }
  const split = (record: (typeof rows.value)[number]) => record.engagement?.engaged_new != null;
  return [
    { name: 'Returning engaged accounts', values: rows.value.map((r) => (split(r) ? r.engagement!.engaged_returning : null)), color: ENGAGED_GREEN, group: 'Engaged users' },
    { name: 'New engaged accounts', values: rows.value.map((r) => (split(r) ? r.engagement!.engaged_new : null)), color: '#2f6f3a', group: 'Engaged users' },
    { name: 'Engaged users (no split)', values: rows.value.map((r) => (split(r) ? null : (r.users?.engaged ?? null))), color: '#a9cfab', group: 'Engaged users' },
  ];
});

const jobsSubtitle = computed(() =>
  [
    hasCompute.value ? 'dashed outline: allocated core-hours' : '',
    months.value.length <= INSET_MAX_MONTHS ? 'pale inner bar: same month a year earlier' : '',
  ]
    .filter(Boolean)
    .join('; '),
);

const outcomes = computed(() => outcomeShares(rows.value));
// Shares of finished jobs exclude jobs users deleted, so they read higher than
// the legacy share of all jobs; each average keeps to one of the two.
const failedAverage = computed(() => failureAverage(outcomes.value.failed, outcomes.value.finished));
const newUsersFailedAverage = computed(() =>
  failureAverage(outcomes.value.newUsers, outcomes.value.newUsersFinished),
);
const mixedOutcomes = computed(() => {
  const present = outcomes.value.finished.filter((_, i) => outcomes.value.failed[i] !== null);
  return present.includes(true) && present.includes(false);
});
const failureCaption = computed(() => {
  if (failedAverage.value.basis === 'all') return 'of all jobs';
  return mixedOutcomes.value ? 'of finished jobs, months with a breakdown' : 'of finished jobs';
});
// Finished jobs leave out jobs users deleted, so these shares read higher
// than the older share of all jobs.
const failuresCaption = computed(() =>
  failedAverage.value.basis === newUsersFailedAverage.value.basis
    ? failureCaption.value
    : `${failureCaption.value}; new users: of all their jobs`,
);

// Loyalty: accounts registered at least `months` before the month's end that
// ran a job in the trailing `window` months, which lengthens with the age.
const LOYALTY: { key: MetricKey; months: number; age: string; window: number; color: string }[] = [
  { key: 'loyal_6m', months: 6, age: '6+ months', window: 1, color: '#a3d3a6' },
  { key: 'loyal_12m', months: 12, age: '1+ year', window: 3, color: '#7cbf81' },
  { key: 'loyal_24m', months: 24, age: '2+ years', window: 3, color: '#5ba85f' },
  { key: 'loyal_36m', months: 36, age: '3+ years', window: 6, color: '#418c49' },
  { key: 'loyal_60m', months: 60, age: '5+ years', window: 6, color: '#2f6f3a' },
  { key: 'loyal_120m', months: 120, age: '10+ years', window: 12, color: '#1f4f29' },
];
const activeIn = (window: number, month: string) =>
  window === 1 ? `ran a job in ${monthLabel(month)}` : `ran a job in the ${window} months to ${monthLabel(month)}`;
const hasLoyalty = has('loyal_6m');
const loyaltyCards = computed(() =>
  LOYALTY.flatMap(({ key, months, age, window }) => {
    const entry = newestWithYearChange(props.snapshot.months, rows.value, key);
    if (!entry) return [];
    return [{
      label: `Accounts ${age} old`,
      value: compact(entry.value),
      caption: `registered by ${monthLabel(shiftMonth(entry.month, -months))}; ${activeIn(window, entry.month)}`,
      change: entry.change === null ? null : { percent: entry.change, label: `vs ${monthLabel(entry.priorMonth)}` },
    }];
  }),
);
const LOYALTY_COLUMNS = ['', 'sm:grid-cols-1', 'sm:grid-cols-2', 'sm:grid-cols-3', 'sm:grid-cols-2 xl:grid-cols-4', 'sm:grid-cols-3 xl:grid-cols-5', 'sm:grid-cols-3 xl:grid-cols-6'];
const loyaltyColumns = computed(() => LOYALTY_COLUMNS[loyaltyCards.value.length]);
const loyaltyLines = computed(() =>
  LOYALTY.map(({ key, age, window, color }) => ({
    name: `${age} old, active ${window === 1 ? 'that month' : `within ${window} months`}`,
    values: series(rows.value, key),
    color,
  })).filter((line) => line.values.some((value) => value !== null)),
);
const hasHabits = has('engaged_12m');
// Most regular at the bottom of each bar.
const habitBars = computed(() => [
  { name: '7–12 months', values: series(rows.value, 'active_7_12_months'), color: '#1f4f29' },
  { name: '4–6 months', values: series(rows.value, 'active_4_6_months'), color: '#418c49' },
  { name: '2–3 months', values: series(rows.value, 'active_2_3_months'), color: '#7cbf81' },
  { name: '1 month', values: series(rows.value, 'active_1_month'), color: '#bfe0c1' },
]);
const retention = computed(() => latestInSeries(months.value, retentionSeries(props.snapshot.months, rows.value)));
const retentionYearBefore = computed(() => {
  if (!retention.value) return null;
  const prior = recordsAt(props.snapshot.months, [shiftMonth(retention.value.month, YEAR)]);
  return retentionSeries(props.snapshot.months, prior)[0];
});
const retentionCaption = computed(() => {
  if (!retention.value) return 'no data in range';
  const yearBefore = shiftMonth(retention.value.month, YEAR);
  const prior = retentionYearBefore.value === null ? '' : `; ${percent(retentionYearBefore.value)} a year earlier`;
  return `of accounts active in the 12 months to ${monthLabel(yearBefore)} were active again in the 12 months to ${monthLabel(retention.value.month)}${prior}`;
});
const regular = computed(() => {
  const newest = latestInSeries(months.value, series(rows.value, 'engaged_12m'));
  if (!newest) return null;
  const record = rows.value.find((r) => r.month === newest.month)!;
  const often = [valueAt(record, 'active_4_6_months'), valueAt(record, 'active_7_12_months')];
  return {
    month: newest.month,
    value: often.some((v) => v === null) ? null : often[0]! + often[1]!,
    max: newest.value,
  };
});

// The headline strip: the newest month in range for each figure, compared
// with the same month a year earlier.
const HEADLINES: { label: string; key: MetricKey; caption: (month: string) => string }[] = [
  { label: 'Registered accounts', key: 'total_registered', caption: (m) => `total as of ${monthLabel(m)}` },
  { label: 'Monthly engaged users', key: 'engaged', caption: (m) => `ran a job in ${monthLabel(m)}` },
  { label: 'Monthly jobs', key: 'month_jobs', caption: (m) => `created in ${monthLabel(m)}` },
  { label: 'Monthly core-hours', key: 'allocated_core_hours', caption: (m) => `allocated in ${monthLabel(m)}` },
];
const headlines = computed(() =>
  HEADLINES.flatMap(({ label, key, caption }) => {
    const entry = newestWithYearChange(props.snapshot.months, rows.value, key);
    if (!entry) return [];
    return [{
      key,
      label,
      value: compact(entry.value),
      caption: caption(entry.month),
      change: entry.change === null ? null : { percent: entry.change, label: `vs ${monthLabel(entry.priorMonth)}` },
    }];
  }),
);
// Same order as the network page: totals first, then the monthly figures.
const headlineCards = computed(() => {
  const cards: { label: string; value: string; caption: string; change: { percent: number; label: string } | null }[] = [
    ...headlines.value,
  ];
  if (storage.value) {
    const position = headlines.value.findIndex((card) => card.key === 'total_registered') + 1;
    cards.splice(position, 0, { label: 'Data held', value: bytes(storage.value.known_bytes), caption: storageCaption.value, change: null });
  }
  return cards;
});
const HEADLINE_COLUMNS = ['', 'lg:grid-cols-1', 'lg:grid-cols-2', 'lg:grid-cols-3', 'lg:grid-cols-4', 'lg:grid-cols-5'];
const headlineColumns = computed(() => HEADLINE_COLUMNS[headlines.value.length + (storage.value ? 1 : 0)]);

function asOf(entry: { month: string } | null): string {
  return entry ? `as of ${monthLabel(entry.month)}` : 'no data in range';
}

// Year-over-year context for the monthly-flow charts. The comparison months
// usually sit outside the selected range, so they are read straight from the
// snapshot rather than from `rows`.
const priorYearRows = computed(() =>
  recordsAt(
    props.snapshot.months,
    months.value.map((month) => shiftMonth(month, YEAR)),
  ),
);

function priorYearSeries(key: MetricKey) {
  return series(priorYearRows.value, key);
}

// Smoothed over the whole snapshot, then clipped, so the line covers the whole
// visible range instead of starting a year in.
function trendSeries(key: MetricKey) {
  const byMonth = movingAverageByMonth(props.snapshot.months, key);
  return months.value.map((month) => byMonth.get(month) ?? null);
}

function yearOverYear(bySeries: Record<string, MetricKey>) {
  return {
    offsetMonths: YEAR,
    bySeries: Object.fromEntries(
      Object.entries(bySeries).map(([name, key]) => [name, series(priorYearRows.value, key)]),
    ),
  };
}
</script>

<template>
  <div class="space-y-12">
    <div class="card flex flex-wrap items-center justify-between gap-4">
      <DateRangePicker v-model="range" :months="allMonths" />
      <p class="text-xs text-galaxy-muted">
        {{ months.length }} month{{ months.length === 1 ? '' : 's' }} shown
      </p>
    </div>

    <p v-if="months.length === 0" class="card text-galaxy-muted">
      No data for the selected range.
    </p>

    <!-- Headline figures -->
    <section v-if="headlines.length" aria-label="Headline figures">
      <div :class="['grid gap-6 sm:grid-cols-2 sm:max-lg:[&>*:last-child:nth-child(odd)]:col-span-2', headlineColumns]">
        <StatCard
          v-for="card in headlineCards"
          :key="card.label"
          :label="card.label"
          :value="card.value"
          :caption="card.caption"
          :change="card.change"
          size="md"
        />
      </div>
    </section>

    <!-- Users -->
    <section v-if="hasUsers || hasLoyalty || hasHabits">
      <h2 class="section-heading">
        Users
        <span class="text-sm font-normal text-galaxy-muted">(engaged = ran a job)</span>
      </h2>
      <div v-if="hasUsers" class="grid gap-6 lg:grid-cols-3">
        <ChartCard
          class="lg:col-span-2"
          title="New registrations and engaged users per month"
          :subtitle="hasEngagement ? 'engaged split: new = registered that month; imported jobs not counted' : ''"
        >
          <GroupedBarChart
            :months="months"
            :bars="[{ name: 'New registrations', values: series(rows, 'new_registrations'), color: GALAXY_DARK }, ...engagedBars]"
            :comparison="
              yearOverYear({
                'New registrations': 'new_registrations',
                'Engaged users': 'engaged',
                'Engaged users (no split)': 'engaged',
              })
            "
            :trends="[
              { name: 'New registrations, 12-month trend', values: trendSeries('new_registrations'), color: GALAXY_DARK },
              { name: 'Engaged users, 12-month trend', values: trendSeries('engaged'), color: ENGAGED_GREEN },
            ]"
            height="h-80"
          />
        </ChartCard>
        <div class="grid content-start gap-6">
          <StatCard
            label="Avg. monthly new registrations"
            :value="integer(avgNewRegistrations)"
            caption="mean over selected range"
            :change="averageChange('new_registrations')"
            size="md"
          />
          <GaugeCard
            v-if="hasEngagement"
            label="Avg. new engaged users"
            :value="engagedNewAverage"
            :max="engagedSplitAverage"
            caption="of engaged users"
            :secondary="{ label: 'of new registrations', max: registrationsSplitAverage }"
          />
          <GaugeCard
            label="Avg. engaged >1 day"
            :value="engagedDayPlusAverage"
            :max="engagedAverage"
            caption="of engaged users"
          />
        </div>
      </div>

      <template v-if="hasLoyalty || hasHabits">
        <h3 :class="['mb-4 text-lg font-bold', hasUsers ? 'mt-10' : '']">Long-standing users</h3>
        <template v-if="hasLoyalty">
          <div :class="['grid gap-6', loyaltyColumns]">
            <StatCard
              v-for="card in loyaltyCards"
              :key="card.label"
              :label="card.label"
              :value="card.value"
              :caption="card.caption"
              :change="card.change"
              size="md"
            />
          </div>
          <div class="mt-6 grid gap-6 lg:grid-cols-3">
            <ChartCard
              :class="retention ? 'lg:col-span-2' : 'lg:col-span-3'"
              title="Active accounts by account age"
              subtitle="age at each month's end; each line counts accounts that ran a job within the stated months up to then"
            >
              <LineChart :months="months" :lines="loyaltyLines" height="h-80" />
            </ChartCard>
            <div v-if="retention" class="grid content-start gap-6">
              <StatCard
                label="12-month retention"
                :value="percent(retention.value)"
                :caption="retentionCaption"
                size="md"
              />
            </div>
          </div>
        </template>
        <div v-if="hasHabits" :class="['grid gap-6 lg:grid-cols-3', hasLoyalty ? 'mt-6' : '']">
          <ChartCard
            class="lg:col-span-2"
            title="Last year's engaged accounts by months active"
            subtitle="how many of the trailing 12 months each account ran a job in"
          >
            <StackedBarChart :months="months" :bars="habitBars" />
          </ChartCard>
          <div class="grid content-start gap-6">
            <GaugeCard
              v-if="regular"
              label="Active in 4 or more months"
              :value="regular.value"
              :max="regular.max"
              :caption="`of accounts active in the 12 months to ${monthLabel(regular.month)}`"
            />
          </div>
        </div>
      </template>
    </section>

    <!-- Jobs and compute -->
    <section v-if="hasJobs">
      <h2 class="section-heading">Jobs and compute</h2>
      <div class="grid gap-6 md:grid-cols-3">
        <InsetStatCard
          label="Jobs"
          :insets="[
            { label: 'Monthly average', value: compact(monthJobsAverage) },
            { label: 'Total in range', value: compact(monthJobsTotal) },
          ]"
          :caption="totalJobs ? `${compact(totalJobs.value)} in all as of ${monthLabel(totalJobs.month)}` : ''"
          :change="averageChange('month_jobs')"
        />
        <InsetStatCard
          v-if="hasCompute"
          label="Allocated core-hours"
          :insets="[
            { label: 'Monthly average', value: compact(coreHoursAverage) },
            { label: 'Total in range', value: compact(coreHoursTotal) },
          ]"
          caption="runtime × allocated cores; months with data"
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
          :title="hasCompute ? 'Jobs and allocated core-hours per month' : 'Jobs per month'"
          :subtitle="jobsSubtitle"
        >
          <GroupedBarChart
            :months="months"
            :bars="[{ name: 'Number of jobs', values: series(rows, 'month_jobs'), color: GALAXY_ACCENT }]"
            :backdrop="
              hasCompute
                ? { name: 'Allocated core-hours', values: series(rows, 'allocated_core_hours') }
                : null
            "
            :trend="trendSeries('month_jobs')"
            :height="hasCompute ? 'h-[28rem]' : 'h-72'"
            :comparison="
              yearOverYear({
                'Number of jobs': 'month_jobs',
                'Allocated core-hours': 'allocated_core_hours',
              })
            "
            :ghost="priorYearSeries('month_jobs')"
            ghost-style="inset"
          />
        </ChartCard>
        <!-- Rows stretch with the chart card, so both columns end together. -->
        <div class="grid auto-rows-fr gap-6">
          <InsetStatCard
            label="Jobs by new users"
            :insets="[
              { label: 'Share of monthly jobs', value: percent(newUserJobsShare) },
              { label: 'Total in range', value: compact(newUserJobsTotal) },
            ]"
            caption="accounts registered in the month they ran the job"
            :change="shareChange('by_new_users', 'month_jobs')"
          />
          <InsetStatCard
            label="Jobs by new users engaged >1 day"
            :insets="[
              { label: 'Share of monthly jobs', value: percent(newUserDayPlusJobsShare) },
              { label: 'Total in range', value: compact(newUserDayPlusJobsTotal) },
            ]"
            caption="new accounts that ran jobs on more than one day that month"
            :change="shareChange('by_new_users_engaged_day_plus', 'month_jobs')"
          />
          <InsetStatCard
            label="Avg. failed jobs"
            :insets="[
              { label: 'All users', value: percent(failedAverage.value) },
              { label: 'New users', value: percent(newUsersFailedAverage.value) },
            ]"
            :caption="failuresCaption"
          />
        </div>
      </div>
    </section>

    <!-- Content -->
    <section v-if="hasUsage">
      <h2 class="section-heading">
        Content
        <span class="text-sm font-normal text-galaxy-muted">(created per month)</span>
      </h2>
      <div class="grid gap-6 sm:grid-cols-2 sm:max-xl:[&>*:last-child:nth-child(odd)]:col-span-2 xl:grid-cols-5">
        <SparkStatCard
          v-for="card in growthCards"
          :key="card.key"
          :label="card.label"
          :value="card.value"
          :caption="card.caption"
          :change="card.change"
          :months="months"
          :values="card.values"
          :color="GALAXY_PRIMARY"
          size="md"
        >
          <template #icon><component :is="card.icon" class="h-4 w-4" /></template>
        </SparkStatCard>
        <SparkStatCard
          label="Tools installed"
          :value="compact(toolsInstalled?.value ?? null)"
          :caption="asOf(toolsInstalled)"
          :months="months"
          :values="series(rows, 'tool_installs')"
          :color="GALAXY_PRIMARY"
          size="md"
        >
          <template #icon><Wrench class="h-4 w-4" /></template>
        </SparkStatCard>
      </div>
    </section>

    <!-- Tools -->
    <section v-if="hasTools">
      <h2 class="section-heading">Tools</h2>
      <TopToolsCard :sources="toolSources" :from="range.from" :to="range.to" />
    </section>
  </div>
</template>
