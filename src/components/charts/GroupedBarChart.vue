<script setup lang="ts">
import { computed } from 'vue';
import ClientChart from './ClientChart.vue';
import {
  averageMarkLine,
  axisTooltip,
  baseOption,
  SERIES_COLORS,
  GALAXY_ALERT,
  GALAXY_TREND,
  INSET_MAX_MONTHS,
  LEGEND_ICON,
  type MarkerShape,
  type TooltipSection,
  PRIOR_YEAR_SERIES,
  TREND_SERIES,
  type TooltipComparison,
} from '../../lib/echarts';
import { integer, monthLabel, percent } from '../../lib/format';
import type { Series } from '../../lib/metrics';
import type { BarSeries } from '../../lib/types';

const props = withDefaults(
  defineProps<{
    months: string[];
    bars: BarSeries[];
    /** Optional line drawn on top of the bars, e.g. errored jobs. */
    line?: BarSeries | null;
    /** Optional related quantity drawn as a wider, faint bar behind each
     *  month's bars, on the same axis (e.g. allocated core-hours behind jobs). */
    backdrop?: BarSeries | null;
    /** Smoothed trend for the first bar series. Replaces the flat range average
     *  that used to sit here — the stat card beside the chart already states
     *  that number, and a trend says something the card cannot. */
    trend?: Series | null;
    /** Several named trend lines, for charts with more than one bar series. */
    trends?: BarSeries[] | null;
    /** One dashed reference line per bar series, in the series' own color. */
    barAverages?: (number | null)[] | null;
    /** Prior-period values shown beneath each tooltip row. */
    comparison?: TooltipComparison | null;
    /** Same-month-last-year values, drawn as a faded bar behind a single bar
     *  series ('cap'), or as a narrow bar in a pale tint of the first series'
     *  colour centred inside each month's bars ('inset'), which also shows a
     *  prior year that ran lower and works with stacked bars. Ignored when the
     *  prior year holds no data. */
    ghost?: Series | null;
    ghostStyle?: 'cap' | 'inset';
    /** Base colour of the inset, tinted; the first series' colour by default.
     *  Stacked bars of several colours need a neutral one. */
    ghostColor?: string | null;
    /** Tooltip rows grouped under headings; also orders the legend. */
    sections?: TooltipSection[] | null;
    stack?: boolean;
    percentAxis?: boolean;
    height?: string;
  }>(),
  {
    line: null,
    backdrop: null,
    trend: null,
    trends: null,
    barAverages: null,
    comparison: null,
    ghost: null,
    ghostStyle: 'cap',
    ghostColor: null,
    sections: null,
    stack: false,
    percentAxis: false,
    height: 'h-72',
  },
);

const BAR_MAX_WIDTH = 28;
const BACKDROP_MAX_WIDTH = 38;
const BACKDROP_OUTLINE = '#c9d0d9';
// With an inset, the current bar widens a little so the inset has room.
const INSET_BAR_WIDTH = '55%';
const INSET_BAR_MAX_WIDTH = 36;
const INSET_BACKDROP_WIDTH = '78%';
const INSET_BACKDROP_MAX_WIDTH = 46;
const INSET_WIDTH = '24%';
const INSET_MAX_WIDTH = 14;
const INSET_MIN_WIDTH = 5;

/** Mixes a #rrggbb colour toward white by `amount` (0 to 1). */
function tint(hex: string, amount: number): string {
  const channels = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
  const mixed = channels.map((c) => Math.round(c + (255 - c) * amount));
  return `#${mixed.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

// Overlapping bars share one slot via barGap, which would collapse a genuinely
// grouped chart, so the ghost only applies to single-series charts. An all-null
// prior year (a server younger than a year) drops it rather than drawing a
// legend entry for nothing.
const ghostValues = computed(() => {
  if (!props.ghost || (props.ghostStyle === 'cap' && props.bars.length !== 1)) return null;
  if (props.ghostStyle === 'inset' && props.months.length > INSET_MAX_MONTHS) return null;
  return props.ghost.some((value) => value !== null) ? props.ghost : null;
});

// A server without enough history to smooth gets no line at all, rather than a
// stub drawn from the two or three months that happen to qualify.
const trendValues = computed(() =>
  props.trend?.some((value) => value !== null) ? props.trend : null,
);

const inset = computed(() => Boolean(ghostValues.value) && props.ghostStyle === 'inset');

const option = computed(() => {
  const base = baseOption(props.months);
  const formatValue = props.percentAxis ? (value: number) => percent(value) : undefined;
  const barSeries = props.bars.map((series, index) => {
    const color = series.color ?? SERIES_COLORS[index % SERIES_COLORS.length];
    const markLine = props.barAverages
      ? averageMarkLine(props.barAverages[index] ?? null, `Avg ${series.name}`, color, formatValue)
      : undefined;
    return {
      type: 'bar',
      name: series.name,
      data: series.values,
      stack: props.stack ? 'total' : series.group,
      itemStyle: { color, borderRadius: props.stack || series.group ? 0 : 2 },
      barWidth: inset.value ? INSET_BAR_WIDTH : props.backdrop ? '45%' : undefined,
      barMaxWidth: inset.value ? INSET_BAR_MAX_WIDTH : BAR_MAX_WIDTH,
      z: 3,
      markLine,
    };
  });

  // Same width as the current bar and drawn behind it, so last year only
  // surfaces as a pale cap on the months it beat. A wider bar would read as a
  // halo at short ranges and disappear at long ones, since both would clamp to
  // the category band.
  // Hidden copies of the month axis let the backdrop and the inset box be
  // centred on each month at their own widths.
  const backdropAxis = props.backdrop ? 1 : null;
  const insetAxis = inset.value ? (props.backdrop ? 2 : 1) : null;
  const insetColor = props.ghostColor ?? props.bars[0]?.color ?? SERIES_COLORS[0];
  const ghostSeries = ghostValues.value && insetAxis !== null
    ? [
        {
          type: 'bar',
          name: PRIOR_YEAR_SERIES,
          data: ghostValues.value,
          xAxisIndex: insetAxis,
          barWidth: INSET_WIDTH,
          barMaxWidth: INSET_MAX_WIDTH,
          barMinWidth: INSET_MIN_WIDTH,
          z: 4,
          silent: true,
          itemStyle: {
            color: tint(insetColor, 0.7),
            // Partly see-through, so it reads as behind the current bar.
            opacity: 0.6,
            borderRadius: 1,
          },
        },
      ]
    : ghostValues.value
    ? [
        {
          type: 'bar',
          name: PRIOR_YEAR_SERIES,
          data: ghostValues.value,
          barGap: '-100%',
          barWidth: props.backdrop ? '45%' : undefined,
          barMaxWidth: BAR_MAX_WIDTH,
          z: 2,
          silent: true,
          itemStyle: {
            color: props.bars[0].color ?? SERIES_COLORS[0],
            opacity: 0.35,
            borderRadius: 2,
          },
        },
      ]
    : [];

  const lineSeries = props.line
    ? [
        {
          type: 'line',
          name: props.line.name,
          data: props.line.values,
          // Gaps must read as gaps, not as an interpolated trend.
          connectNulls: false,
          symbol: 'circle',
          symbolSize: 5,
          z: 4,
          lineStyle: { color: props.line.color ?? GALAXY_ALERT, width: 2 },
          itemStyle: { color: props.line.color ?? GALAXY_ALERT },
        },
      ]
    : [];

  // The backdrop sits on a hidden copy of the month axis so it can be centred
  // on the month at its own width; bars sharing one axis would be placed side
  // by side or left-aligned instead.
  const backdropSeries = props.backdrop
    ? [
        {
          type: 'bar',
          name: props.backdrop.name,
          data: props.backdrop.values,
          xAxisIndex: backdropAxis,
          barWidth: inset.value ? INSET_BACKDROP_WIDTH : '68%',
          barMaxWidth: inset.value ? INSET_BACKDROP_MAX_WIDTH : BACKDROP_MAX_WIDTH,
          z: 1,
          // An outline, so the prior-year fill behind the main bar stays legible.
          itemStyle: {
            color: 'transparent',
            borderColor: props.backdrop.color ?? BACKDROP_OUTLINE,
            borderWidth: 1,
            borderType: 'dashed',
          },
        },
      ]
    : [];

  const trendLine = (name: string, data: Series, color: string) => ({
    type: 'line',
    name,
    data,
    connectNulls: false,
    symbol: 'none',
    z: 5,
    lineStyle: { color, width: 2.5 },
    itemStyle: { color },
  });
  const trendSeries = [
    ...(trendValues.value ? [trendLine(TREND_SERIES, trendValues.value, GALAXY_TREND)] : []),
    ...(props.trends ?? [])
      .filter((trend) => trend.values.some((value) => value !== null))
      .map((trend) => trendLine(trend.name, trend.values, trend.color ?? GALAXY_TREND)),
  ];

  // Shapes given on bars and trend lines replace the default markers, so a
  // group reads as one in the legend and tooltip.
  const shaped = [...props.bars, ...(props.trends ?? [])].filter((series) => series.shape);
  const markers: Record<string, MarkerShape> = Object.fromEntries(shaped.map((series) => [series.name, series.shape!]));
  const legendNames = [...backdropSeries, ...ghostSeries, ...barSeries, ...lineSeries, ...trendSeries].map((series) => series.name);
  const ordered = props.sections
    ? [
        ...props.sections.flatMap((section) => section.series.filter((name) => legendNames.includes(name))),
        ...legendNames.filter((name) => !props.sections!.some((section) => section.series.includes(name))),
      ]
    : legendNames;
  const legendData = shaped.length
    ? ordered.map((name) => {
        const shape = markers[name];
        return shape ? { name, icon: LEGEND_ICON[shape] } : { name };
      })
    : undefined;

  return {
    ...base,
    xAxis:
      backdropAxis === null && insetAxis === null
        ? base.xAxis
        : [
            base.xAxis,
            ...Array.from({ length: Math.max(backdropAxis ?? 0, insetAxis ?? 0) }, () => ({
              ...base.xAxis,
              show: false,
              axisPointer: { type: 'none' },
            })),
          ],
    yAxis: props.percentAxis
      ? { ...base.yAxis, axisLabel: { ...base.yAxis.axisLabel, formatter: (v: number) => `${v}%` } }
      : base.yAxis,
    // Stacked charts show a total row; grouped ones would be summing unrelated
    // series (e.g. engaged users and new registrations), so they do not.
    tooltip: axisTooltip(props.percentAxis ? percent : integer, {
      showTotal: props.stack,
      // Lines drawn over stacked bars (trend, new users' rate) are not parts.
      totalSeries: props.bars.map((bar) => bar.name),
      groupTotals: [...new Set(props.bars.flatMap((bar) => (bar.group ? [bar.group] : [])))].map((group) => ({
        name: group,
        series: props.bars.filter((bar) => bar.group === group).map((bar) => bar.name),
      })),
      comparison: props.comparison,
      // The comparison line under each row already states last year's value.
      omitSeries: [PRIOR_YEAR_SERIES],
      sections: props.sections ?? [],
      markers,
    }),
    legend: {
      ...base.legend,
      ...(legendData ? { data: legendData } : {}),
      show:
        props.bars.length > 1 ||
        Boolean(props.line) ||
        Boolean(props.backdrop) ||
        Boolean(ghostValues.value) ||
        trendSeries.length > 0,
    },
    series: [...backdropSeries, ...ghostSeries, ...barSeries, ...lineSeries, ...trendSeries],
  };
});

const label = computed(() => {
  const names = props.bars.map((bar) => bar.name).join(', ');
  if (props.months.length === 0) return names;
  return `${names} from ${monthLabel(props.months[0])} to ${monthLabel(props.months[props.months.length - 1])}`;
});
</script>

<template>
  <ClientChart :option="option" :label="label" :class="['w-full', height]" />
</template>
