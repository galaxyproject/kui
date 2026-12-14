<script setup lang="ts">
import { computed } from 'vue';
import ClientChart from './ClientChart.vue';
import { axisTooltip, baseOption, SERIES_COLORS } from '../../lib/echarts';
import { integer, monthLabel } from '../../lib/format';
import type { BarSeries } from '../../lib/types';

const props = withDefaults(
  defineProps<{
    months: string[];
    lines: BarSeries[];
    height?: string;
  }>(),
  { height: 'h-72' },
);

const option = computed(() => ({
  ...baseOption(props.months),
  tooltip: axisTooltip(integer),
  series: props.lines.map((line, index) => {
    const color = line.color ?? SERIES_COLORS[index % SERIES_COLORS.length];
    return {
      type: 'line',
      name: line.name,
      // A value with gaps on both sides has no segment to draw, so it gets a dot.
      data: line.values.map((value, i) =>
        value !== null && (line.values[i - 1] ?? null) === null && (line.values[i + 1] ?? null) === null
          ? { value, symbol: 'circle', symbolSize: 6 }
          : value,
      ),
      // Gaps must read as gaps, not as an interpolated trend.
      connectNulls: false,
      symbol: 'none',
      lineStyle: { color, width: 2.5 },
      itemStyle: { color },
    };
  }),
}));

const label = computed(() => {
  const names = props.lines.map((line) => line.name).join(', ');
  if (props.months.length === 0) return names;
  return `${names} from ${monthLabel(props.months[0])} to ${monthLabel(props.months[props.months.length - 1])}`;
});
</script>

<template>
  <ClientChart :option="option" :label="label" :class="['w-full', height]" />
</template>
