import { shiftMonth } from './format';
import type { Series } from './metrics';
import type { StorageObservation } from './types';

/**
 * Storage is observed during the monthly collection, which runs early in the
 * following month, so each observation stands for the month before the one it
 * was taken in.
 */
export function storageMonth(observation: StorageObservation): string {
  return shiftMonth(observation.observed_at.slice(0, 7), -1);
}

/** The newest level standing for a month up to `to`. */
export function storageForRange(observations: StorageObservation[], to: string): StorageObservation | null {
  return observations.filter((o) => storageMonth(o) <= to).at(-1) ?? null;
}

/** One value per range month; the newest observation wins when several stand for one month. */
export function storageSeries(observations: StorageObservation[], months: string[]): Series {
  const byMonth = new Map(observations.map((o) => [storageMonth(o), o.known_bytes]));
  return months.map((m) => byMonth.get(m) ?? null);
}

export function unknownSizeShare(observation: StorageObservation): number | null {
  if (observation.included_dataset_count === 0) return null;
  return (observation.unknown_size_count / observation.included_dataset_count) * 100;
}
