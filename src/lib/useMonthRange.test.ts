import { describe, expect, it } from 'vitest';
import { rangeLength, shiftRange } from './useMonthRange';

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

describe('shifting by the range length', () => {
  const MONTHS_2 = ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04'];
  const range = { from: '2026-02', to: '2026-03' };

  it('moves a whole period back, keeping its length', () => {
    expect(rangeLength(MONTHS_2, range)).toBe(2);
    expect(shiftRange(MONTHS_2, range, -2)).toEqual({ from: '2025-12', to: '2026-01' });
  });

  it('stops at the end of the data rather than refusing to move', () => {
    expect(shiftRange(MONTHS_2, range, 2)).toEqual({ from: '2026-03', to: '2026-04' });
    expect(shiftRange(MONTHS_2, { from: '2025-11', to: '2025-12' }, -2)).toEqual({ from: '2025-10', to: '2025-11' });
  });
});
