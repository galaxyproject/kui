import { onMounted, ref, watch, type Ref } from 'vue';

export interface MonthRange {
  from: string;
  to: string;
}

function clamp(month: string | null, allMonths: string[], fallback: string): string {
  if (!month || !allMonths.includes(month)) return fallback;
  return month;
}

/** The range moved up to `step` months along `allMonths`, keeping its length
 *  and stopping at either end of the data; null when it cannot move at all. */
export function shiftRange(allMonths: string[], range: MonthRange, step: number): MonthRange | null {
  const from = allMonths.indexOf(range.from);
  const to = allMonths.indexOf(range.to);
  if (from < 0 || to < 0) return null;
  const moved = Math.max(-from, Math.min(step, allMonths.length - 1 - to));
  if (moved === 0) return null;
  return { from: allMonths[from + moved], to: allMonths[to + moved] };
}

/** The range's length in months, counting both ends. */
export function rangeLength(allMonths: string[], range: MonthRange): number {
  return allMonths.indexOf(range.to) - allMonths.indexOf(range.from) + 1;
}

/** Date range shared by every chart on a page, seeded from `?from=&to=` so a
 *  filtered view can be linked to, and mirrored back on change. */
export function useMonthRange(allMonths: string[], defaultMonthsBack = 13): Ref<MonthRange> {
  const last = allMonths[allMonths.length - 1] ?? '';
  const defaultFrom = allMonths[Math.max(0, allMonths.length - defaultMonthsBack)] ?? last;

  // The page is built with the default range, so the first client render must
  // match it; a range from the URL is applied once mounted. Reading the URL
  // during setup instead leaves hydration mismatches that Vue does not
  // correct, such as a preset still highlighted for another range.
  const range = ref<MonthRange>({ from: defaultFrom, to: last });
  onMounted(() => {
    const params = new URLSearchParams(window.location.search);
    const from = clamp(params.get('from'), allMonths, defaultFrom);
    const to = clamp(params.get('to'), allMonths, last);
    if (from !== range.value.from || to !== range.value.to) range.value = from > to ? { from: defaultFrom, to } : { from, to };
  });

  watch(
    range,
    (value) => {
      if (typeof window === 'undefined') return;
      const next = new URLSearchParams(window.location.search);
      next.set('from', value.from);
      next.set('to', value.to);
      window.history.replaceState({}, '', `${window.location.pathname}?${next}`);
    },
    { deep: true },
  );

  return range;
}
