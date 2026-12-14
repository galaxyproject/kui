import { describe, expect, it } from 'vitest';
import { shiftRange } from './useMonthRange';

const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04'];

describe('shiftRange', () => {
  it('moves both ends by the step, keeping the length', () => {
    expect(shiftRange(MONTHS, { from: '2026-02', to: '2026-03' }, -1)).toEqual({ from: '2026-01', to: '2026-02' });
    expect(shiftRange(MONTHS, { from: '2026-02', to: '2026-03' }, 1)).toEqual({ from: '2026-03', to: '2026-04' });
  });

  it('refuses to run past either end of the data', () => {
    expect(shiftRange(MONTHS, { from: '2026-01', to: '2026-02' }, -1)).toBeNull();
    expect(shiftRange(MONTHS, { from: '2026-03', to: '2026-04' }, 1)).toBeNull();
    expect(shiftRange(MONTHS, { from: '2025-12', to: '2026-02' }, 1)).toBeNull();
  });
});
