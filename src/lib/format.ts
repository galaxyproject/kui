const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** Compact form used for big numbers on cards and chart axes: 147.6M, 8.5K. */
export function compact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${trim(value / 1e9)}B`;
  if (abs >= 1e6) return `${trim(value / 1e6)}M`;
  if (abs >= 1e3) return `${trim(value / 1e3)}K`;
  return String(Math.round(value));
}

function trim(value: number): string {
  return value.toFixed(1).replace(/\.0$/, '');
}

const BINARY_UNITS = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB'];

/** Binary units, as operations dashboards report disk: 6.18e15 → '5.49 PiB'. */
export function bytes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  let scaled = value;
  let unit = 0;
  while (Math.abs(scaled) >= 1024 && unit < BINARY_UNITS.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${Math.round(scaled)} bytes` : `${scaled.toFixed(2)} ${BINARY_UNITS[unit]}`;
}

/** An ISO timestamp's UTC calendar date: '2026-12-11T19:34:26Z' → 'Dec 11, 2026'. */
export function dayLabel(timestamp: string): string {
  const [year, month, day] = timestamp.slice(0, 10).split('-').map(Number);
  return `${MONTH_NAMES[month - 1]} ${day}, ${year}`;
}

export function integer(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('en-US');
}

/** One decimal below 10, whole numbers from 10, thousands separated:
 *  4.2, 16, 2,180. */
function percentMagnitude(value: number): string {
  const magnitude = Math.abs(value);
  if (Number(magnitude.toFixed(1)) < 10) return magnitude.toFixed(1);
  return Math.round(magnitude).toLocaleString('en-US');
}

export function percent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value < 0 ? '−' : ''}${percentMagnitude(value)}%`;
}

/** Change figures carry their direction: '+4.2%', '−16%'. */
export function signedPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${percentMagnitude(value)}%`;
}

/** Month arithmetic on the 'YYYY-MM' keys used throughout: shiftMonth('2026-06', -12) → '2025-06'. */
export function shiftMonth(month: string, deltaMonths: number): string {
  const [year, index] = month.split('-').map(Number);
  const absolute = year * 12 + (index - 1) + deltaMonths;
  return `${Math.floor(absolute / 12)}-${String((absolute % 12) + 1).padStart(2, '0')}`;
}

/** '2026-06' → 'Jun 2026' */
export function monthLabel(month: string): string {
  const [year, index] = month.split('-');
  return `${MONTH_NAMES[Number(index) - 1]} ${year}`;
}

/** A span of months in compact numeric form, for tight labels:
 *  '9/26–11/26', or a single '11/26'. */
export function monthSpanNumeric(from: string, to: string): string {
  const numeric = (month: string) => `${Number(month.slice(5, 7))}/${month.slice(2, 4)}`;
  return from === to ? numeric(to) : `${numeric(from)}–${numeric(to)}`;
}

/** '2026-06' → 'Jun\n2026', for crowded category axes. */
export function monthLabelShort(month: string): string {
  const [year, index] = month.split('-');
  return `${MONTH_NAMES[Number(index) - 1]} '${year.slice(2)}`;
}
