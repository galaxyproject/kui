// Shared by the server and network Users sections so both read alike.
import { GALAXY_ACCENT, type TooltipSection } from './echarts';
import type { MetricKey } from './metrics';

/** Bright Galaxy hues, one per group: cyan for registrations, gold and orange
 *  for engaged users. Each trend line is a darker shade of its group's hue. */
export const USERS_COLORS = {
  registrations: GALAXY_ACCENT,
  registrationsTrend: '#0b6f80',
  returning: '#ffc82c',
  new: '#f4761f',
  unsplit: '#ffe38a',
  engagedTrend: '#9a4a07',
};

export const USERS_SECTIONS: TooltipSection[] = [
  { title: 'Registrations', series: ['New registrations', 'Registrations, 12-month trend'] },
  {
    title: 'Engaged users',
    series: ['Returning users', 'New users', 'Engaged users', 'Engaged users (no split)', 'Engaged users, 12-month trend'],
    total: { name: 'All engaged users', of: ['Returning users', 'New users', 'Engaged users (no split)'] },
  },
];

/** Loyalty: accounts registered at least `months` before the month's end that
 *  ran a job in the trailing `window` months, which lengthens with the age. */
export const LOYALTY: { key: MetricKey; months: number; age: string; window: number }[] = [
  { key: 'loyal_6m', months: 6, age: '6+ months', window: 1 },
  { key: 'loyal_12m', months: 12, age: '1+ year', window: 3 },
  { key: 'loyal_24m', months: 24, age: '2+ years', window: 3 },
  { key: 'loyal_36m', months: 36, age: '3+ years', window: 6 },
  { key: 'loyal_60m', months: 60, age: '5+ years', window: 6 },
  { key: 'loyal_120m', months: 120, age: '10+ years', window: 12 },
];

export const loyaltyNote = (window: number) => (window === 1 ? 'last month' : `last ${window} mo`);
