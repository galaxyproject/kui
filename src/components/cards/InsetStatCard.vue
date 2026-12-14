<script setup lang="ts">
import ChangeChip from './ChangeChip.vue';

withDefaults(
  defineProps<{
    label: string;
    /** Related figures side by side, e.g. a monthly average and a total. */
    insets: { label: string; value: string }[];
    caption?: string;
    change?: { percent: number | null; label: string } | null;
    /** A figure not collected yet: muted, with a dashed outline. */
    placeholder?: boolean;
  }>(),
  { caption: '', change: null, placeholder: false },
);
</script>

<template>
  <div
    :class="[
      'card flex flex-col gap-1',
      placeholder ? 'border border-dashed border-galaxy-muted/40 bg-transparent shadow-none' : '',
    ]"
  >
    <div class="text-sm text-galaxy-muted">{{ label }}</div>
    <div class="mt-1 grid grid-cols-2 gap-2">
      <div v-for="inset in insets" :key="inset.label" class="rounded-md bg-galaxy-bg px-3 py-2">
        <div class="text-xs text-galaxy-muted">{{ inset.label }}</div>
        <div class="text-xl font-bold tabular-nums">{{ inset.value }}</div>
      </div>
    </div>
    <div v-if="caption" class="text-xs text-galaxy-muted">{{ caption }}</div>
    <ChangeChip v-if="change" :percent="change.percent" :label="change.label" />
  </div>
</template>
