<script setup lang="ts">
import { computed } from 'vue';
import {
  Database,
  FolderClock,
  PlayCircle,
  Workflow as WorkflowIcon,
  Wrench,
  Hammer,
  UserRound,
  Briefcase,
  TriangleAlert,
} from '@lucide/vue';
import DateRangePicker from '../controls/DateRangePicker.vue';
import GroupedBarChart from '../charts/GroupedBarChart.vue';
import ChartCard from '../cards/ChartCard.vue';
import BarListCard from '../cards/BarListCard.vue';
import InsetStatCard from '../cards/InsetStatCard.vue';
import SparkStatCard from '../cards/SparkStatCard.vue';
import StatCard from '../cards/StatCard.vue';
import TopToolsCard from '../cards/TopToolsCard.vue';
import { useMonthRange } from '../../lib/useMonthRange';
import { LOYALTY, loyaltyNote, USERS_COLORS, USERS_SECTIONS } from '../../lib/users';
import { bytes, compact, dayLabel, integer, monthLabel, monthSpanNumeric, percent, shiftMonth } from '../../lib/format';
import { storageForRange } from '../../lib/storage';
import { GALAXY_ACCENT, GALAXY_PRIMARY, INSET_MAX_MONTHS } from '../../lib/echarts';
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
  ratio,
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

const hasUserTools = has('udt_jobs');
const firstUserToolMonth =
  props.snapshot.months.find((record) => valueAt(record, 'udt_first_time_users') !== null)?.month ?? null;
const lacksUserToolValue = (key: MetricKey) =>
  rows.value.some((record) => (valueAt(record, 'udt_jobs') ?? 0) > 0 && valueAt(record, key) === null);
const userToolJobs = computed(() => series(rows.value, 'udt_jobs'));
const userToolFailedShares = computed(() => ratioSeries(rows.value, 'udt_failed_jobs', 'udt_finished_jobs'));
const userToolCards = computed(() => {
  const coreHours = sum(series(rows.value, 'udt_core_hours'));
  const toolMonths = rows.value.filter(
    (record) => valueAt(record, 'udt_tools') !== null && valueAt(record, 'udt_reused_tools') !== null,
  );
  const toolsRun = sum(series(toolMonths, 'udt_tools'));
  const reusedShare = toolsRun ? ((sum(series(toolMonths, 'udt_reused_tools')) ?? 0) / toolsRun) * 100 : null;
  const coreHoursCaption = lacksUserToolValue('udt_core_hours') ? 'in range, months with data' : 'in range';
  const firstTime = lacksUserToolValue('udt_first_time_users') ? null : sum(series(rows.value, 'udt_first_time_users'));
  return [
    {
      key: 'jobs',
      label: 'Jobs',
      icon: Briefcase,
      insets: [
        { label: 'Monthly average', value: compact(average(userToolJobs.value)) },
        { label: 'Total in range', value: compact(sum(userToolJobs.value)) },
      ],
      caption: `${compact(coreHours)} allocated core-hours ${coreHoursCaption}`,
      change: averageChange('udt_jobs'),
      values: userToolJobs.value,
    },
    {
      key: 'users',
      label: 'Users',
      icon: UserRound,
      insets: [
        { label: 'Monthly average', value: compact(average(series(rows.value, 'udt_users'))) },
        { label: 'First time', value: compact(firstTime) },
      ],
      caption:
        firstTime !== null && firstUserToolMonth ? `first time counted from ${monthLabel(firstUserToolMonth)}` : '',
      change: averageChange('udt_users'),
      values: series(rows.value, 'udt_users'),
    },
    {
      key: 'tools',
      label: 'Tools run',
      icon: Hammer,
      insets: [
        { label: 'Monthly average', value: compact(average(series(rows.value, 'udt_tools'))) },
        {
          label: 'Reused',
          value: compact(average(series(rows.value, 'udt_reused_tools'))),
          note: reusedShare === null ? undefined : percent(reusedShare),
        },
      ],
      caption: 'tools per month by owner and ID; reused ran on 2+ days',
      change: averageChange('udt_tools'),
      values: series(rows.value, 'udt_tools'),
    },
    {
      key: 'failed',
      label: 'Failed jobs',
      icon: TriangleAlert,
      insets: [
        { label: 'Monthly average', value: percent(average(userToolFailedShares.value)) },
        { label: 'Total in range', value: compact(sum(series(rows.value, 'udt_failed_jobs'))) },
      ],
      caption: 'share of finished jobs',
      change: null,
      values: userToolFailedShares.value,
      format: (value: number) => percent(value),
    },
  ];
});

const storageObservations = props.snapshot.storage ?? [];
const storage = computed(() => storageForRange(storageObservations, range.value.to));
const storageCaption = computed(() => {
  if (!storage.value) return '';
  return `as of ${dayLabel(storage.value.observed_at)}`;
});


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


// Months with the gxrdb split show new and returning accounts; other months
// keep the legacy engaged count as one unsplit bar.
const hasEngagement = has('engaged_new');
const hasDayPlus = has('engaged_day_plus');
const hasAnything = computed(
  () =>
    hasUsers.value || hasEngagement.value || hasJobs.value || hasUsage.value || hasTools.value || hasUserTools.value,
);
const engagedBars = computed(() => {
  if (!hasEngagement.value) {
    return [{ name: 'Engaged users', values: series(rows.value, 'engaged'), color: USERS_COLORS.returning, shape: 'diamond' as const }];
  }
  const split = (record: (typeof rows.value)[number]) => record.engagement?.engaged_new != null;
  // A series with nothing in range would still take a legend entry.
  return [
    { name: 'Returning users', values: rows.value.map((r) => (split(r) ? r.engagement!.engaged_returning : null)), color: USERS_COLORS.returning, group: 'Engaged users', shape: 'diamond' as const },
    { name: 'New users', values: rows.value.map((r) => (split(r) ? r.engagement!.engaged_new : null)), color: USERS_COLORS.new, group: 'Engaged users', shape: 'diamond' as const },
    { name: 'Engaged users (no split)', values: rows.value.map((r) => (split(r) ? null : (r.users?.engaged ?? null))), color: USERS_COLORS.unsplit, group: 'Engaged users', shape: 'diamond' as const },
  ].filter((bar) => bar.values.some((value) => value !== null));
});

const registrationBars = computed(() =>
  hasUsers.value
    ? [{ name: 'New registrations', values: series(rows.value, 'new_registrations'), color: USERS_COLORS.registrations, shape: 'square' as const }]
    : [],
);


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

const loyalty = computed(() => {
  const entries = LOYALTY.flatMap(({ key, age, window }) => {
    const entry = newestWithYearChange(props.snapshot.months, rows.value, key);
    if (!entry) return [];
    return [{
      label: age,
      note: loyaltyNote(window),
      value: entry.value,
      display: compact(entry.value),
      change: entry.change,
      month: entry.month,
      priorMonth: entry.priorMonth,
    }];
  });
  if (!entries.length) return null;
  const { month, priorMonth } = entries[entries.length - 1];
  return {
    rows: entries,
    changeLabel: `vs ${monthLabel(priorMonth)}`,
    caption: `accounts registered at least that long before the end of ${monthLabel(month)} that ran a job in the period shown`,
  };
});
// The same 12-month comparison for every month in range, so the card follows
// the selected range: the newest value, the range average and the line.
const retentionInRange = computed(() => retentionSeries(props.snapshot.months, rows.value));
const retention = computed(() => latestInSeries(months.value, retentionInRange.value));
// Names both 12-month periods and the counts behind the share.
const retentionCaption = computed(() => {
  if (!retention.value) return '';
  const month = retention.value.month;
  const yearBefore = shiftMonth(month, YEAR);
  const [now] = recordsAt(props.snapshot.months, [month]);
  const [before] = recordsAt(props.snapshot.months, [yearBefore]);
  const base = before ? valueAt(before, 'engaged_12m') : null;
  const retained = now ? valueAt(now, 'retained_12m') : null;
  return `Share of last year's users who came back this year. ${monthLabel(month)}: ${compact(retained)} of ${compact(base)}.`;
});
// The months the average covers: those in range with a value.
const retentionAverageLabel = computed(() => {
  const covered = months.value.filter((_, i) => retentionInRange.value[i] !== null);
  return covered.length ? `Avg ${monthSpanNumeric(covered[0], covered[covered.length - 1])}` : 'Avg';
});

// The headline strip: the newest month in range for each figure, compared
// with the same month a year earlier. The strip names that month once; a card
// whose newest month lags behind it names its own.
const HEADLINES: { label: string; key: MetricKey; caption: string; lagging: (month: string) => string }[] = [
  { label: 'Registered accounts', key: 'total_registered', caption: 'in all', lagging: (m) => `in all as of ${monthLabel(m)}` },
  { label: 'Monthly engaged users', key: 'engaged', caption: 'ran a job that month', lagging: (m) => `ran a job in ${monthLabel(m)}` },
  { label: 'Monthly jobs', key: 'month_jobs', caption: 'created that month', lagging: (m) => `created in ${monthLabel(m)}` },
  { label: 'Monthly core-hours', key: 'allocated_core_hours', caption: 'allocated that month', lagging: (m) => `allocated in ${monthLabel(m)}` },
];
const headlineEntries = computed(() =>
  HEADLINES.flatMap((headline) => {
    const entry = newestWithYearChange(props.snapshot.months, rows.value, headline.key);
    return entry ? [{ ...headline, entry }] : [];
  }),
);
const headlineMonth = computed(() => headlineEntries.value.map(({ entry }) => entry.month).sort().at(-1) ?? null);
const headlines = computed(() =>
  headlineEntries.value.map(({ key, label, caption, lagging, entry }) => {
    const current = entry.month === headlineMonth.value;
    return {
      key,
      label,
      value: compact(entry.value),
      caption: current ? caption : lagging(entry.month),
      change:
        entry.change === null
          ? null
          : { percent: entry.change, label: current ? 'vs a year earlier' : `vs ${monthLabel(entry.priorMonth)}` },
    };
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

    <p v-if="!hasAnything" class="card text-galaxy-muted">
      No data for the selected range.
    </p>

    <!-- Headline figures -->
    <section v-if="headlines.length" aria-labelledby="headline-month">
      <p id="headline-month" class="mb-3 text-sm text-galaxy-muted">
        <span class="font-bold text-galaxy-dark">{{ monthLabel(headlineMonth!) }}</span>
        · the newest month in the selected range, compared with {{ monthLabel(shiftMonth(headlineMonth!, YEAR)) }}
      </p>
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
    <section v-if="hasUsers || hasEngagement">
      <h2 class="section-heading">
        Users
        <span class="text-sm font-normal text-galaxy-muted">(engaged = ran a job)</span>
      </h2>
      <div class="grid gap-6 lg:grid-cols-3">
        <ChartCard
          class="lg:col-span-2"
          title="New registrations and engaged users per month"
          :subtitle="hasEngagement ? 'engaged split: new = registered that month; imported jobs not counted' : ''"
        >
          <GroupedBarChart
            :months="months"
            :bars="[...registrationBars, ...engagedBars]"
            :comparison="
              yearOverYear({
                'New registrations': 'new_registrations',
                'Engaged users': 'engaged',
                'All engaged users': 'engaged',
                'Engaged users (no split)': 'engaged',
              })
            "
            :trends="[
              {
                name: 'Registrations, 12-month trend',
                values: trendSeries('new_registrations'),
                color: USERS_COLORS.registrationsTrend,
                shape: 'line',
              },
              {
                name: 'Engaged users, 12-month trend',
                values: trendSeries('engaged'),
                color: USERS_COLORS.engagedTrend,
                shape: 'line',
              },
            ]"
            :sections="USERS_SECTIONS"
            height="h-[38rem]"
          />
        </ChartCard>
        <!-- The list card takes the remaining height, so both columns end together. -->
        <div class="flex flex-col gap-6">
          <InsetStatCard
            v-if="hasDayPlus"
            label="Engaged >1 day"
            :insets="[
              { label: 'Of engaged users', value: percent(ratio(engagedDayPlusAverage, engagedAverage)) },
              { label: 'Monthly average', value: compact(engagedDayPlusAverage) },
            ]"
            caption="ran jobs on more than one day in the month"
            :change="averageChange('engaged_day_plus')"
          />
          <InsetStatCard
            v-if="retention"
            label="User retention"
            :insets="[
              { label: `YoY, ${monthLabel(retention.month)}`, value: percent(retention.value) },
              { label: retentionAverageLabel, value: percent(average(retentionInRange)) },
            ]"
            :trend="{ months, values: retentionInRange, format: percent, color: USERS_COLORS.new }"
            :caption="retentionCaption"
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

    <!-- User-defined tools -->
    <section v-if="hasUserTools">
      <h2 class="section-heading">
        User-defined tools
        <span class="text-sm font-normal text-galaxy-muted">(tools users write and run in Galaxy)</span>
      </h2>
      <div class="grid gap-6 md:grid-cols-2 xl:grid-cols-4">
        <SparkStatCard
          v-for="card in userToolCards"
          :key="card.key"
          :label="card.label"
          :insets="card.insets"
          :caption="card.caption"
          :change="card.change"
          :months="months"
          :values="card.values"
          :color="GALAXY_ACCENT"
          v-bind="card.format ? { format: card.format } : {}"
        >
          <template #icon><component :is="card.icon" class="h-4 w-4" /></template>
        </SparkStatCard>
      </div>
    </section>
  </div>
</template>
