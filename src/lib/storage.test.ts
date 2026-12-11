import { describe, expect, it } from 'vitest';
import { storageForRange, storageSeries, unknownSizeShare } from './storage';
import type { StorageObservation } from './types';

const observation = (observed_at: string, known_bytes: number | null): StorageObservation => ({
  observed_at,
  known_bytes,
  included_dataset_count: 200,
  unknown_size_count: 4,
});
const observations = [
  observation('2026-10-03T06:00:00Z', 10),
  observation('2026-11-04T06:00:00Z', 20),
  observation('2026-12-11T06:00:00Z', 30),
];

describe('storageForRange', () => {
  it('takes the observation made while collecting the month after the range', () => {
    expect(storageForRange(observations, '2026-11')?.known_bytes).toBe(30);
    expect(storageForRange(observations, '2026-10')?.known_bytes).toBe(20);
    expect(storageForRange(observations, '2026-08')).toBeNull();
  });
});

describe('storageSeries', () => {
  it('matches the headline and keeps gaps', () => {
    expect(storageSeries(observations, ['2026-08', '2026-09', '2026-10', '2026-11'])).toEqual([null, 10, 20, 30]);
  });
});

describe('unknownSizeShare', () => {
  it('reports the share of datasets without a recorded size', () => {
    expect(unknownSizeShare(observations[0])).toBe(2);
    expect(unknownSizeShare({ ...observations[0], included_dataset_count: 0, unknown_size_count: 0 })).toBeNull();
  });
});
