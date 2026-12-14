<script setup lang="ts">
import GroupedBarChart from './GroupedBarChart.vue';
import type { TooltipComparison } from '../../lib/echarts';
import type { Series } from '../../lib/metrics';
import type { BarSeries } from '../../lib/types';

const props = withDefaults(
  defineProps<{
    months: string[];
    bars: BarSeries[];
    comparison?: TooltipComparison | null;
    height?: string;
    /** The stack's total a year earlier, drawn as a pale inner bar. */
    ghost?: Series | null;
    ghostColor?: string | null;
  }>(),
  { comparison: null, height: 'h-80', ghost: null, ghostColor: null },
);
</script>

<template>
  <GroupedBarChart
    :months="props.months"
    :bars="props.bars"
    :comparison="props.comparison"
    stack
    :height="props.height"
    :ghost="props.ghost"
    ghost-style="inset"
    :ghost-color="props.ghostColor"
  />
</template>
